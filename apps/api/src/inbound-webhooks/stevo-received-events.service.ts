import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  StevoReceivedEventDto,
  StevoReceivedEventListDto,
  StevoReceivedEventPayloadDto,
} from "@wpptrack/shared";
import { PrismaService } from "../common/prisma/prisma.service";
import { InboundWebhookPayloadEncryptionService } from "./inbound-webhook-payload-encryption.service";
import { maskSensitivePayload } from "./integration-event-inspection";
import {
  STEVO_GROUP_IGNORED_REASON,
  STEVO_LABEL_EVENT_REASON,
  STEVO_NOT_MESSAGE_REASON,
} from "./providers/stevo/stevo-v1.parser";

const LIST_LIMIT = 100;

/** Readable outcome of one delivery, in the customer's language. */
export function stevoEventOutcome(input: {
  status: string;
  classification: string | null;
  reason: string | null;
  hasCtwa: boolean;
  duplicateCtwa: boolean;
  observation: boolean;
}): string {
  if (input.status === "failed") return "Não foi possível ler este evento";
  if (input.status !== "processed") return "Na fila para leitura";
  if (input.reason === STEVO_GROUP_IGNORED_REASON) return "Grupo: ignorado";
  if (input.reason === STEVO_LABEL_EVENT_REASON) return "Etiqueta da conversa";
  if (input.reason === STEVO_NOT_MESSAGE_REASON)
    return "Evento sem mensagem: só registrado";
  if (input.reason === "stevo_contact_phone_missing")
    return "Contato sem telefone (só @lid): ignorado";
  switch (input.classification) {
    case "ignored_outbound":
      return "Mensagem enviada pela equipe (frase gatilho)";
    case "ignored_no_ctwa":
      return "Mensagem recebida sem anúncio";
    case "eligible_route_resolved":
    case "eligible_route_unresolved":
      if (input.duplicateCtwa)
        return "Mesmo anúncio de novo: o contato já entrou por este clique";
      return input.observation
        ? "Lead do anúncio (em observação: nada enviado à Meta)"
        : input.classification === "eligible_route_unresolved"
          ? "Lead do anúncio (nada enviado: falta conectar a Meta deste anúncio)"
          : "Lead do anúncio";
    default:
      return input.hasCtwa ? "Lead do anúncio" : "Registrado";
  }
}

/**
 * "Eventos recebidos" of a Stevo connection: every webhook received (with
 * the payload, tokens masked) and "Apagar", which erases the stored payload
 * for good. The lead, if any, stays (it is deleted from Leads).
 */
