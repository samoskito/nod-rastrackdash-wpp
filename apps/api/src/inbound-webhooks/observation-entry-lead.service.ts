import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  hashPhoneIdentity,
  hashPhoneIdentityVariants,
  normalizePhoneIdentity,
} from "../common/phone/phone-identity";
import { PrismaService } from "../common/prisma/prisma.service";
import {
  META_PENDING_LOG_ERROR_CODE,
  META_PENDING_LOG_ERROR_MESSAGE,
  OBSERVATION_LOG_ERROR_CODE,
  OBSERVATION_LOG_ERROR_MESSAGE,
  OBSERVATION_LOG_STATUS,
  OBSERVATION_PROCESSING_MODE,
  observationEntryDedupeKey,
} from "./observation-entry-lead";
import type {
  InboundWebhookParserResult,
  ParsedInboundWebhookEvent,
} from "./providers/inbound-webhook-parser";

type DeliveryRef = {
  id: string;
  workspaceId: string;
  connectionId: string;
  firstReceivedAt: Date;
};

function displayPhone(normalized: string): string {
  if (!normalized.startsWith("55") || normalized.length < 12)
    return `+${normalized}`;
  const subscriber = normalized.slice(4);
  return `+55 ${normalized.slice(2, 4)} ${subscriber.slice(0, -4)}-${subscriber.slice(-4)}`;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

/**
 * Grava o lead "Em observação" (ver observation-entry-lead.ts). Este serviço
 * não recebe a fila de envio nem o serviço de conversões: não há como
 * enfileirar nada para a Meta daqui.
 */
@Injectable()
export class ObservationEntryLeadService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Idempotente; um erro sobe para a entrega ser tentada de novo. */
  async materializeDelivery(
    delivery: DeliveryRef,
    result: InboundWebhookParserResult,
  ): Promise<number> {
    const entries = result.events.filter(
      (event) => event.hasCtwa && Boolean(event.ctwaClid?.trim()),
    );
    if (entries.length === 0) return 0;
    const connection = await this.prisma.inboundWebhookConnection.findFirst({
      where: {
        id: delivery.connectionId,
        workspaceId: delivery.workspaceId,
        removedAt: null,
      },
      select: { status: true, productionActivatedAt: true },
    });
    if (!connection) return 0;
    // Received before the activation and processed after it: production never
    // sends it, so it is still an observation entry.
    const beforeActivation =
      connection.status === "production" &&
      connection.productionActivatedAt !== null &&
      delivery.firstReceivedAt < connection.productionActivatedAt;
    const observing = connection.status === "observation" || beforeActivation;
    if (!observing && connection.status !== "production") return 0;

    let recorded = 0;
    for (const entry of entries) {
      if (await this.materialize(delivery, entry, observing)) recorded += 1;
    }
    return recorded;
  }

  private async materialize(
    delivery: DeliveryRef,
    parsed: ParsedInboundWebhookEvent,
    observing: boolean,
  ): Promise<boolean> {
    const phone = normalizePhoneIdentity(parsed.contact.phoneNumber);
    const phoneHash = hashPhoneIdentity(parsed.contact.phoneNumber);
    const ctwaClid = parsed.ctwaClid?.trim();
    if (!phone || !phoneHash || !ctwaClid) return false;
    const event = await this.prisma.inboundWebhookEvent.findFirst({
      where: {
        workspaceId: delivery.workspaceId,
        connectionId: delivery.connectionId,
        dedupeKey: parsed.dedupeKey,
      },
      select: { id: true, channelId: true, classification: true },
    });
    if (!event) return false;
    // Active connection: a routed entry is production's; only the one without
    // a Meta route is recorded here, so the lead never disappears.
    if (!observing && event.classification !== "eligible_route_unresolved")
      return false;
    const dedupeKey = observationEntryDedupeKey({
      connectionId: delivery.connectionId,
      dedupeKey: parsed.dedupeKey,
    });

    try {
      return await this.prisma.$transaction(async (transaction) => {
        const existing = await transaction.conversionEventLog.findUnique({
          where: { dedupeKey },
          select: { id: true },
        });
        if (existing) return false;
        const known = await transaction.lead.findMany({
          where: {
            workspaceId: delivery.workspaceId,
            phoneHash: {
              in: hashPhoneIdentityVariants([parsed.contact.phoneNumber]),
            },
          },
          select: { id: true, observationOnly: true },
        });
        // A production lead keeps its stage and its entry channel.
        if (known.some((lead) => !lead.observationOnly)) return false;
        const lead =
          known[0] ??
          (await transaction.lead.create({
            data: {
              workspaceId: delivery.workspaceId,
              name: parsed.contact.name?.trim() || null,
              phoneDisplay: displayPhone(phone),
              phoneHash,
              status: "active",
              source: parsed.provider,
              // No adId on purpose: see observation-entry-lead.ts.
              ctwaClid,
              ctwaSourceUrl: parsed.ad?.sourceUrl ?? null,
              ctwaThumbnailUrl: parsed.ad?.thumbnailUrl ?? null,
              firstMessageAt: parsed.occurredAt,
              lastMessageAt: parsed.occurredAt,
              observationOnly: true,
            },
            select: { id: true },
          }));
        await transaction.conversionEventLog.create({
          data: {
            workspaceId: delivery.workspaceId,
            leadId: lead.id,
            phoneHash,
            customerIdentityKey: phoneHash,
            sourceTrigger: `inbound_webhook:${parsed.provider}`,
            sourceEventId: parsed.externalMessageId,
            eventName: "LeadSubmitted",
            status: OBSERVATION_LOG_STATUS,
            eventId: null,
            dedupeKey,
            eventOccurredAt: parsed.occurredAt,
            businessSource: "paid",
            adId: parsed.adId,
            ctwaClid,
            attributionStatus: parsed.adId
              ? "attributed"
              : "organic_or_unattributed",
            errorCode: observing
              ? OBSERVATION_LOG_ERROR_CODE
              : META_PENDING_LOG_ERROR_CODE,
            errorMessage: observing
              ? OBSERVATION_LOG_ERROR_MESSAGE
              : META_PENDING_LOG_ERROR_MESSAGE,
            sourcePayload: {
              provider: parsed.provider,
              connectionId: delivery.connectionId,
              inboundEventId: event.id,
              channelId: event.channelId,
              processingMode: OBSERVATION_PROCESSING_MODE,
            },
          },
        });
        return true;
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // The same entry (or lead) was written by a concurrent run: done when
      // the receipt exists, otherwise retried with the delivery.
      const winner = await this.prisma.conversionEventLog.findUnique({
        where: { dedupeKey },
        select: { id: true },
      });
      if (!winner) throw error;
      return false;
    }
  }
}
