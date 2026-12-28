import { ConflictException, NotFoundException } from "@nestjs/common";
import { type $Enums, Prisma } from "@prisma/client";
import type {
  InboundWebhookChannelStatusUpdateInputDto,
  InboundWebhookConnectionStatusUpdateInputDto,
} from "@wpptrack/shared";
import { hasEligibleInboundMetaRoute } from "./inbound-webhook-meta-route-eligibility";
import type { RuntimeEnv } from "../common/runtime/runtime.module";
import { assertMetaCloudSigningConfigured, inboundParserProductionEligible } from "./inbound-webhook-parser-eligibility";
import { studentReplayDispatchUnsettled } from "../inbound-webhook-replay/student-replay-context";
import { resolveCtwaDestination } from "./authorized-ctwa-destination";
import { effectiveUnnichatMetaRouting } from "./inbound-webhook-effective-meta-routing";
import { isBridgedWhatsappProvider } from "./bridged-whatsapp-providers";

/**
 * Single implementation of the "promote a connection to production" and
 * "activate a channel" side effects, shared by the Integrations panel buttons
 * (InboundWebhookConnectionsService / InboundWebhookChannelRoutesService) and
 * by the conversion-rule "Envio ativo" cascade
 * (ProviderConversionRulesService). Every caller runs inside its own
 * transaction, so these are plain functions over Prisma.TransactionClient
 * instead of Nest providers - the rules module cannot import the inbound
 * webhooks module without a cycle.
 */

export const connectionNotFoundMessage = "Conexão de webhook não encontrada";
export const concurrentMutationMessage =
  "A conexão foi alterada por outra operação; tente novamente";
export const resourceNotFoundMessage = "Recurso de webhook não encontrado";

const validRouteStatus = "valid";

export const connectionActivationInclude = {
  parserRelease: true,
} satisfies Prisma.InboundWebhookConnectionInclude;

export type PersistedInboundWebhookConnection =
  Prisma.InboundWebhookConnectionGetPayload<{
    include: typeof connectionActivationInclude;
  }>;