@Injectable()
export class StevoReceivedEventsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(InboundWebhookPayloadEncryptionService)
    private readonly encryption: InboundWebhookPayloadEncryptionService,
  ) {}

  async list(
    workspaceId: string,
    connectionId: string,
  ): Promise<StevoReceivedEventListDto> {
    const connection = await this.requireStevoConnection(
      workspaceId,
      connectionId,
    );
    const deliveries = await this.prisma.inboundWebhookDelivery.findMany({
      where: {
        workspaceId,
        connectionId,
        // Erased ("Apagar") or expired payloads leave the screen.
        encryptedPayload: { not: null },
        payloadExpiresAt: { gt: new Date() },
      },
      orderBy: [{ firstReceivedAt: "desc" }, { id: "desc" }],
      take: LIST_LIMIT,
      select: {
        id: true,
        firstReceivedAt: true,
        attemptCount: true,
        providerEventType: true,
        status: true,
        classification: true,
        normalizedSummary: true,
        events: { select: { id: true, hasCtwa: true } },
      },
    });
    const items: StevoReceivedEventDto[] = deliveries.map((delivery) => {
      const summary =
        delivery.normalizedSummary &&
        typeof delivery.normalizedSummary === "object" &&
        !Array.isArray(delivery.normalizedSummary)
          ? (delivery.normalizedSummary as Record<string, unknown>)
          : {};
      const reason =
        typeof summary.classificationReason === "string"
          ? summary.classificationReason
          : null;
      const ctwaMessage =
        delivery.classification === "eligible_route_resolved" ||
        delivery.classification === "eligible_route_unresolved";
      return {
        deliveryId: delivery.id,
        receivedAt: delivery.firstReceivedAt.toISOString(),
        attemptCount: delivery.attemptCount,
        eventType: delivery.providerEventType,
        status: delivery.status,
        classification: delivery.classification,
        hasCtwa: delivery.events.some((event) => event.hasCtwa),
        outcome: stevoEventOutcome({
          status: delivery.status,
          classification: delivery.classification,
          reason,
          hasCtwa: delivery.events.some((event) => event.hasCtwa),
          // The CTWA entry is one per click: a later message with the same
          // ad reply is processed without a new event row.
          duplicateCtwa: ctwaMessage && delivery.events.length === 0,
          observation: connection.status === "observation",
        }),
      };
    });
    return {
      connectionId,
      observation: connection.status === "observation",
      items,
    };
  }

  async payload(
    workspaceId: string,
    connectionId: string,
    deliveryId: string,
  ): Promise<StevoReceivedEventPayloadDto> {
    await this.requireStevoConnection(workspaceId, connectionId);
    const delivery = await this.prisma.inboundWebhookDelivery.findFirst({
      where: { id: deliveryId, workspaceId, connectionId },
      select: {
        id: true,
        encryptedPayload: true,
        payloadIv: true,
        payloadTag: true,
        encryptionKeyVersion: true,
        payloadExpiresAt: true,
      },
    });
    if (!delivery) throw new NotFoundException("Evento não encontrado");
    if (
      !delivery.encryptedPayload ||
      !delivery.payloadIv ||
      !delivery.payloadTag ||
      delivery.encryptionKeyVersion === null ||
      delivery.payloadExpiresAt <= new Date()
    ) {
      return {
        deliveryId,
        payload: null,
        message: "Os dados deste evento já foram apagados.",
      };
    }
    try {
      const plaintext = this.encryption.decrypt(
        {
          encryptedPayload: delivery.encryptedPayload,
          payloadIv: delivery.payloadIv,
          payloadTag: delivery.payloadTag,
          encryptionKeyVersion: delivery.encryptionKeyVersion,
        },
        { workspaceId, connectionId, deliveryId },
      );
      return {
        deliveryId,
        payload: maskSensitivePayload(
          JSON.parse(plaintext.toString("utf8")) as unknown,
        ),
        message: null,
      };
    } catch {
      return {
        deliveryId,
        payload: null,
        message: "Os dados deste evento não puderam ser abertos.",
      };
    }
  }

  /**
   * Erases the stored payload (ciphertext gone, expiry now). The delivery row
   * stays as the audit trail of the decisions already taken.
   */
  async erase(
    workspaceId: string,
    connectionId: string,
    deliveryId: string,
    actorUserId: string,
  ): Promise<{ deliveryId: string; erased: boolean }> {
    await this.requireStevoConnection(workspaceId, connectionId);
    const now = new Date();
    const erased = await this.prisma.$transaction(async (transaction) => {
      const result = await transaction.inboundWebhookDelivery.updateMany({
        where: {
          id: deliveryId,
          workspaceId,
          connectionId,
          status: { in: ["processed", "failed"] },
        },
        data: {
          encryptedPayload: null,
          payloadIv: null,
          payloadTag: null,
          encryptionKeyVersion: null,
          payloadExpiresAt: now,
        },
      });
      if (result.count !== 1) return false;
      await transaction.auditLog.create({
        data: {
          workspaceId,
          actorUserId,
          actorType: "user",
          action: "inbound_webhook.stevo_event_erased",
          targetType: "InboundWebhookDelivery",
          targetId: deliveryId,
          reason: null,
          sourceIp: null,
          resultStatus: "erased",
          afterSummary: { connectionId, deliveryId },
        },
      });
      return true;
    });
    if (!erased) {
      const exists = await this.prisma.inboundWebhookDelivery.findFirst({
        where: { id: deliveryId, workspaceId, connectionId },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException("Evento não encontrado");
      throw new ConflictException(
        "Este evento ainda está sendo lido. Tente apagar em instantes.",
      );
    }
    return { deliveryId, erased: true };
  }

  private async requireStevoConnection(
    workspaceId: string,
    connectionId: string,
  ): Promise<{ id: string; status: string }> {
    const connection = await this.prisma.inboundWebhookConnection.findFirst({
      where: {
        id: connectionId,
        workspaceId,
        provider: "stevo",
        removedAt: null,
      },
      select: { id: true, status: true },
    });
    if (!connection) throw new NotFoundException("Conexão não encontrada");
    return connection;
  }
}
