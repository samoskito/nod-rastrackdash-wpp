import { Inject, Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../common/prisma/prisma.service";
import { InboundWebhookPayloadEncryptionService } from "./inbound-webhook-payload-encryption.service";
import type {
  InboundWebhookParserResult,
  ParsedInboundWebhookEvent,
} from "./providers/inbound-webhook-parser";
import {
  StevoApiAdapter,
  StevoApiError,
  type StevoLabel,
} from "./providers/stevo/stevo-api.adapter";
import { decryptStevoApiKey } from "./providers/stevo/stevo-credentials";
import { readStevoLabelAssociation } from "./providers/stevo/stevo-label-event";
import {
  readStevoEnvelope,
  STEVO_LABEL_EVENT_REASON,
} from "./providers/stevo/stevo-v1.parser";
import { UazapiProviderConversionService } from "./uazapi-provider-conversion.service";

export type StevoDeliveryRef = {
  id: string;
  workspaceId: string;
  connectionId: string;
  firstReceivedAt: Date;
};

export type StevoConversionOutcome = {
  messageRules: boolean;
  label: "applied" | "removed" | "ignored" | null;
};

/**
 * Stevo: what the generic message pipeline does not cover, reusing the UAZAPI
 * conversion machinery on the Stevo channel:
 *  - phrase/catalog rules: enviadas (IsFromMe, equipe) e recebidas sem CTWA
 *    (lead), exactly like the UAZAPI webhook (a CTWA entry only creates the
 *    lead);
 *  - label rules: LabelAssociationChat applies/removes a label of the chat;
 *    only a newly applied label fires (same state diff as
 *    UazapiChatLabelState, kept per connection in StevoChatLabelState).
 * Paid-lead-only and observation-aware through the same decision engine and
 * orchestrator: in observation nothing is sent to Meta.
 */
@Injectable()
export class StevoConversionService {
  private readonly logger = new Logger(StevoConversionService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(InboundWebhookPayloadEncryptionService)
    private readonly encryption: InboundWebhookPayloadEncryptionService,
    @Inject(UazapiProviderConversionService)
    private readonly conversions: UazapiProviderConversionService,
    @Inject(StevoApiAdapter) private readonly stevoApi: StevoApiAdapter,
  ) {}

  async observeDelivery(
    delivery: StevoDeliveryRef,
    result: InboundWebhookParserResult,
  ): Promise<StevoConversionOutcome> {
    const outcome: StevoConversionOutcome = {
      messageRules: false,
      label: null,
    };
    if (result.error || result.classification === "invalid_payload") {
      return outcome;
    }
    const channel = await this.prisma.inboundWebhookChannel.findFirst({
      where: {
        workspaceId: delivery.workspaceId,
        connectionId: delivery.connectionId,
        connection: { provider: "stevo", removedAt: null },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    if (!channel) return outcome;

    for (const event of result.events) {
      if (await this.evaluateMessage(delivery, channel.id, event)) {
        outcome.messageRules = true;
      }
    }
    if (result.classificationReason === STEVO_LABEL_EVENT_REASON) {
      outcome.label = await this.evaluateLabelEvent(delivery, channel.id);
    }
    return outcome;
  }

  private async evaluateMessage(
    delivery: StevoDeliveryRef,
    channelId: string,
    event: ParsedInboundWebhookEvent,
  ): Promise<boolean> {
    const text = event.message.text?.trim();
    if (!text) return false;
    const fromTeam = event.message.direction === "outbound";
    // Same product rule as UAZAPI: the CTWA entry creates the lead and does
    // not evaluate lead phrases.
    if (!fromTeam && event.hasCtwa) return false;
    const evaluation = await this.conversions.evaluateChannelMessage({
      workspaceId: delivery.workspaceId,
      provider: "stevo",
      connectionId: delivery.connectionId,
      channelId,
      phone: event.contact.phoneNumber,
      messageText: text,
      externalMessageId: event.externalMessageId,
      // Never after the arrival (see the label rules below).
      occurredAt:
        event.occurredAt <= delivery.firstReceivedAt
          ? event.occurredAt
          : delivery.firstReceivedAt,
      authorType: fromTeam ? "organization_member" : "contact",
    });
    return evaluation.evaluated;
  }

  private async evaluateLabelEvent(
    delivery: StevoDeliveryRef,
    channelId: string,
  ): Promise<"applied" | "removed" | "ignored"> {
    const payload = await this.loadPayload(delivery);
    const envelope = readStevoEnvelope(payload);
    if (!envelope || envelope.event.toLowerCase() !== "labelassociationchat") {
      // LabelEdit (catalog change) is only recorded: names are read live
      // from GET /label when a label is applied.
      return "ignored";
    }
    const association = readStevoLabelAssociation(envelope.data);
    if (!association?.phone || association.fromFullSync) {
      this.logger.log(
        JSON.stringify({
          event: "stevo_label_event_ignored",
          deliveryId: delivery.id,
          reason: !association
            ? "unreadable"
            : association.fromFullSync
              ? "full_sync"
              : "no_phone",
        }),
      );
      return "ignored";
    }
    const contactKey = association.phone;
    const where = {
      workspaceId_connectionId_contactKey: {
        workspaceId: delivery.workspaceId,
        connectionId: delivery.connectionId,
        contactKey,
      },
    };
    const previous = await this.prisma.stevoChatLabelState.findUnique({
      where,
      select: { labelIds: true },
    });
    const isNew =
      association.labeled &&
      !(previous?.labelIds ?? []).includes(association.labelId);

    if (isNew) {
      // Evaluated before the state is saved: a failure retries the delivery
      // and the label is still new on the retry.
      let catalog: StevoLabel[] | null = null;
      await this.conversions.evaluateChannelLabels({
        workspaceId: delivery.workspaceId,
        provider: "stevo",
        connectionId: delivery.connectionId,
        channelId,
        phone: association.phone,
        contactKey,
        newLabelIds: [association.labelId],
        externalEventId: envelope.headers.eventId ?? delivery.id,
        // Never after the arrival: a wrong clock cannot cross the activation.
        occurredAt:
          association.occurredAt &&
          association.occurredAt <= delivery.firstReceivedAt
            ? association.occurredAt
            : delivery.firstReceivedAt,
        loadCatalog: async () => (catalog ??= await this.listLabels(delivery)),
      });
    }
    // Serialized per chat: two label events of the same chat processed at the
    // same time never overwrite each other.
    await this.prisma.$transaction(async (transaction) => {
      const lockKey = `stevo-labels:${delivery.connectionId}:${contactKey}`;
      await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
      const fresh = await transaction.stevoChatLabelState.findUnique({
        where,
        select: { labelIds: true },
      });
      const labels = new Set(fresh?.labelIds ?? []);
      if (association.labeled) labels.add(association.labelId);
      else labels.delete(association.labelId);
      const labelIds = [...labels];
      await transaction.stevoChatLabelState.upsert({
        where,
        create: {
          workspaceId: delivery.workspaceId,
          connectionId: delivery.connectionId,
          contactKey,
          labelIds,
        },
        update: { labelIds },
      });
    });
    return association.labeled ? "applied" : "removed";
  }

  /**
   * Label catalog of the instance (id -> name). A transient failure is thrown
   * (the delivery is retried with the label still new); a definitive refusal
   * (key revoked, instance offline) returns an empty catalog.
   */
  private async listLabels(delivery: StevoDeliveryRef): Promise<StevoLabel[]> {
    const connection = await this.prisma.inboundWebhookConnection.findFirst({
      where: { id: delivery.connectionId, workspaceId: delivery.workspaceId },
      select: {
        id: true,
        workspaceId: true,
        stevoServerUrl: true,
        stevoApiKeyCiphertext: true,
        stevoApiKeyIv: true,
        stevoApiKeyTag: true,
        stevoApiKeyKeyVersion: true,
      },
    });
    const apiKey = connection
      ? decryptStevoApiKey(this.encryption, connection)
      : null;
    if (!connection?.stevoServerUrl || !apiKey) return [];
    try {
      return await this.stevoApi.listLabels(connection.stevoServerUrl, apiKey);
    } catch (error) {
      this.logger.warn(
        JSON.stringify({
          event: "stevo_label_catalog_unavailable",
          connectionId: delivery.connectionId,
          code: error instanceof StevoApiError ? error.code : "unknown",
        }),
      );
      if (error instanceof StevoApiError && error.code !== "stevo_transport")
        return [];
      throw error;
    }
  }

  private async loadPayload(delivery: StevoDeliveryRef): Promise<unknown> {
    const stored = await this.prisma.inboundWebhookDelivery.findFirst({
      where: {
        id: delivery.id,
        workspaceId: delivery.workspaceId,
        connectionId: delivery.connectionId,
      },
      select: {
        encryptedPayload: true,
        payloadIv: true,
        payloadTag: true,
        encryptionKeyVersion: true,
      },
    });
    if (
      !stored?.encryptedPayload ||
      !stored.payloadIv ||
      !stored.payloadTag ||
      stored.encryptionKeyVersion === null
    ) {
      return null;
    }
    try {
      const plaintext = this.encryption.decrypt(
        {
          encryptedPayload: stored.encryptedPayload,
          payloadIv: stored.payloadIv,
          payloadTag: stored.payloadTag,
          encryptionKeyVersion: stored.encryptionKeyVersion,
        },
        {
          workspaceId: delivery.workspaceId,
          connectionId: delivery.connectionId,
          deliveryId: delivery.id,
        },
      );
      return JSON.parse(plaintext.toString("utf8")) as unknown;
    } catch {
      return null;
    }
  }
}