export const channelActivationInclude = {
  connection: {
    select: {
      id: true,
      workspaceId: true,
      provider: true,
      status: true,
      removedAt: true,
    },
  },
  routes: {
    where: {
      active: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.InboundWebhookChannelInclude;

export type PersistedInboundWebhookChannel =
  Prisma.InboundWebhookChannelGetPayload<{
    include: typeof channelActivationInclude;
  }>;

/**
 * Seat enforcement is billing-owned and optional in tests, so callers hand it
 * in. `enforcementEnabled` is only consulted at the exact point the legacy
 * inline code consulted it, because it throws when enforcement is on without a
 * seat service wired.
 */
export type ExternalChannelSeatHook = {
  enforcementEnabled(): boolean;
  activateSeat(
    transaction: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      channelId: string;
      // "uazapi" is excluded on purpose: those channels already hold a
      // WhatsappInstance seat, so every caller narrows it away first.
      provider: Exclude<$Enums.InboundWebhookProvider, "uazapi">;
      normalizedPhone: string | null;
      /** Absent: system actor (automatic activation of a global rule). */
      actorUserId?: string;
    },
  ): Promise<unknown>;
};

export async function requireInboundWebhookConnection(
  client: Pick<Prisma.TransactionClient, "inboundWebhookConnection">,
  workspaceId: string,
  connectionId: string,
): Promise<PersistedInboundWebhookConnection> {
  const connection = await client.inboundWebhookConnection.findFirst({
    where: {
      id: connectionId,
      workspaceId,
      removedAt: null,
    },
    include: connectionActivationInclude,
  });

  if (!connection) {
    throw new NotFoundException(connectionNotFoundMessage);
  }

  return connection;
}

export async function requireInboundWebhookChannel(
  client: Pick<Prisma.TransactionClient, "inboundWebhookChannel">,
  workspaceId: string,
  channelId: string,
): Promise<PersistedInboundWebhookChannel> {
  const channel = await client.inboundWebhookChannel.findFirst({
    where: {
      id: channelId,
      workspaceId,
      connection: {
        is: {
          workspaceId,
          removedAt: null,
        },
      },
    },
    include: channelActivationInclude,
  });

  if (
    !channel ||
    channel.workspaceId !== workspaceId ||
    channel.connection.workspaceId !== workspaceId ||
    channel.connection.removedAt !== null
  ) {
    throw new NotFoundException(resourceNotFoundMessage);
  }

  return channel;
}

export function nextMutationTime(previous: Date): Date {
  return new Date(Math.max(Date.now(), previous.getTime() + 1));
}

/**
 * UAZAPI/NOD and WAHA resolve the Meta destination per ad at send time
 * (InboundWebhookMetaRouteReaderService.previewRoute by adId), so its bridged
 * channels never carry InboundWebhookChannelRoute rows. Requiring one there
 * would make every UAZAPI activation impossible.
 *
 * Stevo: the phone is connected first and the Meta later (often by another
 * person). The route is still mandatory to SEND; without it the lead shows in
 * Leads and in the CRM as not sent (see observation-entry-lead.ts).
 */
export function metaRouteRequiredForProvider(provider: string): boolean {
  return provider !== "stevo" && !isBridgedWhatsappProvider(provider);
}

/**
 * Fase 4b (Unnichat): a number is routable when its effective routing (inherit
 * the workspace or its own override) is eligible, or when it has exactly one
 * authorized page/pixel destination for CTWA leads without an ad id. Other
 * providers keep requiring an eligible saved route.
 */
async function unnichatChannelRoutable(
  transaction: Prisma.TransactionClient,
  channel: PersistedInboundWebhookChannel,
): Promise<boolean> {
  return (
    (await effectiveUnnichatMetaRouting(transaction, channel)).eligible ||
    (await resolveCtwaDestination(transaction, channel)).kind ===
      "authorized_ctwa_destination"
  );
}

/**
 * GoHighLevel (porte do SaaS e279af76): its own valid routes, or the unique
 * page/pixel destination (same fallback as Unnichat) also makes the number
 * ready for CTWA leads.
 */
async function goHighLevelChannelRoutable(
  transaction: Prisma.TransactionClient,
  channel: PersistedInboundWebhookChannel,
): Promise<boolean> {
  return (
    (await hasEligibleInboundMetaRoute(
      transaction,
      channel.workspaceId,
      channel.routes,
    )) ||
    (await resolveCtwaDestination(transaction, channel)).kind ===
      "authorized_ctwa_destination"
  );
}

export async function applyInboundWebhookChannelStatus(
  transaction: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    channelId: string;
    status: InboundWebhookChannelStatusUpdateInputDto["status"];
    /** null: system actor (automatic activation of a global rule). */
    actorUserId: string | null;
    requireValidMetaRoute: boolean;
    seats: ExternalChannelSeatHook;
  },
): Promise<PersistedInboundWebhookChannel> {
  const { workspaceId, channelId, status, actorUserId } = input;
  const current = await requireInboundWebhookChannel(
    transaction,
    workspaceId,
    channelId,
  );

  if (
    status === "active" &&
    input.requireValidMetaRoute &&
    !(current.connection.provider === "unnichat"
      ? await unnichatChannelRoutable(transaction, current)
      : current.connection.provider === "gohighlevel"
        ? await goHighLevelChannelRoutable(transaction, current)
        : await hasEligibleInboundMetaRoute(
          transaction,
          workspaceId,
          current.routes,
        ))
  ) {
    throw new ConflictException(
      current.connection.provider === "unnichat"
        ? "Configure a Meta deste número (página e pixel do workspace ou rotas próprias) antes de ativar o canal"
        : "Configure uma rota Meta valida antes de ativar o canal",
    );
  }

  if (
    status === "active" &&
    current.connection.status === "production" &&
    !isBridgedWhatsappProvider(current.connection.provider) &&
    input.seats.enforcementEnabled()
  ) {
    // UAZAPI/NOD channels are billed as WhatsappInstance seats already
    // (see WhatsappSeatProvider "uazapi"); billing them again here as an
    // "external channel" seat would double-charge the workspace.
    await input.seats.activateSeat(transaction, {
      workspaceId,
      channelId,
      provider: current.connection.provider,
      normalizedPhone: current.connectedPhone || null,
      actorUserId: actorUserId ?? undefined,
    });
  }

  const updatedAt = nextMutationTime(current.updatedAt);
  const changed = await transaction.inboundWebhookChannel.updateMany({
    where: {
      id: channelId,
      workspaceId,
      updatedAt: current.updatedAt,
    },
    data: {
      status,
      productionActivatedAt:
        status === "active" && current.connection.status === "production"
          ? current.status === "active"
            ? (current.productionActivatedAt ?? updatedAt)
            : updatedAt
          : null,
      updatedAt,
    },
  });

  if (changed.count !== 1) {
    throw new NotFoundException(resourceNotFoundMessage);
  }

  const updated = await requireInboundWebhookChannel(
    transaction,
    workspaceId,
    channelId,
  );

  await createActivationAudit(transaction, {
    workspaceId,
    actorUserId,
    action:
      status === "paused"
        ? "inbound_webhook.channel_paused"
        : "inbound_webhook.channel_activated",
    targetType: "InboundWebhookChannel",
    targetId: channelId,
    resultStatus: status,
    beforeSummary: channelStatusAuditSummary(current),
    afterSummary: channelStatusAuditSummary(updated),
  });

  return updated;
}

export async function applyInboundWebhookConnectionStatus(
  transaction: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    connectionId: string;
    status: InboundWebhookConnectionStatusUpdateInputDto["status"];
    /** null: system actor (automatic activation of a global rule). */
    actorUserId: string | null;
    requireValidMetaRoute: boolean;
    seats: ExternalChannelSeatHook;
    env?: RuntimeEnv;
    /**
     * Fase 6.1c (produção direta): retomar uma conexão pausada de integração
     * validada. Os números nascem ativos sem exigir rota (a rota é conferida
     * no envio), então a retomada não exige canal ativo nem rota em cada
     * canal; leitor validado, App Secret (Meta Cloud: o da conexão ou o META_APP_SECRET) e replay em curso
     * continuam valendo.
     */
    productionDirectResume?: boolean;
  },
): Promise<PersistedInboundWebhookConnection> {
  const { workspaceId, connectionId, status, actorUserId } = input;
  const current = await requireInboundWebhookConnection(
    transaction,
    workspaceId,
    connectionId,
  );

  if (status === "production") {
    assertMetaCloudSigningConfigured(current, input.env ?? process.env);
    if (current.provider === "stevo" && current.status === "observation") {
      // One Stevo connection is one number, born "discovered" while in
      // observation: the owner's "Ativar envio" activates both together. A
      // number the owner paused stays paused.
      const discovered = await transaction.inboundWebhookChannel.findMany({
        where: { workspaceId, connectionId, status: "discovered" },
        select: { id: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      for (const channel of discovered) {
        await applyInboundWebhookChannelStatus(transaction, {
          workspaceId,
          channelId: channel.id,
          status: "active",
          actorUserId,
          requireValidMetaRoute: input.requireValidMetaRoute,
          seats: input.seats,
        });
      }
    }
    await assertProductionReady(transaction, current, {
      requireValidMetaRoute: input.requireValidMetaRoute,
      productionDirectResume:
        input.productionDirectResume === true && current.status === "paused",
    });
    await activateProductionSeats(transaction, current, {
      actorUserId,
      seats: input.seats,
    });
  }

  const updatedAt = nextMutationTime(current.updatedAt);
  const claimed = await transaction.inboundWebhookConnection.updateMany({
    where: {
      id: current.id,
      workspaceId: current.workspaceId,
      removedAt: null,
      updatedAt: current.updatedAt,
    },
    data: {
      status,
      productionActivatedAt:
        status === "production"
          ? current.status === "production"
            ? (current.productionActivatedAt ?? updatedAt)
            : updatedAt
          : null,
      updatedAt,
    },
  });

  if (claimed.count !== 1) {
    throw new ConflictException(concurrentMutationMessage);
  }

  await transaction.inboundWebhookChannel.updateMany({
    where: {
      workspaceId,
      connectionId,
      status: "active",
    },
    data: {
      productionActivatedAt: status === "production" ? updatedAt : null,
      updatedAt,
    },
  });

  const connection = await requireInboundWebhookConnection(
    transaction,
    workspaceId,
    connectionId,
  );

  await createActivationAudit(transaction, {
    workspaceId,
    actorUserId,
    action: connectionStatusAuditAction(status),
    targetType: "InboundWebhookConnection",
    targetId: connection.id,
    resultStatus: connection.status,
    beforeSummary: connectionAuditSummary(current),
    afterSummary: connectionAuditSummary(connection),
  });

  return connection;
}

export function connectionStatusAuditAction(
  status: InboundWebhookConnectionStatusUpdateInputDto["status"],
): string {
  if (status === "production") {
    return "inbound_webhook.connection_promoted";
  }

  if (status === "paused") {
    return "inbound_webhook.connection_paused";
  }

  return "inbound_webhook.connection_observation";
}

export function connectionAuditSummary(
  connection: PersistedInboundWebhookConnection,
): Prisma.InputJsonObject {
  return {
    connectionId: connection.id,
    provider: connection.provider,
    parserVersion: connection.parserRelease.version,
    status: connection.status,
    productionActivatedAt:
      connection.productionActivatedAt?.toISOString() ?? null,
  };
}

export function channelStatusAuditSummary(
  channel: Pick<
    PersistedInboundWebhookChannel,
    "id" | "connectionId" | "status" | "productionActivatedAt"
  >,
): Prisma.InputJsonObject {
  return {
    channelId: channel.id,
    connectionId: channel.connectionId,
    status: channel.status,
    productionActivatedAt: channel.productionActivatedAt?.toISOString() ?? null,
  };
}

async function assertProductionReady(
  transaction: Prisma.TransactionClient,
  connection: PersistedInboundWebhookConnection,
  options: { requireValidMetaRoute: boolean; productionDirectResume?: boolean },
): Promise<void> {
  if (connection.parserRelease.provider !== connection.provider || !inboundParserProductionEligible(connection.parserRelease)) {
    throw new ConflictException(
      "Certifique o parser antes de ativar o envio automático. Esta versão da integração não é nativa validada ou foi retirada.",
    );
  }

  if (options.productionDirectResume) {
    await assertNoReplayInFlight(transaction, connection);
    return;
  }

  const activeChannels = await transaction.inboundWebhookChannel.findMany({
    where: {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
      status: "active",
    },
    select: {
      id: true,
      routes: {
        where: {
          active: true,
          validationStatus: validRouteStatus,
          metaBusinessConnectionId: { not: null },
        },
      },
    },
  });

  if (activeChannels.length === 0) {
    throw new ConflictException(
      "Ative ao menos um canal validado antes da produção",
    );
  }

  if (options.requireValidMetaRoute) {
    for (const channel of activeChannels) {
      if (
        !(connection.provider === "unnichat"
          ? await unnichatChannelRoutable(
              transaction,
              await requireInboundWebhookChannel(
                transaction,
                connection.workspaceId,
                channel.id,
              ),
            )
          : connection.provider === "gohighlevel"
            ? await goHighLevelChannelRoutable(
                transaction,
                await requireInboundWebhookChannel(
                  transaction,
                  connection.workspaceId,
                  channel.id,
                ),
              )
            : await hasEligibleInboundMetaRoute(
              transaction,
              connection.workspaceId,
              channel.routes,
            ))
      ) {
        throw new ConflictException(
          "Todo canal ativo precisa de uma rota Meta valida",
        );
      }
    }
  }

  await assertNoReplayInFlight(transaction, connection);
}

async function assertNoReplayInFlight(
  transaction: Prisma.TransactionClient,
  connection: PersistedInboundWebhookConnection,
): Promise<void> {
  const activeReplay = await transaction.inboundWebhookReplayBatch.count({
    where: {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
      status: { in: ["queued", "processing"] },
    },
  });

  if (activeReplay > 0 || (connection.provider === "meta_cloud" && await studentReplayDispatchUnsettled(transaction, connection.workspaceId, connection.id))) {
    throw new ConflictException(
      "Finalize o replay em andamento antes de ativar a produção",
    );
  }
}

async function activateProductionSeats(
  transaction: Prisma.TransactionClient,
  connection: PersistedInboundWebhookConnection,
  options: { actorUserId: string | null; seats: ExternalChannelSeatHook },
): Promise<void> {
  if (
    !options.seats.enforcementEnabled() ||
    isBridgedWhatsappProvider(connection.provider)
  ) {
    // UAZAPI/NOD channels are billed as WhatsappInstance seats already
    // (see WhatsappSeatProvider "uazapi"); billing them again here as an
    // "external channel" seat would double-charge the workspace.
    return;
  }

  const channels = await transaction.inboundWebhookChannel.findMany({
    where: {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
      status: "active",
    },
    select: {
      id: true,
      connectedPhone: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  for (const channel of channels) {
    await options.seats.activateSeat(transaction, {
      workspaceId: connection.workspaceId,
      channelId: channel.id,
      provider: connection.provider,
      normalizedPhone: channel.connectedPhone || null,
      actorUserId: options.actorUserId ?? undefined,
    });
  }
}

async function createActivationAudit(
  transaction: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    actorUserId: string | null;
    action: string;
    targetType: string;
    targetId: string;
    resultStatus: string;
    beforeSummary: Prisma.InputJsonObject;
    afterSummary: Prisma.InputJsonObject;
  },
): Promise<void> {
  await transaction.auditLog.create({
    data: {
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      actorType: input.actorUserId ? "user" : "system",
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      reason: null,
      sourceIp: null,
      resultStatus: input.resultStatus,
      beforeSummary: input.beforeSummary,
      afterSummary: input.afterSummary,
    },
  });
}
