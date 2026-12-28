import { conversionSendingSwitchedOff } from "../config/deployment-config";
import { effectiveInboundParserStatus } from "../inbound-webhooks/inbound-webhook-parser-eligibility";
import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  conversionEventCarriesValue,
  conversionEventNameSchema,
  isSalesPlatformProvider,
  messagePhraseConfigKind,
  salesPlatformEventNames,
  salesPlatformLabels,
  providerConversionRuleIdempotentCreateInputSchema,
  providerConversionTechnicalDeliveryStateSchema,
  providerRuleCreateRequestKeySchema,
  readMessagePhraseConfig,
} from "@wpptrack/shared";
import { GOHIGHLEVEL_AUTOMATION_V2_PARSER_VERSION } from "../inbound-webhooks/providers/gohighlevel/gohighlevel-automation-v2.parser";
import type {
  GhlStageFilterDto,
  SalesPlatformProviderDto,
  MessagePhraseConfigDto,
  MessagePhraseValueModeDto,
  ProviderConversionCatalogDto,
  ProviderConversionCatalogInputDto,
  ProviderConversionEndpointDto,
  ProviderConversionEndpointSecretResultDto,
  ProviderConversionRuleAdaptInputDto,
  ProviderConversionRuleCreateInputDto,
  ProviderConversionRuleCreateResultDto,
  ProviderConversionRuleExecutionAuditDto,
  ProviderConversionRuleExecutionAuditItemDto,
  ProviderConversionRuleExecutionAuditQueryDto,
  ProviderConversionRuleCapabilitiesDto,
  ProviderConversionRuleDto,
  ProviderConversionRuleBulkRemoveResultDto,
  ProviderConversionRuleIdempotentCreateResultDto,
  ProviderConversionRuleNumberActivationResultDto,
  ProviderConversionRulePendingNumberDto,
  ProviderConversionRulePendingNumberReasonDto,
  ProviderConversionRuleScopeDto,
  ProviderConversionRuleUnifyCandidatesDto,
  ProviderConversionRuleUnifyInputDto,
  ProviderConversionRuleUnifyResultDto,
  ProviderConversionRuleUpdateInputDto,
  ProviderRuleCreateReceiptDto,
  ProviderRuleCreateReceiptLookupResultDto,
} from "@wpptrack/shared";
import { PrismaService } from "../common/prisma/prisma.service";
import { RUNTIME_ENV, type RuntimeEnv } from "../common/runtime/runtime.module";
import { parseInboundWebhooksConfig } from "../config/deployment-config";
import { startsInObservation } from "../inbound-webhooks/production-direct";
import {
  applyInboundWebhookChannelStatus,
  applyInboundWebhookConnectionStatus,
  type ExternalChannelSeatHook,
  metaRouteRequiredForProvider,
  requireInboundWebhookChannel,
  requireInboundWebhookConnection,
} from "../inbound-webhooks/inbound-webhook-production-activation";
import {
  providerRuleCreateIntentHash,
  providerRuleCreateLockId,
} from "./provider-rule-create-intent";
import {
  activationErrorCode,
  channelConnectable,
  GLOBAL_AUTO_ACTIVATED_ACTION,
  GLOBAL_AUTO_ACTIVATION_BACKOFF_MS,
  GLOBAL_RULE_CASCADE_LIMIT,
  OPERATOR_CHANNEL_ACTIONS,
  OPERATOR_CONNECTION_ACTIONS,
  pendingChannelSelect,
  type PendingChannelRow,
  pendingNumberState,
  pendingReasonFromError,
} from "./provider-rule-global-activation";
import {
  BLOCKED_REPROCESS_SCAN_LIMIT,
  BLOCKED_REPROCESS_WINDOW_DAYS,
  blockedReprocessCutoff,
  blockedReprocessWhere,
  findReprocessableExecutions,
  partitionAlreadyConverted,
  ruleAcceptsReprocess,
} from "./provider-rule-blocked-reprocess";
import { InboundWebhookMetaRouteReaderService } from "../inbound-webhooks/inbound-webhook-meta-route-reader.service";
import { isBridgedWhatsappProvider } from "../inbound-webhooks/bridged-whatsapp-providers";
import {
  listWorkspaceScopeChannels,
  PROVIDER_RULE_GLOBAL_PRECEDENCE,
  providerRuleCapabilities,
  providerRuleChannelProviders,
  scanWorkspaceScopeChannels,
  providerRuleCoversChannel,
  providerRuleGateConnectionId,
  providerRuleIsSalesPlatform,
  providerRuleNumberGateConnectionId,
  providerRuleOrigin,
  providerRuleOriginRequiresConnection,
  providerRuleOriginUnifiable,
  providerRuleScope,
  samePhoneChannels,
  selectApplicableProviderRules,
  type ProviderRuleOrigin,
  type ScopedChannel,
  type ScopedProviderRule,
  WHATSAPP_CHANNEL_PROVIDERS,
} from "./provider-rule-scope";
import {
  assertWebhookCreate,
  assertWebhookEventFree,
  assertWebhookUpdate,
  isWebhookRule,
  webhookFamilyProviderOf,
  lockWebhookRules,
} from "./webhook-rule-policy";
import {
  readWebhookValueSource,
  webhookRuleConfig,
} from "../inbound-webhooks/providers/webhook/webhook-automation-v1.parser";
import {
  LEAD_SUBMITTED_AWAITING_RULE_DAYS,
  LEAD_SUBMITTED_AWAITING_RULE_SCAN,
  LEAD_SUBMITTED_DEFERRED_TO_RULE,
  leadSubmittedRuleOverrideEnabled,
} from "./lead-submitted-rule-override";

const ruleNotFoundMessage = "Regra de conversao do provedor nao encontrada";
const connectionNotFoundMessage = "Conexao nao encontrada";
const endpointNotFoundMessage = "Endpoint de automação não encontrado";

const providerRuleInclude = {
  conversionRule: true,
  connection: true,
  parserRelease: true,
  channels: {
    orderBy: { createdAt: "asc" },
    // "Número removido": whether the chosen number still exists (its
    // connection, and in the nod the WhatsApp connection of a Uazapi/WAHA
    // bridge, which Integrations "removes" by suspending it).
    include: {
      channel: {
        select: {
          connection: { select: { removedAt: true } },
          whatsappInstance: { select: { status: true } },
        },
      },
    },
  },
  endpoint: true,
  catalog: {
    include: {
      attributes: {
        orderBy: { position: "asc" },
      },
      variants: {
        orderBy: { createdAt: "asc" },
      },
    },
  },
  executions: {
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    take: 1,
  },
} satisfies Prisma.ProviderConversionRuleConfigInclude;

type PersistedProviderRule = Prisma.ProviderConversionRuleConfigGetPayload<{
  include: typeof providerRuleInclude;
}>;

type ScopeInfo = {
  effectiveChannelIds: string[];
  overriddenChannelIds: string[];
  overriddenBy: Array<{ channelId: string; providerRuleIds: string[] }>;
  duplicatePhoneChannelIds: string[];
  observationCanonicalChannels: Array<{ canonicalChannelId: string; productionChannelIds: string[] }>;
};

/** Umbler/Unnichat automations: "Unificar" folds them per provider + event. */
function isUnifiableAutomationOrigin(
  origin: ProviderRuleOrigin | null | undefined,
): boolean {
  return origin === "automation_unnichat" || origin === "automation_umbler";
}

/**
 * Origins that may take "Todos os numeros da <plataforma> (todas as
 * conexoes)": the unifiable automations plus the ROI Chat purchase (one
 * connection per number). ROI Chat is new, so it has no legacy per-connection
 * duplicates to "Unificar". GoHighLevel (one connection per location) is new
 * too: its rule is born for every GHL location of the workspace.
 */
function supportsCrossConnectionScope(
  origin: ProviderRuleOrigin | null | undefined,
): boolean {
  return (
    isUnifiableAutomationOrigin(origin) ||
    origin === "automation_roichat" ||
    origin === "automation_gohighlevel"
  );
}

/** Columns of the optional GoHighLevel "Pipeline + etapa" filter (null clears). */
function ghlStageColumns(stage: GhlStageFilterDto | null) {
  return {
    ghlPipelineId: stage?.pipelineId ?? null,
    ghlPipelineName: stage?.pipelineName ?? null,
    ghlStageId: stage?.stageId ?? null,
    ghlStageName: stage?.stageName ?? null,
  };
}

/**
 * Events a GoHighLevel rule WITHOUT the pipeline + stage filter (reader
 * automation-v1) may convert. A rule with the filter (opportunity reader,
 * automation-v2) takes every message-pixel event.
 */
const GOHIGHLEVEL_RULE_EVENTS: readonly string[] = [
  "LeadSubmitted",
  "QualifiedLead",
  "Purchase",
];

/**
 * "Numero removido": the rule can no longer receive anything because the
 * number it belongs to was removed. Endpoint automations: their connection
 * (anchor of the URL) was removed. Specific rules: every chosen number's
 * connection was removed. Read-only: the rule itself is never changed here.
 */
export function providerRuleNumberRemoved(rule: {
  scope?: string | null;
  connectionId: string | null;
  connection?: { provider: string; removedAt: Date | null } | null;
  conversionRule: { triggerType: string; eventName: string };
  parserRelease?: { provider: string } | null;
  channels: ReadonlyArray<{
    channel?: {
      connection?: { removedAt: Date | null } | null;
      whatsappInstance?: { status: string } | null;
    } | null;
  }>;
}): boolean {
  const origin = providerRuleOrigin({
    conversionRule: rule.conversionRule,
    parserRelease: rule.parserRelease ?? null,
    connection: rule.connection ?? null,
  });
  if (
    origin &&
    providerRuleOriginRequiresConnection(origin) &&
    rule.connectionId &&
    rule.connection?.removedAt
  )
    return true;
  if (providerRuleScope(rule) !== "specific_numbers") return false;
  return (
    rule.channels.length > 0 &&
    rule.channels.every(
      (scope) =>
        Boolean(scope.channel?.connection?.removedAt) ||
        // nod: a Uazapi/WAHA number deleted in Integrations (suspended).
        scope.channel?.whatsappInstance?.status === "suspended",
    )
  );
}

/** The rule's own connection (anchor of its deliveries and URL) is live. */
function unifyTargetAnchorLive(rule: PersistedProviderRule): boolean {
  return Boolean(rule.connectionId && rule.connection && !rule.connection.removedAt);
}

/** An existing automation rule "todas as conexoes" that can be the target. */
function unifyAutomationTargetEligible(rule: PersistedProviderRule): boolean {
  return (
    providerRuleScope(rule) === "all_numbers" &&
    rule.crossConnectionScope === true &&
    unifyTargetAnchorLive(rule) &&
    Boolean(rule.endpoint)
  );
}

/**
 * Automation "Unificar" without a target yet: the requested rule that will
 * become "todas as conexoes" (keeps its URL, history, value and mode). A
 * live connection and URL first; an "all numbers" rule before a specific
 * one; then the oldest.
 */
function automationPromotionTarget(
  rules: readonly PersistedProviderRule[],
): PersistedProviderRule | null {
  return (
    [...rules]
      .filter((rule) => unifyTargetAnchorLive(rule) && rule.endpoint)
      .sort((left, right) => {
        const leftCross = left.crossConnectionScope === true ? 0 : 1;
        const rightCross = right.crossConnectionScope === true ? 0 : 1;
        if (leftCross !== rightCross) return leftCross - rightCross;
        const leftGlobal = providerRuleScope(left) === "all_numbers" ? 0 : 1;
        const rightGlobal = providerRuleScope(right) === "all_numbers" ? 0 : 1;
        if (leftGlobal !== rightGlobal) return leftGlobal - rightGlobal;
        return left.createdAt.getTime() - right.createdAt.getTime();
      })[0] ?? null
  );
}

/** What differs between automation rules being unified. */
function unifyDifferences(
  rules: readonly PersistedProviderRule[],
): Array<"mode" | "value" | "currency" | "contentName"> {
  const distinct = (values: unknown[]) => new Set(values.map((v) => v ?? null)).size > 1;
  const result: Array<"mode" | "value" | "currency" | "contentName"> = [];
  if (distinct(rules.map((rule) => rule.mode))) result.push("mode");
  if (distinct(rules.map((rule) => rule.conversionRule.defaultValueCents)))
    result.push("value");
  if (distinct(rules.map((rule) => rule.conversionRule.defaultCurrency)))
    result.push("currency");
  if (distinct(rules.map((rule) => rule.conversionRule.defaultContentName)))
    result.push("contentName");
  return result;
}

function unifyMemberDto(rule: PersistedProviderRule) {
  return {
    ruleId: rule.id,
    name: rule.conversionRule.name,
    connectionId: rule.connectionId,
    scope: providerRuleScope(rule),
    crossConnectionScope: rule.crossConnectionScope === true,
    mode: rule.mode,
    defaultValueCents: rule.conversionRule.defaultValueCents ?? null,
    defaultCurrency: rule.conversionRule.defaultCurrency ?? null,
    defaultContentName: rule.conversionRule.defaultContentName ?? null,
    numberRemoved: providerRuleNumberRemoved(rule),
  };
}

type GlobalNumberActivation = {
  channelId: string;
  outcome: "promoted" | "already_live" | "pending";
  reason: ProviderConversionRulePendingNumberReasonDto | null;
  errorCode?: string;
};

/**
 * Fase 6.5/6.7: a Braip or Yampi rule has no per-rule URL to reopen or rotate
 * (the platform receives only through the workspace single URL).
 */
type SingleUrlOnlyPlatform = "braip" | "yampi";
function isSingleUrlOnlyPlatform(
  platform: string | null,
): platform is SingleUrlOnlyPlatform {
  return platform === "braip" || platform === "yampi";
}
function singleUrlOnlyMessage(platform: SingleUrlOnlyPlatform): string {
  const name = salesPlatformLabels[platform];
  return `A ${name} recebe só pela URL única da conta: gere, mostre ou gire a URL em Integrações → ${name}`;
}
const roichatNumberUrlOnlyMessage =
  "O ROI Chat manda a compra pela URL de cada número: confira em Integrações → ROI Chat";

@Injectable()
export class ProviderConversionRulesService {
  private readonly logger = new Logger(ProviderConversionRulesService.name);
  /**
   * Last FAILED automatic attempt per number (epoch ms), kept in memory by
   * this API instance. The audit of a repeated failure is deduplicated, so
   * the audit trail alone would pin the backoff to the FIRST failure and the
   * number would be retried on every sweep after 6 h; this map makes the
   * backoff follow the latest real attempt without writing more audit rows.
   * Per instance and lost on restart: the durable audit stays the floor.
   */
  private readonly autoActivationFailures = new Map<string, number>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv = process.env,
  ) {}

  async listRules(workspaceId: string): Promise<ProviderConversionRuleDto[]> {
    this.requireRulesEnabled();
    const rules = await this.prisma.providerConversionRuleConfig.findMany({
      where: {
        workspaceId,
        removedAt: null,
      },
      include: providerRuleInclude,
      orderBy: { createdAt: "desc" },
    });

    return this.toDtos(this.prisma, workspaceId, rules, rules);
  }

  async listRuleExecutions(
    workspaceId: string,
    providerRuleId: string,
    query: ProviderConversionRuleExecutionAuditQueryDto,
  ): Promise<ProviderConversionRuleExecutionAuditDto> {
    this.requireRulesEnabled();
    const rule = await this.requireRule(
      this.prisma,
      workspaceId,
      providerRuleId,
    );
    const where: Prisma.ProviderConversionRuleExecutionWhereInput = {
      workspaceId,
      providerRuleId,
      ...(query.status ? { status: query.status } : {}),
    };

    const [executions, totalItems, statusCounts] = await Promise.all([
      this.prisma.providerConversionRuleExecution.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          channel: true,
          purchaseReview: { select: { id: true } },
        },
      }),
      this.prisma.providerConversionRuleExecution.count({ where }),
      this.prisma.providerConversionRuleExecution.groupBy({
        by: ["status"],
        where: { workspaceId, providerRuleId },
        _count: { _all: true },
      }),
    ]);
    const leadIds = [
      ...new Set(
        executions
          .map((execution) => execution.leadId)
          .filter((leadId): leadId is string => Boolean(leadId)),
      ),
    ];
    const leads = leadIds.length
      ? await this.prisma.lead.findMany({
          where: { workspaceId, id: { in: leadIds } },
          select: { id: true, name: true, phoneDisplay: true },
        })
      : [];
    const leadsById = new Map(leads.map((lead) => [lead.id, lead]));
    const summary = {
      total: 0,
      observed: 0,
      eligible: 0,
      materialized: 0,
      duplicate: 0,
      blocked: 0,
      failed: 0,
    };
    for (const statusCount of statusCounts) {
      summary[statusCount.status] = statusCount._count._all;
      summary.total += statusCount._count._all;
    }
    const blockedReprocess = await this.blockedReprocessSummary(
      workspaceId,
      rule,
    );
    const leadsAwaitingRule = await this.leadsAwaitingRuleSummary(
      workspaceId,
      rule,
    );

    return {
      providerRuleId,
      eventName: conversionEventNameSchema.parse(rule.conversionRule.eventName),
      summary,
      blockedReprocess,
      ...(leadsAwaitingRule ? { leadsAwaitingRule } : {}),
      items: executions.map((execution) => {
        const lead = execution.leadId
          ? (leadsById.get(execution.leadId) ?? null)
          : null;
        const normalized = execution.normalizedResult;
        const matchedTriggerPhrase =
          typeof normalized === "object" &&
          normalized !== null &&
          "matchedTriggerPhrase" in normalized
            ? String(normalized.matchedTriggerPhrase || "") || null
            : null;

        return {
          executionId: execution.id,
          sourceDeliveryId: execution.sourceDeliveryId,
          occurredAt: execution.occurredAt.toISOString(),
          status: execution.status,
          reasonCode: execution.reasonCode,
          matchedTriggerPhrase,
          channel: execution.channel
            ? {
                id: execution.channel.id,
                name: execution.channel.channelName,
                connectedPhone: execution.channel.connectedPhone,
              }
            : null,
          leadId: execution.leadId,
          leadName: lead?.name ?? null,
          phoneDisplay: lead?.phoneDisplay ?? null,
          valueCents: execution.valueCents,
          currency: execution.currency,
          conversionEventLogId: execution.conversionEventLogId,
          purchaseReviewId: execution.purchaseReview?.id ?? null,
          attemptCount: execution.attemptCount,
          processedAt: execution.processedAt?.toISOString() ?? null,
          technicalDelivery: this.auditTechnicalDelivery(normalized),
          lastProductionFailure: this.auditProductionFailure(normalized),
        };
      }),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / query.pageSize)),
      },
    };
  }

  /**
   * Tarefa 20 observability: entries deferred to THIS rule more than
   * LEAD_SUBMITTED_AWAITING_RULE_DAYS ago whose lead still has no
   * LeadSubmitted sent by a rule. Read-only (never sends anything); logged
   * as `lead_submitted_awaiting_rule` for the backoffice. Flag off or another
   * event: undefined, no query.
   */
  private async leadsAwaitingRuleSummary(
    workspaceId: string,
    rule: PersistedProviderRule,
  ): Promise<ProviderConversionRuleExecutionAuditDto["leadsAwaitingRule"]> {
    if (
      !leadSubmittedRuleOverrideEnabled(this.env) ||
      rule.conversionRule.eventName !== "LeadSubmitted"
    )
      return undefined;
    const olderThanDays = LEAD_SUBMITTED_AWAITING_RULE_DAYS;
    const before = new Date(Date.now() - olderThanDays * 24 * 3600_000);
    const receipts = await this.prisma.conversionEventLog.findMany({
      where: {
        workspaceId,
        eventName: "LeadSubmitted",
        errorCode: LEAD_SUBMITTED_DEFERRED_TO_RULE,
        leadId: { not: null },
        eventOccurredAt: { lt: before },
        sourcePayload: {
          path: ["leadSubmittedDeferredToRuleIds"],
          array_contains: [rule.id],
        },
      },
      select: { leadId: true },
      orderBy: { eventOccurredAt: "desc" },
      take: LEAD_SUBMITTED_AWAITING_RULE_SCAN,
    });
    const leadIds = [
      ...new Set(receipts.flatMap((row) => (row.leadId ? [row.leadId] : []))),
    ];
    if (leadIds.length === 0)
      return { count: 0, olderThanDays, capped: false };
    const sent = await this.prisma.conversionEventLog.findMany({
      where: {
        workspaceId,
        eventName: "LeadSubmitted",
        leadId: { in: leadIds },
        status: { notIn: ["shadow_observed", "imported", "not_eligible", "skipped"] },
        OR: [
          { sourceTrigger: { endsWith: ":message_phrase" } },
          { sourceTrigger: { endsWith: ":structured_catalog" } },
          { sourceTrigger: { endsWith: ":provider_automation" } },
          // nod: a Lead recebido registered manually on the lead (#158) also
          // means the lead is no longer waiting for the rule.
          { sourceTrigger: "manual_conversion" },
        ],
      },
      select: { leadId: true },
    });
    const sentIds = new Set(sent.map((row) => row.leadId));
    const count = leadIds.filter((id) => !sentIds.has(id)).length;
    const capped = receipts.length >= LEAD_SUBMITTED_AWAITING_RULE_SCAN;
    if (count > 0) {
      this.logger.warn(
        JSON.stringify({
          event: "lead_submitted_awaiting_rule",
          workspaceId,
          providerRuleId: rule.id,
          leadsAwaitingRule: count,
          olderThanDays,
          capped,
        }),
      );
    }
    return { count, olderThanDays, capped };
  }

  /**
   * Counts behind "Reprocessar bloqueadas": executions stopped only because
   * their number was not live yet. `ready` is what a reprocess would retry
   * now (number live, inside the Meta window); the button is enabled only
   * when it is above zero.
   */
  private async blockedReprocessSummary(
    workspaceId: string,
    rule: PersistedProviderRule,
  ): Promise<
    NonNullable<ProviderConversionRuleExecutionAuditDto["blockedReprocess"]>
  > {
    const base = blockedReprocessWhere(workspaceId, rule.id);
    const cutoff = blockedReprocessCutoff(new Date());
    const [inWindow, expired, ready] = await Promise.all([
      this.prisma.providerConversionRuleExecution.count({
        where: { ...base, occurredAt: { gte: cutoff } },
      }),
      this.prisma.providerConversionRuleExecution.count({
        where: { ...base, occurredAt: { lt: cutoff } },
      }),
      // Exactly what a reprocess would retry (same filters, same scan).
      findReprocessableExecutions(this.prisma, {
        workspaceId,
        rule,
        cutoff,
        limit: BLOCKED_REPROCESS_SCAN_LIMIT,
      }),
    ]);
    // Same split as the reprocess run: would-be duplicates are not "ready".
    const split = await partitionAlreadyConverted(this.prisma, {
      workspaceId,
      executions: ready,
      includeAutoLead: leadSubmittedRuleOverrideEnabled(this.env),
      previewRoute: (route) =>
        new InboundWebhookMetaRouteReaderService(this.prisma).previewRoute(
          route,
        ),
    });
    const readyCount = Math.min(split.ready.length, inWindow);
    const alreadyConverted = Math.min(
      split.alreadyConverted.length,
      Math.max(0, inWindow - readyCount),
    );
    return {
      windowDays: BLOCKED_REPROCESS_WINDOW_DAYS,
      ready: readyCount,
      stillBlocked: Math.max(0, inWindow - readyCount - alreadyConverted),
      alreadyConverted,
      expired,
      ruleSendsNow: ruleAcceptsReprocess(rule),
    };
  }

  private auditJsonObject(
    value: Prisma.JsonValue | null | undefined,
  ): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private auditIsoDate(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const parsed = new Date(value);

    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  private auditReasonCode(value: unknown): string | null {
    return typeof value === "string" && value.trim().length > 0
      ? value.trim().slice(0, 160)
      : null;
  }

  private auditTechnicalDelivery(
    normalizedResult: Prisma.JsonValue | null,
  ): ProviderConversionRuleExecutionAuditItemDto["technicalDelivery"] {
    const technical = this.auditJsonObject(
      this.auditJsonObject(normalizedResult)?.technicalDelivery as
        | Prisma.JsonValue
        | undefined,
    );
    const state = providerConversionTechnicalDeliveryStateSchema.safeParse(
      technical?.state,
    );
    if (!state.success) {
      return null;
    }

    return {
      state: state.data,
      retryable: technical?.retryable === true,
      reasonCode: this.auditReasonCode(technical?.reasonCode),
      updatedAt: this.auditIsoDate(technical?.updatedAt),
    };
  }

  private auditProductionFailure(
    normalizedResult: Prisma.JsonValue | null,
  ): ProviderConversionRuleExecutionAuditItemDto["lastProductionFailure"] {
    const failure = this.auditJsonObject(
      this.auditJsonObject(normalizedResult)?.lastProductionFailure as
        | Prisma.JsonValue
        | undefined,
    );
    const code = this.auditReasonCode(failure?.code);

    return code
      ? { code, failedAt: this.auditIsoDate(failure?.failedAt) }
      : null;
  }

  createRule(
    workspaceId: string,
    input: ProviderConversionRuleCreateInputDto,
    actorUserId: string,
  ): Promise<ProviderConversionRuleCreateResultDto>;
  createRule(
    workspaceId: string,
    input: ProviderConversionRuleCreateInputDto,
    actorUserId: string,
    requestKey: string,
  ): Promise<ProviderConversionRuleIdempotentCreateResultDto>;
  async createRule(
    workspaceId: string,
    input: ProviderConversionRuleCreateInputDto,
    actorUserId: string,
    requestKey?: string,
  ): Promise<
    | ProviderConversionRuleCreateResultDto
    | ProviderConversionRuleIdempotentCreateResultDto
  > {
    const config = this.requireRulesEnabled();
    if (requestKey !== undefined) {
      this.requireCreateRequestKey(requestKey);
      const parsed =
        providerConversionRuleIdempotentCreateInputSchema.safeParse(input);
      if (!parsed.success) throw new BadRequestException("Payload inválido");
      input = parsed.data;
    }
    const requestHash =
      requestKey === undefined
        ? null
        : providerRuleCreateIntentHash(workspaceId, input);
    this.assertUniqueCatalogVariants(input);
    let secret: string | null = null;
    let ruleMode: "observation" | "production" = "observation";
    // Fase 5.3: a rule created for the workspace URL (perRuleUrl: false) keeps
    // its endpoint only as the internal anchor of the routed callbacks.
    let perRuleUrlDisabled = false;

    const result = await this.prisma
      .$transaction(
        async (transaction) => {
          if (requestKey !== undefined) {
            // READ COMMITTED: the read AFTER this transaction-scoped lock sees
            // the previous winner's committed claim, even across API instances.
            const lockId = providerRuleCreateLockId(workspaceId, requestKey);
            await transaction.$queryRaw`SELECT pg_advisory_xact_lock(${lockId}::bigint)::text`;
          }
          // Webhook / n8n (porte do SaaS 098d0950): anchored on a live
          // WhatsApp connection of the workspace (all numbers), URL per rule.
          // XMAX CRM follows the same model (URL per rule, every number,
          // one rule per event), with its own reader and a fixed value.
          // Kinbox (porte do SaaS) follows it too, with the Kinbox body reader.
          const webhookProvider =
            input.triggerType === "provider_automation" &&
            (input.automationSource === "webhook" ||
              input.automationSource === "xmax" ||
              input.automationSource === "kinbox")
              ? input.automationSource
              : null;
          const webhookRule = webhookProvider !== null;
          // Message/catalog/label rules may span connections and then carry no
          // connection; the Umbler automation always names its connection.
          // Webhook / n8n without a connection informed: the API picks the
          // anchor (it only stores the deliveries and owns the URL).
          const connection = input.connectionId
            ? await transaction.inboundWebhookConnection.findFirst({
                where: {
                  id: input.connectionId,
                  workspaceId,
                  removedAt: null,
                },
                include: { parserRelease: true },
              })
            : webhookRule
              ? await this.webhookAnchorConnection(transaction, workspaceId)
              : null;

          if (input.connectionId && !connection) {
            throw new NotFoundException(connectionNotFoundMessage);
          }

          if (requestKey !== undefined) {
            const claim = await transaction.providerRuleCreateClaim.findUnique({
              where: { workspaceId_requestKey: { workspaceId, requestKey } },
            });
            if (claim) {
              // Webhook / n8n without a connection informed: the claim holds
              // the anchor the API picked, never sent by the client (the body
              // hash still has to match).
              const apiPickedAnchor = webhookRule && !input.connectionId;
              if (
                claim.requestHash !== requestHash ||
                (claim.connectionId !== null &&
                  !apiPickedAnchor &&
                  claim.connectionId !== (input.connectionId ?? null))
              ) {
                throw this.createReceiptConflict(
                  "provider_rule_create_key_conflict",
                  "Chave de tentativa ja usada com outra solicitacao",
                );
              }
              return {
                outcome: "replayed" as const,
                receipt: await this.safeCreateReceipt(transaction, claim),
              };
            }
          }

          // Fase 4a: a sales-platform rule (Payt; Braip since 6.5) sits on a
          // WhatsApp connection (the one of its numbers) only as the anchor
          // of its signed URL; the parser release stored with the rule
          // identifies the platform contract.
          const salesPlatform =
            input.triggerType === "provider_automation" &&
            isSalesPlatformProvider(input.automationSource)
              ? input.automationSource
              : null;
          const isPaytAutomation = salesPlatform !== null;
          if (
            salesPlatform &&
            !(salesPlatformEventNames as readonly string[]).includes(
              input.eventName,
            )
          ) {
            // The HTTP schema enforces this too. Keep the invariant at the
            // service boundary for internal callers and future entry points.
            throw new BadRequestException(
              `A ${salesPlatformLabels[salesPlatform]} envia compra aprovada, Pix/boleto gerado ou carrinho abandonado`,
            );
          }
          // Fase 6.8 (porte do #183): the ROI Chat purchase rule belongs to a
          // ROI Chat connection (its numbers' URLs receive the purchase) and
          // only sends Purchase. No private-integration gate in the nod.
          const automationSource =
            input.triggerType === "provider_automation"
              ? input.automationSource
              : undefined;
          // A sales-platform rule may be anchored on a ROI Chat number's
          // connection: that does not make it a ROI Chat purchase rule.
          const roichatRule =
            input.triggerType === "provider_automation" &&
            salesPlatform === null &&
            !webhookRule &&
            (automationSource === "roichat" ||
              connection?.provider === "roichat");
          if (roichatRule) {
            if (
              connection?.provider !== "roichat" ||
              automationSource !== "roichat"
            ) {
              throw new BadRequestException(
                "A compra do ROI Chat pertence a uma conexão ROI Chat",
              );
            }
            if (input.eventName !== "Purchase") {
              throw new BadRequestException("O ROI Chat envia somente compra");
            }
          }
          if (webhookRule) {
            assertWebhookCreate({ connection, scope: input.scope });
            await lockWebhookRules(transaction, workspaceId);
            await assertWebhookEventFree(
              transaction,
              workspaceId,
              input.eventName,
              webhookProvider ?? "webhook",
            );
          }

          const productFilterCodes =
            input.triggerType === "provider_automation"
              ? (input.productFilterCodes ?? [])
              : [];
          if (productFilterCodes.length > 0 && !isPaytAutomation) {
            throw new BadRequestException(
              "Filtro de produto só existe para plataformas de venda",
            );
          }
          // Fase 6.5/6.7: the Braip and the Yampi receive only through their
          // workspace single URL: the per-rule URL is always born disabled
          // (internal anchor).
          perRuleUrlDisabled =
            input.triggerType === "provider_automation" &&
            (input.perRuleUrl === false ||
              isSingleUrlOnlyPlatform(salesPlatform) ||
              // Fase 6.8: the ROI Chat purchase arrives on each number's own URL.
              roichatRule);

          if (
            input.triggerType === "provider_automation" &&
            !isPaytAutomation &&
            !webhookRule &&
            connection &&
            ![
              "umbler",
              "uazapi",
              "unnichat",
              "roichat",
              "gohighlevel",
              "stevo",
            ].includes(
              connection.provider,
            )
          ) {
            throw new BadRequestException(
              "Automação por tag ainda só está disponível para este provedor",
            );
          }
          if (
            isPaytAutomation &&
            isSalesPlatformProvider(connection?.provider)
          ) {
            // A sales platform has no WhatsApp number to activate: the rule
            // is bound to the connection of its numbers (as in the SaaS).
            throw new BadRequestException(
              "Escolha a conexão de WhatsApp dos números desta regra",
            );
          }

          const scope: ProviderConversionRuleScopeDto =
            input.scope ?? "specific_numbers";
          const origin: ProviderRuleOrigin = webhookRule
            ? webhookProvider === "xmax"
              ? "automation_xmax"
              : webhookProvider === "kinbox"
                ? "automation_kinbox"
                : "automation_webhook"
            : this.createOrigin(input, connection, salesPlatform);
          // "Todos os numeros da <plataforma> (todas as conexoes)": explicit,
          // only for Umbler/Unnichat automations (and, since 6.8, the ROI
          // Chat purchase) for all numbers.
          const crossConnectionScope =
            input.triggerType === "provider_automation" &&
            input.crossConnectionScope === true;
          if (
            crossConnectionScope &&
            (!supportsCrossConnectionScope(origin) || scope !== "all_numbers")
          ) {
            throw new BadRequestException(
              "Todas as conexões só existe para automações Unnichat/Umbler/ROI Chat/GoHighLevel em todos os números",
            );
          }
          if (
            origin === "automation_gohighlevel" &&
            !(input.triggerType === "provider_automation" && input.ghlStage) &&
            !GOHIGHLEVEL_RULE_EVENTS.includes(input.eventName)
          ) {
            throw new BadRequestException(
              "A etapa do GoHighLevel envia Lead recebido, lead qualificado ou compra",
            );
          }
          if (!connection && providerRuleOriginRequiresConnection(origin)) {
            throw new BadRequestException(
              "Informe a conexao que recebe o webhook desta automacao",
            );
          }
          // Bound (historical shape) when the origin needs its connection, or
          // when every chosen number is on the informed connection. A rule
          // for all numbers, or for numbers of several connections, is
          // unbound: parser and production gates come from each occurrence.
          const bound =
            connection !== null &&
            (providerRuleOriginRequiresConnection(origin) ||
              (scope === "specific_numbers" &&
                (await this.channelsOnConnection(
                  transaction,
                  workspaceId,
                  connection.id,
                  input.channelIds,
                ))));

          // Endpoint automations (signed URL of the rule): Umbler, Payt (and
          // Braip, 6.5) and, since Fase 4b, Unnichat.
          const endpointAutomationProvider =
            input.triggerType !== "provider_automation"
              ? null
              : salesPlatform
                ? salesPlatform
                : webhookProvider
                  ? webhookProvider
                  : connection?.provider === "umbler" ||
                    connection?.provider === "unnichat" ||
                    connection?.provider === "roichat" ||
                    // GoHighLevel (porte do SaaS e279af76): the Workflow's
                    // Webhook action calls the rule URL.
                    connection?.provider === "gohighlevel"
                  ? connection.provider
                  : null;
          if (endpointAutomationProvider) {
            secret = this.generateSecret();
          }

          if (bound && connection) {
            await this.assertChannelsForProvider(
              transaction,
              workspaceId,
              connection.id,
              salesPlatform ?? webhookProvider ?? connection.provider,
              input.channelIds,
            );
          } else {
            await this.assertChannelsForOrigin(
              transaction,
              workspaceId,
              {
                origin,
                messageAuthorScope:
                  input.triggerType === "provider_automation"
                    ? null
                    : input.messageAuthorScope,
              },
              input.channelIds,
            );
          }

          const ghlStage =
            input.triggerType === "provider_automation"
              ? input.ghlStage
              : undefined;
          const parserRelease = !bound
            ? null
            : endpointAutomationProvider
              ? ((endpointAutomationProvider === "gohighlevel" && ghlStage
                  ? // GoHighLevel: only a rule that chose pipeline + stage is
                    // born on the opportunity reader (automation-v2). Without
                    // the filter the rule stays on automation-v1.
                    await transaction.inboundWebhookParserRelease.findFirst({
                      where: {
                        provider: "gohighlevel",
                        version: GOHIGHLEVEL_AUTOMATION_V2_PARSER_VERSION,
                        status: { not: "retired" },
                      },
                    })
                  : null) ??
                (await transaction.inboundWebhookParserRelease.findFirst({
                  where: {
                    provider: endpointAutomationProvider,
                    version: "automation-v1",
                    status: { not: "retired" },
                  },
                })))
              : (connection?.parserRelease ?? null);
          // GoHighLevel "Pipeline + etapa" filter: only on a GoHighLevel rule
          // bound to the opportunity reader.
          if (
            ghlStage &&
            !(
              connection?.provider === "gohighlevel" &&
              parserRelease?.version === GOHIGHLEVEL_AUTOMATION_V2_PARSER_VERSION
            )
          ) {
            throw new BadRequestException(
              "O filtro de pipeline e etapa só existe nas regras do GoHighLevel",
            );
          }

          if (bound && !parserRelease) {
            throw new ConflictException(
              "Parser da conexao ainda nao esta disponivel",
            );
          }

          const automationTriggerPhrases =
            input.triggerType === "provider_automation" &&
            origin === "whatsapp_label"
              ? (
                  input.triggerLabels?.map((label) => label.name) ??
                  input.triggerPhrases ??
                  []
                )
                  .map((phrase) => phrase.trim())
                  .filter(Boolean)
              : [];
          if (
            input.triggerType === "provider_automation" &&
            origin === "whatsapp_label" &&
            automationTriggerPhrases.length === 0
          ) {
            throw new BadRequestException(
              "Informe ao menos uma etiqueta para automacao por tag UAZAPI",
            );
          }

          // Fase 6.1c (produção direta): sem modo pedido, a regra de uma
          // integração validada nasce enviando. Observação só para leitor
          // ainda não validado (ou com o envio desligado no servidor).
          const parserStatus = parserRelease
            ? effectiveInboundParserStatus(parserRelease)
            : null;
          const modeDefaulted = input.mode === undefined;
          // Webhook / n8n: every rule starts in observation (as in the SaaS);
          // the reader itself is certified by migration (production direct).
          ruleMode =
            input.mode ??
            (webhookRule
              ? "observation"
              : this.bornRuleMode(config, parserStatus));
          this.assertModeAllowed(ruleMode, parserStatus);
          let defaultValueCents: number | null = null;
          let defaultCurrency: string | null = null;
          let defaultContentName: string | null = null;
          let defaultItems: Prisma.InputJsonValue | typeof Prisma.DbNull =
            Prisma.DbNull;

          // Eventos sem valor chegam do schema sem nenhum campo monetario, entao
          // ler os tres campos direto e o suficiente para nao gravar valor
          // fantasma em QualifiedLead, OrderShipped e afins.
          if (input.triggerType === "message_phrase") {
            defaultValueCents = input.defaultValueCents ?? null;
            defaultCurrency = input.defaultCurrency ?? null;
            defaultContentName = input.defaultContentName ?? null;
            defaultItems = this.messagePhraseConfig({
              valueMode: input.valueMode,
              exampleMessage: input.exampleMessage ?? null,
            });
          } else if (input.triggerType === "provider_automation") {
            defaultValueCents = input.defaultValueCents ?? null;
            defaultCurrency = input.defaultCurrency ?? null;
            defaultContentName = input.defaultContentName ?? null;
            if (origin === "whatsapp_label") {
              defaultItems = this.uazapiLabelsConfig(input.triggerLabels ?? [], {
                // Label ids only identify a label inside one instance.
                nameOnly: !bound,
              });
            }
            if (webhookRule) {
              // XMAX CRM: always the rule's fixed value.
              defaultItems = webhookRuleConfig(
                webhookProvider === "xmax"
                  ? "fixed"
                  : (input.webhookValueSource ?? "received"),
              ) as Prisma.InputJsonValue;
            }
          } else if (input.triggerType === "structured_catalog") {
            defaultCurrency = input.catalog.currency;
            defaultContentName = input.catalog.productName;
          }

          const conversionRule = await transaction.conversionRule.create({
            data: {
              workspaceId,
              name: input.name,
              triggerType: input.triggerType,
              triggerValue:
                input.triggerType === "provider_automation"
                  ? (automationTriggerPhrases[0] ?? input.triggerType)
                  : input.triggerPhrases[0],
              matchMode: "exact",
              eventName: input.eventName,
              pixelId: null,
              defaultValueCents,
              defaultCurrency,
              defaultContentName,
              defaultItems,
              active: true,
            },
          });

          const providerRule =
            await transaction.providerConversionRuleConfig.create({
              data: {
                workspaceId,
                conversionRuleId: conversionRule.id,
                connectionId: bound ? connection!.id : null,
                parserReleaseId: bound ? parserRelease!.id : null,
                scope,
                ...(crossConnectionScope ? { crossConnectionScope: true } : {}),
                mode: ruleMode,
                messageTriggerPhrases:
                  input.triggerType === "provider_automation"
                    ? automationTriggerPhrases
                    : input.triggerPhrases,
                messageAuthorScope:
                  input.triggerType === "provider_automation"
                    ? null
                    : input.messageAuthorScope,
                productFilterCodes,
                ...(ghlStage ? ghlStageColumns(ghlStage) : {}),
                productionActivatedAt:
                  ruleMode === "production" ? new Date() : null,
                createdByUserId: actorUserId,
              },
            });

          if (input.channelIds.length > 0) {
            await transaction.providerConversionRuleChannel.createMany({
              data: input.channelIds.map((channelId) => ({
                workspaceId,
                providerRuleId: providerRule.id,
                channelId,
              })),
            });
          }

          if (secret) {
            await transaction.providerConversionRuleEndpoint.create({
              data: {
                workspaceId,
                providerRuleId: providerRule.id,
                secretHash: this.hashSecret(secret),
                ...(perRuleUrlDisabled
                  ? { publicUrlDisabledAt: new Date() }
                  : {}),
              },
            });
          }

          if (input.triggerType === "structured_catalog") {
            await this.createCatalog(
              transaction,
              workspaceId,
              providerRule.id,
              input.catalog,
            );
          }

          // "Ativar envio" pedido explicitamente: a cascata estrita de sempre
          // (promove números e conexão, ou recusa com o motivo). Nascendo em
          // produção por padrão, os números de uma integração validada já
          // nascem ativos; um número ou conexão que o operador pausou fica
          // como está (nada é retomado implicitamente) e a regra mostra o
          // motivo de cada número que ainda não envia.
          if (ruleMode === "production" && !modeDefaulted) {
            await this.activateScopedProduction(transaction, {
              workspaceId,
              providerRuleId: providerRule.id,
              boundConnectionId: bound ? connection!.id : null,
              scope,
              channelIds: input.channelIds,
              actorUserId,
            });
          }

          await this.createAudit(transaction, {
            workspaceId,
            actorUserId,
            action: "provider_conversion_rule.created",
            targetId: providerRule.id,
            resultStatus: ruleMode,
            afterSummary: {
              eventName: input.eventName,
              triggerType: input.triggerType,
              connectionId: bound ? connection!.id : null,
              scope,
              origin,
              channelCount: input.channelIds.length,
              mode: ruleMode,
              ...(modeDefaulted && ruleMode === "production"
                ? { productionDirect: true }
                : {}),
              endpointCreated: Boolean(secret),
              ...(productFilterCodes.length > 0
                ? { productFilterCodes }
                : {}),
              ...(perRuleUrlDisabled ? { perRuleUrl: false } : {}),
            },
          });

          const created = await this.requireRule(
            transaction,
            workspaceId,
            providerRule.id,
          );
          const claim =
            requestKey === undefined
              ? null
              : await transaction.providerRuleCreateClaim.create({
                  data: {
                    workspaceId,
                    requestKey,
                    requestHash: requestHash!,
                    connectionId: bound ? connection!.id : null,
                    providerRuleId: providerRule.id,
                    endpointRequired: Boolean(secret),
                  },
                });
          return { outcome: "created" as const, created, claim };
        },
        requestKey === undefined
          ? undefined
          : { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      )
      .catch((error: unknown) => {
        if (requestKey === undefined || error instanceof HttpException)
          throw error;
        // No database details or request values in the public error. Commit
        // uncertainty is reconciled by the SAME key/body, never a fresh key.
        throw new ServiceUnavailableException({
          statusCode: 503,
          error: "Service Unavailable",
          code: "provider_rule_create_unknown",
          message:
            "Resultado da criação desconhecido; reconcilie a mesma tentativa",
        });
      });

    if (result.outcome === "replayed") {
      // The first attempt may have committed and died before promoting its
      // numbers: the (idempotent) cascade runs again for the same rule. It
      // re-reads the rule and does nothing unless it is an active global
      // rule in production; it never throws.
      if (result.receipt.ruleId) {
        await this.cascadeGlobalNumbers(
          workspaceId,
          result.receipt.ruleId,
          actorUserId,
        );
      }
      return result;
    }
    let created = result.created;
    // The rule is committed: promoting its numbers never rolls it back.
    if (
      created.mode === "production" &&
      created.conversionRule.active &&
      providerRuleScope(created) === "all_numbers"
    ) {
      await this.cascadeGlobalNumbers(workspaceId, created.id, actorUserId);
      created = await this.requireRule(this.prisma, workspaceId, created.id);
    }
    const response = {
      rule: await this.toScopedDto(workspaceId, created),
      webhookUrl:
        secret && created.endpoint && !perRuleUrlDisabled
          ? this.buildWebhookUrl(
              config.apiPublicUrl,
              created.endpoint.id,
              secret,
            )
          : null,
    };
    return result.claim
      ? {
          outcome: "created",
          receipt: this.createReceiptDto(result.claim),
          ...response,
        }
      : response;
  }

  private requireCreateRequestKey(
    requestKey: unknown,
  ): asserts requestKey is string {
    if (!providerRuleCreateRequestKeySchema.safeParse(requestKey).success) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        code: "provider_rule_create_key_invalid",
        message: "Chave de tentativa inválida",
      });
    }
  }

  private createReceiptConflict(
    code:
      | "provider_rule_create_key_conflict"
      | "provider_rule_create_resource_gone",
    message: string,
  ): ConflictException {
    return new ConflictException({
      statusCode: 409,
      error: "Conflict",
      code,
      message,
    });
  }

  private createReceiptDto(claim: {
    providerRuleId: string;
    connectionId: string | null;
    createdAt: Date;
  }): ProviderRuleCreateReceiptDto {
    return {
      ruleId: claim.providerRuleId,
      connectionId: claim.connectionId,
      createdAt: claim.createdAt.toISOString(),
    };
  }

  private async safeCreateReceipt(
    client: Pick<Prisma.TransactionClient, "providerConversionRuleConfig">,
    claim: {
      workspaceId: string;
      providerRuleId: string;
      connectionId: string | null;
      createdAt: Date;
      endpointRequired: boolean;
    },
  ): Promise<ProviderRuleCreateReceiptDto> {
    // Never use the full rule include here: even hashes of old secrets are
    // unnecessary for reconciliation. Removed/missing resources are
    // tombstones. The rule may have been unbound later (scope change), so the
    // claim is matched by rule id only.
    const rule = await client.providerConversionRuleConfig.findFirst({
      where: { id: claim.providerRuleId, workspaceId: claim.workspaceId },
      select: {
        id: true,
        removedAt: true,
        endpoint: { select: { removedAt: true } },
      },
    });
    if (
      !rule ||
      rule.removedAt ||
      (claim.endpointRequired && (!rule.endpoint || rule.endpoint.removedAt))
    ) {
      throw this.createReceiptConflict(
        "provider_rule_create_resource_gone",
        "Recurso da tentativa removido; a chave permanece reservada",
      );
    }
    return this.createReceiptDto(claim);
  }

  /**
   * Reconciles an unconfirmed create (timeout, 5xx) by its Idempotency-Key.
   * connectionId null: the UI created the rule without a connection. A claim
   * of a rule without connection binding is found whatever connection the
   * caller informs (the key itself is the identity).
   */
  async lookupCreateReceipt(
    workspaceId: string,
    connectionId: string | null,
    requestKey: string,
  ): Promise<ProviderRuleCreateReceiptLookupResultDto> {
    this.requireRulesEnabled();
    this.requireCreateRequestKey(requestKey);
    try {
      if (connectionId !== null) {
        const connection = await this.prisma.inboundWebhookConnection.findFirst(
          {
            where: { id: connectionId, workspaceId, removedAt: null },
            select: { id: true },
          },
        );
        if (!connection) throw new NotFoundException(connectionNotFoundMessage);
      }
      const claim = await this.prisma.providerRuleCreateClaim.findUnique({
        where: { workspaceId_requestKey: { workspaceId, requestKey } },
      });
      // Absent means no visible COMMITTED claim. It does not rule out a
      // concurrent transaction waiting to commit.
      if (
        !claim ||
        (claim.connectionId !== null && claim.connectionId !== connectionId)
      ) {
        return {
          outcome: "absent",
          code: "provider_rule_create_receipt_absent",
        };
      }
      return {
        outcome: "found",
        receipt: await this.safeCreateReceipt(this.prisma, claim),
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException({
        statusCode: 503,
        error: "Service Unavailable",
        code: "provider_rule_create_receipt_unknown",
        message: "Não foi possível confirmar a tentativa",
      });
    }
  }

  async adaptLegacyMessageRule(
    workspaceId: string,
    legacyRuleId: string,
    input: ProviderConversionRuleAdaptInputDto,
    actorUserId: string,
  ): Promise<ProviderConversionRuleDto> {
    this.requireRulesEnabled();

    const adapted = await this.prisma.$transaction(async (transaction) => {
      const legacyRule = await transaction.conversionRule.findFirst({
        where: {
          id: legacyRuleId,
          workspaceId,
        },
        include: {
          providerConfig: true,
        },
      });

      if (!legacyRule) {
        throw new NotFoundException("Regra de conversao nao encontrada");
      }
      if (legacyRule.providerConfig) {
        throw new ConflictException(
          "Esta regra ja esta vinculada a um provedor",
        );
      }
      if (
        legacyRule.triggerType !== "keyword" ||
        legacyRule.eventName !== "Purchase"
      ) {
        throw new ConflictException(
          "Somente regras antigas de compra por palavra-chave podem ser adaptadas",
        );
      }
      // Moeda é opcional: nula = herdar a "Moeda das conversões" do workspace.
      if (!legacyRule.defaultValueCents || legacyRule.defaultValueCents <= 0) {
        throw new ConflictException(
          "Configure produto e valor antes de adaptar esta regra",
        );
      }

      const connection = await transaction.inboundWebhookConnection.findFirst({
        where: {
          id: input.connectionId,
          workspaceId,
          removedAt: null,
        },
        include: { parserRelease: true },
      });

      if (!connection) {
        throw new NotFoundException(connectionNotFoundMessage);
      }

      await this.assertChannelsBelongToConnection(
        transaction,
        workspaceId,
        connection.id,
        input.channelIds,
      );

      if (!connection.parserRelease) {
        throw new ConflictException(
          "Parser da conexao ainda nao esta disponivel",
        );
      }
      // Fase 6.1c (produção direta): a regra adaptada de uma conexão
      // validada já nasce enviando.
      const adaptedMode = this.bornRuleMode(
        this.requireRulesEnabled(),
        effectiveInboundParserStatus(connection.parserRelease),
      );
      this.assertModeAllowed(
        adaptedMode,
        effectiveInboundParserStatus(connection.parserRelease),
      );

      await transaction.conversionRule.update({
        where: { id: legacyRule.id },
        data: {
          triggerType: "message_phrase",
          triggerValue: input.triggerPhrases[0],
          matchMode: "contains",
          active: true,
        },
      });

      const providerRule =
        await transaction.providerConversionRuleConfig.create({
          data: {
            workspaceId,
            conversionRuleId: legacyRule.id,
            connectionId: connection.id,
            parserReleaseId: connection.parserRelease.id,
            mode: adaptedMode,
            messageTriggerPhrases: input.triggerPhrases,
            messageAuthorScope: input.messageAuthorScope,
            productionActivatedAt:
              adaptedMode === "production" ? new Date() : null,
            createdByUserId: actorUserId,
          },
        });

      await transaction.providerConversionRuleChannel.createMany({
        data: input.channelIds.map((channelId) => ({
          workspaceId,
          providerRuleId: providerRule.id,
          channelId,
        })),
      });

      await this.createAudit(transaction, {
        workspaceId,
        actorUserId,
        action: "provider_conversion_rule.adapted",
        targetId: providerRule.id,
        resultStatus: adaptedMode,
        afterSummary: {
          conversionRuleId: legacyRule.id,
          previousTriggerType: legacyRule.triggerType,
          previousMatchMode: legacyRule.matchMode,
          eventName: legacyRule.eventName,
          connectionId: connection.id,
          channelCount: input.channelIds.length,
          mode: adaptedMode,
        },
      });

      return this.requireRule(transaction, workspaceId, providerRule.id);
    });

    return this.toDto(adapted);
  }

  async updateRule(
    workspaceId: string,
    providerRuleId: string,
    input: ProviderConversionRuleUpdateInputDto,
    actorUserId: string,
  ): Promise<ProviderConversionRuleDto> {
    this.requireRulesEnabled();
    if (input.catalog) {
      this.assertUniqueCatalogVariants({
        triggerType: "structured_catalog",
        catalog: input.catalog,
      });
    }

    // Fase 6.1a (#159): "Número removido" offers Pausar. A rule whose
    // connection was removed is otherwise invisible to requireRule, so a
    // pause-only patch (active: false and nothing else) may reach it.
    const pauseOnly =
      input.active === false &&
      Object.entries(input).every(
        ([key, value]) => key === "active" || value === undefined,
      );
    const lookup = { includeRemovedConnection: pauseOnly };

    let cascadeGlobal = false as boolean;
    const updated = await this.prisma.$transaction(async (transaction) => {
      cascadeGlobal = false;
      const current = await this.requireRule(
        transaction,
        workspaceId,
        providerRuleId,
        lookup,
      );

      this.assertUpdateMatchesRule(current, input);

      const origin = providerRuleOrigin(current);
      if (!origin) {
        throw new ConflictException("Origem da regra não suportada");
      }
      const currentScope = providerRuleScope(current);
      const nextScope = input.scope ?? currentScope;
      const scopeChanged = nextScope !== currentScope;
      if (
        nextScope === "specific_numbers" &&
        scopeChanged &&
        !input.channelIds
      ) {
        throw new BadRequestException("Selecione ao menos um numero");
      }
      if (nextScope === "all_numbers" && input.channelIds) {
        // Never silently drop the chosen numbers of a global rule.
        throw new BadRequestException(
          'Regra para todos os números não recebe canais; envie scope "specific_numbers" para escolher números',
        );
      }
      // undefined = keep the chosen channels; [] = "all numbers" (no rows).
      const nextChannelIds: string[] | undefined =
        nextScope === "all_numbers"
          ? scopeChanged
            ? []
            : undefined
          : input.channelIds;
      // A bound message/catalog/label rule stays bound only while every
      // chosen number is on its connection; going global or spanning
      // connections unbinds it. The Umbler automation never unbinds.
      const unbind =
        current.connectionId !== null &&
        !providerRuleOriginRequiresConnection(origin) &&
        (nextScope === "all_numbers" ||
          (nextChannelIds !== undefined &&
            !(await this.channelsOnConnection(
              transaction,
              workspaceId,
              current.connectionId,
              nextChannelIds,
            ))));
      const nextConnectionId = unbind ? null : current.connectionId;
      // "Ampliar para todas as conexoes" (Umbler/Unnichat): explicit; going
      // back to specific numbers (or asking false) returns to the rule's
      // connection only.
      const currentCross = current.crossConnectionScope === true;
      const nextCross =
        nextScope === "all_numbers" &&
        (input.crossConnectionScope ?? currentCross);
      if (input.crossConnectionScope === true) {
        if (!supportsCrossConnectionScope(origin) || nextScope !== "all_numbers") {
          throw new BadRequestException(
            "Todas as conexões só existe para automações Unnichat/Umbler/ROI Chat/GoHighLevel em todos os números",
          );
        }
      }
      const crossChanged = nextCross !== currentCross;

      if (nextChannelIds && nextChannelIds.length > 0) {
        if (nextConnectionId !== null) {
          await this.assertChannelsForProvider(
            transaction,
            workspaceId,
            nextConnectionId,
            this.salesPlatformOfRule(current) ??
              (current.connection?.provider ?? ""),
            nextChannelIds,
          );
        } else {
          await this.assertChannelsForOrigin(
            transaction,
            workspaceId,
            {
              origin,
              messageAuthorScope:
                input.messageAuthorScope ?? current.messageAuthorScope,
            },
            nextChannelIds,
          );
        }
      }

      // Fase 6.1c (produção direta): "Retomar" uma regra pausada de uma
      // integração validada volta enviando (não existe mais a etapa de
      // observação). Sem leitor validado ou com o envio desligado no
      // servidor, ela volta como antes.
      const resumeDefaultMode =
        input.active === true &&
        input.mode === undefined &&
        !current.conversionRule.active
          ? this.bornRuleMode(
              this.requireRulesEnabled(),
              unbind || !current.parserRelease
                ? null
                : effectiveInboundParserStatus(current.parserRelease),
            )
          : undefined;
      const nextMode =
        input.active === false
          ? "observation"
          : (input.mode ?? resumeDefaultMode);
      if (nextMode === "production") {
        this.assertModeAllowed(
          "production",
          unbind || !current.parserRelease
            ? null
            : effectiveInboundParserStatus(current.parserRelease),
        );
      }

      const conversionRuleData: Prisma.ConversionRuleUpdateInput = {};
      if (input.name !== undefined) conversionRuleData.name = input.name;
      if (input.active !== undefined) conversionRuleData.active = input.active;
      if (input.defaultValueCents !== undefined) {
        conversionRuleData.defaultValueCents = input.defaultValueCents;
      }
      if (input.defaultCurrency !== undefined) {
        conversionRuleData.defaultCurrency = input.defaultCurrency;
      }
      if (input.defaultContentName !== undefined) {
        conversionRuleData.defaultContentName = input.defaultContentName;
      }
      if (input.triggerPhrases !== undefined) {
        conversionRuleData.triggerValue = input.triggerPhrases[0];
      }
      if (input.triggerLabels !== undefined) {
        conversionRuleData.triggerValue = input.triggerLabels[0]?.name;
        conversionRuleData.defaultItems = this.uazapiLabelsConfig(
          input.triggerLabels,
          { nameOnly: nextConnectionId === null },
        );
      } else if (unbind && origin === "whatsapp_label") {
        // Instance-local label ids stop meaning anything across numbers.
        conversionRuleData.defaultItems = this.uazapiLabelsConfig(
          this.storedLabelNames(current.conversionRule.defaultItems),
          { nameOnly: true },
        );
      }
      if (input.valueMode !== undefined || input.exampleMessage !== undefined) {
        const messagePhrase = readMessagePhraseConfig(
          current.conversionRule.defaultItems,
        );
        conversionRuleData.defaultItems = this.messagePhraseConfig({
          valueMode: input.valueMode ?? messagePhrase.valueMode,
          exampleMessage:
            input.exampleMessage !== undefined
              ? input.exampleMessage
              : messagePhrase.exampleMessage,
        });
      }
      if (input.webhookValueSource !== undefined && isWebhookRule(current)) {
        conversionRuleData.defaultItems = webhookRuleConfig(
          input.webhookValueSource,
        ) as Prisma.InputJsonValue;
      }

      if (Object.keys(conversionRuleData).length > 0) {
        await transaction.conversionRule.update({
          where: { id: current.conversionRuleId },
          data: conversionRuleData,
        });
      }

      if (
        input.mode !== undefined ||
        resumeDefaultMode !== undefined ||
        input.active === false ||
        input.triggerPhrases !== undefined ||
        input.triggerLabels !== undefined ||
        input.messageAuthorScope !== undefined ||
        input.productFilterCodes !== undefined ||
        input.ghlStage !== undefined
      ) {
        const mode = nextMode ?? current.mode;
        if (
          input.ghlStage &&
          current.parserRelease?.version !==
            GOHIGHLEVEL_AUTOMATION_V2_PARSER_VERSION
        ) {
          throw new BadRequestException(
            "O filtro de pipeline e etapa só existe nas regras do GoHighLevel",
          );
        }
        // A regra pela etapa (valor da oportunidade, qualquer evento) sem
        // etapa enviaria toda mudança de etapa: troque a etapa, não a apague.
        if (
          input.ghlStage === null &&
          current.parserRelease?.version ===
            GOHIGHLEVEL_AUTOMATION_V2_PARSER_VERSION
        ) {
          throw new BadRequestException(
            "A regra pela etapa do pipeline precisa de um pipeline e uma etapa. Para valer em todas as etapas, crie uma regra sem etapa.",
          );
        }
        await transaction.providerConversionRuleConfig.update({
          where: { id: current.id },
          data: {
            mode,
            ...(input.productFilterCodes !== undefined
              ? { productFilterCodes: input.productFilterCodes }
              : {}),
            ...(input.ghlStage !== undefined
              ? ghlStageColumns(input.ghlStage)
              : {}),
            ...(input.triggerPhrases !== undefined
              ? { messageTriggerPhrases: input.triggerPhrases }
              : {}),
            ...(input.triggerLabels !== undefined
              ? {
                  messageTriggerPhrases: input.triggerLabels.map(
                    (label) => label.name,
                  ),
                }
              : {}),
            ...(input.messageAuthorScope !== undefined
              ? { messageAuthorScope: input.messageAuthorScope }
              : {}),
            productionActivatedAt:
              mode === "production"
                ? (current.productionActivatedAt ?? new Date())
                : null,
          },
        });
      }

      // Fase 5.3, "Desativar URL antiga" (confirmed by the HTTP contract):
      // closes or reopens only the rule's own public URL. The rule keeps
      // receiving through the workspace URL; the endpoint row stays as the
      // internal anchor. Reversible; an unchanged state is a no-op.
      let publicUrlChange: "disabled" | "enabled" | null = null;
      if (input.publicUrlDisabled !== undefined) {
        if (!current.endpoint || current.endpoint.removedAt) {
          throw new NotFoundException(endpointNotFoundMessage);
        }
        // Fase 6.5/6.7: the Braip and the Yampi receive only through the
        // workspace single URL; the per-rule address (internal anchor) is
        // never reopened.
        const currentPlatform = this.salesPlatformOfRule(current);
        if (
          input.publicUrlDisabled === false &&
          isSingleUrlOnlyPlatform(currentPlatform)
        ) {
          throw new ConflictException(singleUrlOnlyMessage(currentPlatform));
        }
        // Fase 6.8: the ROI Chat purchase arrives on each number's own URL;
        // the rule's address (internal anchor) is never reopened either.
        if (
          input.publicUrlDisabled === false &&
          this.isRoichatPurchaseRule(current)
        ) {
          throw new ConflictException(roichatNumberUrlOnlyMessage);
        }
        // Webhook / n8n only receives through its rule URL: never closed.
        if (input.publicUrlDisabled === true && isWebhookRule(current)) {
          throw new ConflictException(
            "A regra de webhook só recebe pela URL dela; para parar, pause a regra",
          );
        }
        const isDisabled = current.endpoint.publicUrlDisabledAt != null;
        if (input.publicUrlDisabled && !isDisabled) {
          // Never close the only way in: the workspace URL of this platform
          // (and event, for Unnichat/Umbler) must exist first.
          const provider = current.parserRelease?.provider;
          const workspaceUrl =
            provider &&
            ["payt", "braip", "yampi", "unnichat", "umbler", "gohighlevel"].includes(provider)
              ? await transaction.integrationEndpoint.findFirst({
                  where: {
                    workspaceId,
                    provider,
                    removedAt: null,
                    eventName:
                      isSalesPlatformProvider(provider)
                        ? null
                        : current.conversionRule.eventName,
                  },
                  select: { id: true },
                })
              : null;
          if (!workspaceUrl) {
            throw new ConflictException(
              "Gere antes a URL única desta plataforma (ou a URL deste evento) e cole na plataforma; sem ela, desativar a URL antiga faria a regra parar de receber",
            );
          }
        }
        if (input.publicUrlDisabled !== isDisabled) {
          await transaction.providerConversionRuleEndpoint.update({
            where: { id: current.endpoint.id },
            data: {
              publicUrlDisabledAt: input.publicUrlDisabled ? new Date() : null,
            },
          });
          publicUrlChange = input.publicUrlDisabled ? "disabled" : "enabled";
        }
      }

      // Reactivating a rule that "Unificar" paused makes it a specific rule
      // again (it then overrides the global rule on its numbers).
      const reactivatesUnified =
        input.active === true && current.unifiedIntoProviderRuleId !== null;
      if (scopeChanged || unbind || reactivatesUnified || crossChanged) {
        await transaction.providerConversionRuleConfig.update({
          where: { id: current.id },
          data: {
            scope: nextScope,
            ...(crossChanged ? { crossConnectionScope: nextCross } : {}),
            ...(unbind ? { connectionId: null, parserReleaseId: null } : {}),
            ...(reactivatesUnified ? { unifiedIntoProviderRuleId: null } : {}),
          },
        });
      }

      if (nextChannelIds !== undefined) {
        await transaction.providerConversionRuleChannel.deleteMany({
          where: { workspaceId, providerRuleId },
        });
        if (nextChannelIds.length > 0) {
          await transaction.providerConversionRuleChannel.createMany({
            data: nextChannelIds.map((channelId) => ({
              workspaceId,
              providerRuleId,
              channelId,
            })),
          });
        }
      }

      if (input.catalog) {
        const currentCatalog = current.catalog;
        const aliasUpdates = currentCatalog
          ? this.catalogAliasUpdates(currentCatalog, input.catalog)
          : null;

        if (aliasUpdates && currentCatalog) {
          for (const update of aliasUpdates) {
            const result =
              await transaction.conversionCatalogVariant.updateMany({
                where: {
                  id: update.id,
                  workspaceId,
                  catalogId: currentCatalog.id,
                },
                data: {
                  aliases: update.aliases as Prisma.InputJsonValue,
                },
              });
            if (result.count !== 1) {
              throw new ConflictException(
                "Uma variante do catálogo mudou durante a atualização",
              );
            }
          }
        } else {
          const executions =
            await transaction.providerConversionRuleExecution.count({
              where: { workspaceId, providerRuleId },
            });
          if (executions > 0) {
            throw new ConflictException(
              "O catálogo com histórico aceita apenas alterações de aliases",
            );
          }
          await this.replaceCatalog(
            transaction,
            workspaceId,
            providerRuleId,
            input.catalog,
          );
        }
      }

      // A rename must not touch the inbound connection, but every edit that
      // turns "Envio ativo" on, re-enables the rule, or re-scopes its channels
      // has to promote the connection and those channels with it.
      const effectiveMode = nextMode ?? current.mode;
      const staysActive = input.active ?? current.conversionRule.active;
      if (
        effectiveMode === "production" &&
        staysActive &&
        (input.mode !== undefined ||
          (input.active === true && resumeDefaultMode === undefined) ||
          input.channelIds !== undefined ||
          scopeChanged ||
          // "Ampliar para todas as conexões" on a rule already sending.
          crossChanged)
      ) {
        await this.activateScopedProduction(transaction, {
          workspaceId,
          providerRuleId,
          boundConnectionId: nextConnectionId,
          scope: nextScope,
          channelIds:
            nextChannelIds ??
            current.channels.map((channel) => channel.channelId),
          actorUserId,
        });
        // A global rule promotes its covered numbers after this commit, each
        // in its own transaction (see cascadeGlobalNumbers).
        cascadeGlobal = nextScope === "all_numbers";
      } else if (resumeDefaultMode === "production" && staysActive) {
        // Fase 6.1c: "Retomar" sem pedir modo não retoma números nem
        // conexões que o operador pausou; os números que nunca enviaram de
        // uma regra para todos os números seguem a cascata de sempre.
        cascadeGlobal = nextScope === "all_numbers";
      }

      const result = await this.requireRule(
        transaction,
        workspaceId,
        providerRuleId,
        lookup,
      );
      await this.createAudit(transaction, {
        workspaceId,
        actorUserId,
        action:
          input.active === false
            ? "provider_conversion_rule.paused"
            : input.mode === "production"
              ? "provider_conversion_rule.activated"
              : "provider_conversion_rule.updated",
        targetId: result.id,
        resultStatus: result.conversionRule.active ? result.mode : "paused",
        afterSummary: this.auditSummary(result),
      });
      if (publicUrlChange && result.endpoint) {
        await this.createAudit(transaction, {
          workspaceId,
          actorUserId,
          action: `provider_conversion_rule.public_url_${publicUrlChange}`,
          targetId: result.id,
          resultStatus: publicUrlChange,
          afterSummary: { endpointId: result.endpoint.id },
        });
      }

      return result;
    });

    if (cascadeGlobal) {
      await this.cascadeGlobalNumbers(workspaceId, providerRuleId, actorUserId);
      return this.toScopedDto(
        workspaceId,
        await this.requireRule(this.prisma, workspaceId, providerRuleId),
      );
    }
    return this.toScopedDto(workspaceId, updated);
  }

  async rotateEndpoint(
    workspaceId: string,
    providerRuleId: string,
    actorUserId: string,
  ): Promise<ProviderConversionEndpointSecretResultDto> {
    const config = this.requireRulesEnabled();
    const secret = this.generateSecret();

    const endpoint = await this.prisma.$transaction(async (transaction) => {
      const rule = await this.requireRule(
        transaction,
        workspaceId,
        providerRuleId,
      );

      if (
        rule.conversionRule.triggerType !== "provider_automation" ||
        !rule.endpoint
      ) {
        throw new NotFoundException(endpointNotFoundMessage);
      }
      // Fase 6.5/6.7: no per-rule URL for the Braip or the Yampi (the single
      // URL is rotated in Integrações).
      const rulePlatform = this.salesPlatformOfRule(rule);
      if (isSingleUrlOnlyPlatform(rulePlatform)) {
        throw new ConflictException(singleUrlOnlyMessage(rulePlatform));
      }

      const rotatedAt = new Date();
      const updated = await transaction.providerConversionRuleEndpoint.update({
        where: { id: rule.endpoint.id },
        data: {
          secretHash: this.hashSecret(secret),
          secretVersion: { increment: 1 },
          rotatedAt,
          removedAt: null,
        },
      });

      await this.createAudit(transaction, {
        workspaceId,
        actorUserId,
        action: "provider_conversion_rule.endpoint_rotated",
        targetId: rule.id,
        resultStatus: rule.mode,
        afterSummary: {
          ...this.auditSummary(rule),
          endpointSecretVersion: updated.secretVersion,
        },
      });

      return updated;
    });

    return {
      endpoint: this.endpointToDto(endpoint),
      webhookUrl: this.buildWebhookUrl(
        config.apiPublicUrl,
        endpoint.id,
        secret,
      ),
    };
  }

  async removeRule(
    workspaceId: string,
    providerRuleId: string,
    actorUserId: string,
  ): Promise<void> {
    this.requireRulesEnabled();

    await this.prisma.$transaction(async (transaction) => {
      // Porte do #161: rules whose number/connection was removed are still
      // listed ("Número removido"), so they must still be deletable (they
      // used to answer 404 here).
      const current = await this.requireRule(
        transaction,
        workspaceId,
        providerRuleId,
        { includeRemovedConnection: true },
      );
      const removedAt = new Date();

      await transaction.conversionRule.update({
        where: { id: current.conversionRuleId },
        data: { active: false },
      });
      await transaction.providerConversionRuleConfig.update({
        where: { id: current.id },
        data: {
          mode: "observation",
          productionActivatedAt: null,
          removedAt,
        },
      });
      await transaction.providerConversionRuleEndpoint.updateMany({
        where: { workspaceId, providerRuleId },
        data: { removedAt },
      });

      await this.createAudit(transaction, {
        workspaceId,
        actorUserId,
        action: "provider_conversion_rule.removed",
        targetId: current.id,
        resultStatus: "removed",
        afterSummary: {
          ...this.auditSummary(current),
          removed: true,
        },
      });
    });
  }

  /**
   * Porte do #161 (0f6e010d): bulk delete from the Conversions list. Each
   * rule is removed (and audited) on its own, so a failure never blocks the
   * others; the result reports every rule. A rule that other unified rules
   * point to (the "all numbers" target) is only removed when explicitly
   * confirmed, and only after the rules that point to it in the same batch.
   */
  async removeRules(
    workspaceId: string,
    input: { ruleIds: string[]; confirmTargetRuleIds?: string[] },
    actorUserId: string,
  ): Promise<ProviderConversionRuleBulkRemoveResultDto> {
    this.requireRulesEnabled();
    const confirmed = new Set(input.confirmTargetRuleIds ?? []);
    const pointing = await this.prisma.providerConversionRuleConfig.findMany({
      where: {
        workspaceId,
        removedAt: null,
        unifiedIntoProviderRuleId: { in: input.ruleIds },
      },
      select: { unifiedIntoProviderRuleId: true },
    });
    const targetIds = new Set(
      pointing.map((rule) => rule.unifiedIntoProviderRuleId!),
    );
    const ordered = [
      ...input.ruleIds.filter((id) => !targetIds.has(id)),
      ...input.ruleIds.filter((id) => targetIds.has(id)),
    ];
    const byId = new Map<
      string,
      ProviderConversionRuleBulkRemoveResultDto["results"][number]
    >();

    for (const ruleId of ordered) {
      try {
        if (targetIds.has(ruleId)) {
          const remaining =
            await this.prisma.providerConversionRuleConfig.count({
              where: {
                workspaceId,
                removedAt: null,
                unifiedIntoProviderRuleId: ruleId,
              },
            });
          if (remaining > 0 && !confirmed.has(ruleId)) {
            byId.set(ruleId, {
              ruleId,
              status: "needs_target_confirmation",
              message:
                "Esta regra recebe os eventos das URLs antigas de outras regras unificadas. Confirme a exclusão dela separadamente.",
            });
            continue;
          }
        }
        await this.removeRule(workspaceId, ruleId, actorUserId);
        byId.set(ruleId, { ruleId, status: "removed", message: null });
      } catch (error) {
        byId.set(
          ruleId,
          error instanceof NotFoundException
            ? {
                ruleId,
                status: "not_found",
                message:
                  "A regra não foi encontrada (talvez já tenha sido excluída).",
              }
            : {
                ruleId,
                status: "failed",
                message: "Não foi possível excluir esta regra.",
              },
        );
      }
    }

    const results = input.ruleIds.map((id) => byId.get(id)!);
    return {
      results,
      removedCount: results.filter((item) => item.status === "removed").length,
    };
  }

  /** Scope options and capability matrix read by the Conversions screen. */
  getCapabilities(): ProviderConversionRuleCapabilitiesDto {
    this.requireRulesEnabled();
    return {
      ...providerRuleCapabilities(),
      leadSubmittedRuleOverrideEnabled: leadSubmittedRuleOverrideEnabled(
        this.env,
      ),
      // INBOUND_CONVERSION_PRODUCTION_ENABLED=false: as regras aparecem
      // enviando, mas nada sai. A tela avisa em linguagem simples.
      conversionSendingOff: conversionSendingSwitchedOff(this.env),
    };
  }

  /**
   * "Unificar": groups of active specific rules that are identical in origin,
   * event, trigger (phrases/labels/catalog), value and mode. Sales platforms
   * (Payt) are never candidates. Umbler/Unnichat automations are
   * (21/10/2026): their per-connection rules of the same event fold into ONE
   * rule for all numbers of the provider, and the OLD per-rule URLs keep
   * working (forwarded to the unified rule), so nothing has to be
   * reconfigured in the platform right away. For them a group may also hold
   * extra "all numbers" rules (one per connection, from before the scope
   * spanned connections) and rules whose number was removed; one existing
   * rule for all numbers with a live connection is the target.
   */
  async listUnifyCandidates(
    workspaceId: string,
  ): Promise<ProviderConversionRuleUnifyCandidatesDto> {
    this.requireRulesEnabled();
    const rules = await this.prisma.providerConversionRuleConfig.findMany({
      where: { workspaceId, removedAt: null },
      include: providerRuleInclude,
      orderBy: { createdAt: "asc" },
    });
    const groups = new Map<string, PersistedProviderRule[]>();
    const globalsByKey = new Map<string, PersistedProviderRule>();
    for (const rule of rules) {
      const signature = this.unifySignature(rule);
      if (!signature || !rule.conversionRule.active) continue;
      const automation = isUnifiableAutomationOrigin(signature.origin);
      if (providerRuleScope(rule) === "all_numbers") {
        // Automations: only a rule already "todas as conexoes" with a live
        // connection is a target; per-connection "all numbers" rules (the
        // historical shape) are members.
        if (
          !globalsByKey.has(signature.key) &&
          (!automation || unifyAutomationTargetEligible(rule))
        ) {
          globalsByKey.set(signature.key, rule);
          continue;
        }
        if (!automation) continue;
      }
      if (rule.unifiedIntoProviderRuleId) continue;
      groups.set(signature.key, [...(groups.get(signature.key) ?? []), rule]);
    }
    const candidates = [...groups.entries()].filter(
      ([key, members]) =>
        members.length >= 2 ||
        (members.length === 1 &&
          isUnifiableAutomationOrigin(providerRuleOrigin(members[0]!)) &&
          globalsByKey.has(key)),
    );
    if (candidates.length === 0) return { groups: [] };

    const channels = await listWorkspaceScopeChannels(this.prisma, workspaceId);
    return {
      groups: candidates.map(([key, members]) => {
        const first = members[0]!;
        const coverage = this.unifyCoverage(members, rules, channels);
        const existingGlobal = globalsByKey.get(key) ?? null;
        const automation = isUnifiableAutomationOrigin(providerRuleOrigin(first));
        const target = automation
          ? (existingGlobal ?? automationPromotionTarget(members))
          : existingGlobal;
        return {
          ...(automation
            ? {
                members: [...members, ...(existingGlobal ? [existingGlobal] : [])].map(
                  (rule) => unifyMemberDto(rule),
                ),
                targetRuleId: target?.id ?? null,
                differences: unifyDifferences([
                  ...members,
                  ...(existingGlobal ? [existingGlobal] : []),
                ]),
              }
            : {}),
          key,
          origin: providerRuleOrigin(first)!,
          eventName: conversionEventNameSchema.parse(
            first.conversionRule.eventName,
          ),
          mode: first.mode,
          name: first.conversionRule.name,
          triggerPhrases: [...first.messageTriggerPhrases],
          ruleIds: members.map((rule) => rule.id),
          channelIds: coverage.channelIds,
          newlyCoveredChannelIds: coverage.newlyCoveredChannelIds,
          overriddenChannelIds: coverage.overriddenChannelIds,
          duplicatePhoneChannelIds: coverage.duplicatePhoneChannelIds,
          observationCanonicalChannels: coverage.observationCanonicalChannels,
          existingGlobalRuleId: globalsByKey.get(key)?.id ?? null,
        };
      }),
    };
  }

  /**
   * Replaces identical specific rules by ONE "all numbers" rule. One
   * transaction under a workspace advisory lock: the global rule is created
   * (or an identical active one is reused) and the originals are paused and
   * linked to it, so a message is evaluated either by the originals or by the
   * global rule, never by both. History (executions, decisions, audits) stays
   * on the original rules. Idempotent: repeating the same request after it
   * committed returns the same global rule ("replayed"). Reactivating an
   * original later clears its link (see updateRule).
   */
  async unifyRules(
    workspaceId: string,
    input: ProviderConversionRuleUnifyInputDto,
    actorUserId: string,
  ): Promise<ProviderConversionRuleUnifyResultDto> {
    this.requireRulesEnabled();
    const ruleIds = [...new Set(input.ruleIds)].sort();
    if (ruleIds.length < 1) {
      throw new BadRequestException("Selecione ao menos duas regras");
    }

    const result = await this.prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT pg_advisory_xact_lock(${this.unifyLockId(workspaceId)}::bigint)::text`;
      const rules = await transaction.providerConversionRuleConfig.findMany({
        where: { workspaceId, id: { in: ruleIds }, removedAt: null },
        include: providerRuleInclude,
      });
      if (rules.length !== ruleIds.length) {
        throw new NotFoundException(ruleNotFoundMessage);
      }

      const linked = rules.filter((rule) => rule.unifiedIntoProviderRuleId);
      if (linked.length > 0) {
        const targets = new Set(
          linked.map((rule) => rule.unifiedIntoProviderRuleId!),
        );
        const unlinked = rules.filter(
          (rule) => !rule.unifiedIntoProviderRuleId,
        );
        // Replay: every rule points to the same target (an automation
        // "Unificar" may have promoted one of the requested rules itself).
        if (
          targets.size === 1 &&
          unlinked.every((rule) => targets.has(rule.id))
        ) {
          const target = await this.requireRule(
            transaction,
            workspaceId,
            [...targets][0]!,
          );
          return {
            outcome: "replayed" as const,
            target,
            deactivatedRuleIds: linked.map((rule) => rule.id).sort(),
            newlyCoveredChannelIds: [] as string[],
          };
        }
        throw new ConflictException(
          unlinked.length === 0
            ? "Estas regras foram unificadas em regras diferentes"
            : "Algumas destas regras ja foram unificadas; atualize a lista",
        );
      }

      const signatures = rules.map((rule) => this.unifySignature(rule));
      const key = signatures[0]?.key;
      const automation = isUnifiableAutomationOrigin(
        signatures[0]?.origin ?? null,
      );
      // Requested rules that are already the target ("todas as conexoes")
      // never pause themselves.
      if (
        !key ||
        signatures.some((signature) => signature?.key !== key) ||
        rules.some(
          (rule) =>
            !rule.conversionRule.active ||
            // Automations may fold extra per-connection "all numbers" rules.
            (!automation && providerRuleScope(rule) !== "specific_numbers"),
        )
      ) {
        throw new ConflictException(
          "Somente regras ativas, especificas e identicas podem ser unificadas",
        );
      }

      const first = [...rules].sort(
        (left, right) => left.createdAt.getTime() - right.createdAt.getTime(),
      )[0]!;
      const origin = providerRuleOrigin(first)!;

      const peers = await transaction.providerConversionRuleConfig.findMany({
        where: {
          workspaceId,
          removedAt: null,
          conversionRule: {
            active: true,
            triggerType: first.conversionRule.triggerType,
            eventName: first.conversionRule.eventName,
          },
        },
        include: providerRuleInclude,
      });
      const requested = new Set(ruleIds);
      const existing = peers
        .filter((peer) => !requested.has(peer.id))
        .sort(
          (left, right) => left.createdAt.getTime() - right.createdAt.getTime(),
        )
        .find(
          (peer) =>
            providerRuleScope(peer) === "all_numbers" &&
            this.unifySignature(peer)?.key === key &&
            (!automation || unifyAutomationTargetEligible(peer)),
        );
      if (ruleIds.length < 2 && !(automation && existing)) {
        throw new BadRequestException("Selecione ao menos duas regras");
      }
      // Automations of one event may differ in value or mode: the target's
      // prevail, so the operator must have seen and confirmed it.
      if (automation) {
        const differences = unifyDifferences([
          ...rules,
          ...(existing ? [existing] : []),
        ]);
        if (differences.length > 0 && input.acknowledgeDifferences !== true) {
          throw new ConflictException({
            statusCode: 409,
            error: "Conflict",
            code: "provider_rule_unify_differences",
            differences,
            message:
              "As regras têm valores ou modos diferentes; confirme quais valores vão valer",
          });
        }
      }
      const targetMode = existing
        ? existing.mode
        : automation
          ? (automationPromotionTarget(rules)?.mode ?? first.mode)
          : first.mode;
      if (targetMode === "production") {
        this.assertModeAllowed("production", null);
      }
      // Unificar cria uma regra global: com mais canais do que o limite de
      // avaliação a cobertura não é confiável, então recusa em vez de criar.
      const scan = await scanWorkspaceScopeChannels(transaction, workspaceId);
      if (scan.limitExceeded) {
        throw new ConflictException(
          "Este workspace tem canais demais para unificar regras com segurança; mantenha as regras por número",
        );
      }
      const coverage = this.unifyCoverage(rules, peers, scan.channels);

      // Automations keep their connection binding (anchor + signed URL), so
      // without an existing rule for all numbers one of the requested rules
      // becomes it (its URL, history and connection stay); never a new
      // unbound rule without URL.
      const promoted =
        !existing && automation
          ? await this.promoteUnifiedAutomation(transaction, {
              workspaceId,
              rules,
              name: input.name ?? null,
              actorUserId,
            })
          : null;
      const targetId =
        existing?.id ??
        promoted?.id ??
        (await this.createUnifiedRule(transaction, {
          workspaceId,
          template: first,
          origin,
          name: input.name ?? first.conversionRule.name,
          actorUserId,
        }));
      const pausedRules = rules.filter((rule) => rule.id !== targetId);
      const pausedRuleIds = pausedRules.map((rule) => rule.id).sort();

      await transaction.conversionRule.updateMany({
        where: {
          workspaceId,
          id: { in: pausedRules.map((rule) => rule.conversionRuleId) },
        },
        data: { active: false },
      });
      await transaction.providerConversionRuleConfig.updateMany({
        where: { workspaceId, id: { in: pausedRuleIds } },
        data: {
          mode: "observation",
          productionActivatedAt: null,
          unifiedIntoProviderRuleId: targetId,
        },
      });

      await this.createAudit(transaction, {
        workspaceId,
        actorUserId,
        action: "provider_conversion_rule.unified",
        targetId,
        resultStatus: existing
          ? "reused_existing"
          : promoted
            ? "promoted_member"
            : "created",
        afterSummary: {
          origin,
          eventName: first.conversionRule.eventName,
          mode: targetMode,
          ...(automation
            ? {
                acknowledgedDifferences: unifyDifferences([
                  ...rules,
                  ...(existing ? [existing] : []),
                ]),
              }
            : {}),
          sourceRuleIds: pausedRuleIds,
          ...(promoted
            ? { previousChannelIds: promoted.previousChannelIds }
            : {}),
          sourceChannelIds: coverage.channelIds,
          newlyCoveredChannelIds: coverage.newlyCoveredChannelIds,
          overriddenChannelIds: coverage.overriddenChannelIds,
          duplicatePhoneChannelIds: coverage.duplicatePhoneChannelIds,
        },
      });
      for (const rule of pausedRules) {
        await this.createAudit(transaction, {
          workspaceId,
          actorUserId,
          action: "provider_conversion_rule.unified_source",
          targetId: rule.id,
          resultStatus: "paused",
          afterSummary: {
            ...this.auditSummary(rule),
            active: false,
            unifiedIntoProviderRuleId: targetId,
            previousMode: rule.mode,
          },
        });
      }

      return {
        outcome: existing ? ("reused_existing" as const) : ("created" as const),
        target: await this.requireRule(transaction, workspaceId, targetId),
        deactivatedRuleIds: pausedRuleIds,
        newlyCoveredChannelIds: coverage.newlyCoveredChannelIds,
      };
    });

    // A production global rule produced (or reused) by "Unificar" promotes
    // the numbers it now covers, exactly as "Envio ativo" does.
    let target = result.target;
    if (
      result.outcome !== "replayed" &&
      target.mode === "production" &&
      target.conversionRule.active
    ) {
      await this.cascadeGlobalNumbers(workspaceId, target.id, actorUserId);
      target = await this.requireRule(this.prisma, workspaceId, target.id);
    }

    return {
      outcome: result.outcome,
      rule: await this.toScopedDto(workspaceId, target),
      deactivatedRuleIds: result.deactivatedRuleIds,
      newlyCoveredChannelIds: result.newlyCoveredChannelIds,
    };
  }

  /**
   * Automation "Unificar" without a rule for all numbers yet: the oldest
   * requested rule whose connection is still live (an "all numbers" one
   * first) becomes the rule for all numbers of the provider. Its chosen
   * numbers are recorded in the audit before the scope rows go, exactly like
   * switching a rule to "Todos os numeros" in Gerenciar.
   */
  private async promoteUnifiedAutomation(
    transaction: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      rules: PersistedProviderRule[];
      name: string | null;
      actorUserId: string;
    },
  ): Promise<{ id: string; previousChannelIds: string[] }> {
    const target = automationPromotionTarget(input.rules);
    if (!target) {
      throw new ConflictException(
        "Nenhuma destas regras tem uma conexão ativa; conecte o número novo e crie a regra para todos os números",
      );
    }
    const previousChannelIds = target.channels.map(
      (channel) => channel.channelId,
    );
    await transaction.providerConversionRuleConfig.update({
      where: { id: target.id },
      data: { scope: "all_numbers", crossConnectionScope: true },
    });
    await transaction.providerConversionRuleChannel.deleteMany({
      where: { workspaceId: input.workspaceId, providerRuleId: target.id },
    });
    if (input.name && input.name !== target.conversionRule.name) {
      await transaction.conversionRule.updateMany({
        where: { workspaceId: input.workspaceId, id: target.conversionRuleId },
        data: { name: input.name },
      });
    }
    return { id: target.id, previousChannelIds };
  }

  private async createUnifiedRule(
    transaction: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      template: PersistedProviderRule;
      origin: ProviderRuleOrigin;
      name: string;
      actorUserId: string;
    },
  ): Promise<string> {
    const { template, workspaceId } = input;
    const source = template.conversionRule;
    const conversionRule = await transaction.conversionRule.create({
      data: {
        workspaceId,
        name: input.name,
        triggerType: source.triggerType,
        triggerValue: source.triggerValue,
        matchMode: source.matchMode,
        eventName: source.eventName,
        pixelId: null,
        defaultValueCents: source.defaultValueCents,
        defaultCurrency: source.defaultCurrency,
        defaultContentName: source.defaultContentName,
        defaultItems:
          input.origin === "whatsapp_label"
            ? this.uazapiLabelsConfig(
                this.storedLabelNames(source.defaultItems),
                { nameOnly: true },
              )
            : source.defaultItems === null
              ? Prisma.DbNull
              : (source.defaultItems as Prisma.InputJsonValue),
        active: true,
      },
    });
    const providerRule = await transaction.providerConversionRuleConfig.create({
      data: {
        workspaceId,
        conversionRuleId: conversionRule.id,
        connectionId: null,
        parserReleaseId: null,
        scope: "all_numbers",
        mode: template.mode,
        messageTriggerPhrases: [...template.messageTriggerPhrases],
        messageAuthorScope: template.messageAuthorScope,
        productionActivatedAt:
          template.mode === "production" ? new Date() : null,
        createdByUserId: input.actorUserId,
      },
    });
    if (template.catalog) {
      await this.createCatalog(
        transaction,
        workspaceId,
        providerRule.id,
        this.catalogInputFromDto(this.catalogToDto(template.catalog)),
      );
    }
    return providerRule.id;
  }

  private catalogInputFromDto(
    catalog: ProviderConversionCatalogDto,
  ): ProviderConversionCatalogInputDto {
    return {
      name: catalog.name,
      productName: catalog.productName,
      currency: catalog.currency,
      attributes: catalog.attributes.map((attribute) => ({
        key: attribute.key,
        label: attribute.label,
      })),
      variants: catalog.variants
        .filter((variant) => variant.active)
        .map((variant) => ({
          attributeValues: variant.attributeValues,
          aliases: variant.aliases,
          valueCents: variant.valueCents,
          contentName: variant.contentName,
        })),
    } as ProviderConversionCatalogInputDto;
  }

  /**
   * Stable identity of a rule for "Unificar" (scope excluded). Null for
   * origins that cannot be unified.
   */
  private unifySignature(
    rule: PersistedProviderRule,
  ): { key: string; origin: ProviderRuleOrigin } | null {
    const origin = providerRuleOrigin(rule);
    if (
      !origin ||
      (!providerRuleOriginUnifiable(origin) &&
        !isUnifiableAutomationOrigin(origin)) ||
      rule.removedAt
    ) {
      return null;
    }
    if (isUnifiableAutomationOrigin(origin)) {
      // Umbler/Unnichat: one rule per provider and event. Value and mode may
      // differ; the review shows them and which ones prevail.
      const key = createHash("sha256")
        .update(
          JSON.stringify({ origin, eventName: rule.conversionRule.eventName }),
          "utf8",
        )
        .digest("hex")
        .slice(0, 32);
      return { key, origin };
    }
    const normalize = (value: string) =>
      value.normalize("NFKC").trim().toLocaleLowerCase("pt-BR");
    const source = rule.conversionRule;
    const messagePhrase =
      origin === "message_phrase"
        ? readMessagePhraseConfig(source.defaultItems).valueMode
        : null;
    const catalog = rule.catalog
      ? (() => {
          const dto = this.catalogToDto(rule.catalog);
          return {
            name: dto.name,
            productName: dto.productName,
            currency: dto.currency,
            attributes: dto.attributes.map((attribute) => [
              attribute.key,
              attribute.label,
            ]),
            variants: dto.variants
              .filter((variant) => variant.active)
              .map((variant) => [
                variant.normalizedKey,
                variant.valueCents,
                variant.contentName ?? null,
                variant.aliases,
              ])
              .sort((left, right) =>
                String(left[0]).localeCompare(String(right[0])),
              ),
          };
        })()
      : null;
    const payload = {
      origin,
      eventName: source.eventName,
      mode: rule.mode,
      phrases: [...new Set(rule.messageTriggerPhrases.map(normalize))].sort(),
      authorScope: rule.messageAuthorScope ?? null,
      value: [
        source.defaultValueCents ?? null,
        source.defaultCurrency ?? null,
        source.defaultContentName ?? null,
      ],
      valueMode: messagePhrase,
      labels:
        origin === "whatsapp_label"
          ? [
              ...new Set(
                this.storedLabelNames(source.defaultItems).map((label) =>
                  normalize(label.name),
                ),
              ),
            ].sort()
          : null,
      catalog,
    };
    const key = createHash("sha256")
      .update(JSON.stringify(payload), "utf8")
      .digest("hex")
      .slice(0, 32);
    return { key, origin };
  }

  /**
   * What a global rule built from `members` would cover: the members'
   * chosen channels, the compatible channels it would newly cover, the
   * channels where another specific rule (outside the group) keeps winning
   * and the channels whose phone already runs it on another channel.
   */
  private unifyCoverage(
    members: PersistedProviderRule[],
    peers: PersistedProviderRule[],
    channels: ScopedChannel[],
  ): {
    channelIds: string[];
    newlyCoveredChannelIds: string[];
    overriddenChannelIds: string[];
    duplicatePhoneChannelIds: string[];
    observationCanonicalChannels: Array<{ canonicalChannelId: string; productionChannelIds: string[] }>;
  } {
    const first = members[0]!;
    const memberIds = new Set(members.map((rule) => rule.id));
    const memberChannels = new Set(
      members.flatMap((rule) => rule.channels.map((scope) => scope.channelId)),
    );
    // The members are paused by "Unificar": only the other rules compete.
    const placement = this.globalPlacement(
      {
        ...first,
        scope: "all_numbers",
        // Automations: the unified rule spans every connection.
        crossConnectionScope: true,
        connectionId: null,
        parserRelease: null,
        connection: null,
        channels: [],
      },
      peers.filter((peer) => !memberIds.has(peer.id)),
      channels,
    );
    return {
      channelIds: [...memberChannels],
      newlyCoveredChannelIds: placement.effectiveChannelIds.filter(
        (channelId) => !memberChannels.has(channelId),
      ),
      overriddenChannelIds: placement.overriddenChannelIds,
      duplicatePhoneChannelIds: placement.duplicatePhoneChannelIds,
      observationCanonicalChannels: placement.observationCanonicalChannels,
    };
  }

  /**
   * Where a global rule really runs, number by number, with the same
   * precedence as the evaluators: replaced on every channel of a phone that
   * has a specific rule of the same origin/event, and run on one canonical
   * channel per phone.
   */
  private globalPlacement(
    rule: ScopedProviderRule,
    peers: readonly ScopedProviderRule[],
    channels: ScopedChannel[],
  ): {
    effectiveChannelIds: string[];
    overriddenChannelIds: string[];
    overriddenBy: Array<{ channelId: string; providerRuleIds: string[] }>;
    duplicatePhoneChannelIds: string[];
    observationCanonicalChannels: Array<{ canonicalChannelId: string; productionChannelIds: string[] }>;
  } {
    const effectiveChannelIds: string[] = [];
    const overriddenChannelIds: string[] = [];
    const overriddenBy: Array<{ channelId: string; providerRuleIds: string[] }> =
      [];
    const duplicatePhoneChannelIds: string[] = [];
    const others = peers.filter((peer) => peer.id !== rule.id);
    for (const channel of channels) {
      if (!providerRuleCoversChannel(rule, channel)) continue;
      const result = selectApplicableProviderRules([rule], channel, {
        phoneChannels: samePhoneChannels(channels, channel.id),
        peerRules: others,
      });
      if (result.overridden.length) {
        overriddenChannelIds.push(channel.id);
        overriddenBy.push({
          channelId: channel.id,
          providerRuleIds: result.overridden[0]!.bySpecificRuleIds,
        });
      } else if (result.duplicatePhone.length)
        duplicatePhoneChannelIds.push(channel.id);
      else if (result.applicable.length) effectiveChannelIds.push(channel.id);
    }
    // The canonical channel of a phone is chosen like the SaaS (active
    // first, then the oldest). When it is not ready to send (its connection
    // is in observation) while another channel of the same phone is, the
    // global rule only observes that phone: report it for the UI to warn.
    const duplicates = new Set(duplicatePhoneChannelIds);
    const byId = new Map(channels.map((channel) => [channel.id, channel]));
    const observationCanonicalChannels: Array<{ canonicalChannelId: string; productionChannelIds: string[] }> = [];
    for (const channelId of effectiveChannelIds) {
      const canonical = byId.get(channelId);
      if (!canonical || canonical.productionReady !== false) continue;
      const productionChannelIds = samePhoneChannels(channels, channelId)
        .filter(
          (sibling) =>
            sibling.id !== channelId &&
            duplicates.has(sibling.id) &&
            sibling.productionReady === true,
        )
        .map((sibling) => sibling.id);
      if (productionChannelIds.length > 0) {
        observationCanonicalChannels.push({
          canonicalChannelId: channelId,
          productionChannelIds,
        });
      }
    }
    return {
      effectiveChannelIds,
      overriddenChannelIds,
      overriddenBy,
      duplicatePhoneChannelIds,
      observationCanonicalChannels,
    };
  }

  private unifyLockId(workspaceId: string): bigint {
    const digest = createHash("sha256")
      .update(JSON.stringify(["provider-rule-unify-lock-v1", workspaceId]))
      .digest("hex");
    return BigInt.asIntN(64, BigInt(`0x${digest.slice(0, 16)}`));
  }

  /** Normalized origin of a rule being created. */
  private createOrigin(
    input: ProviderConversionRuleCreateInputDto,
    connection: { provider: string } | null,
    salesPlatform: SalesPlatformProviderDto | null,
  ): ProviderRuleOrigin {
    if (input.triggerType === "message_phrase") return "message_phrase";
    if (input.triggerType === "structured_catalog") return "structured_catalog";
    if (salesPlatform === "braip") return "automation_braip";
    if (salesPlatform === "yampi") return "automation_yampi";
    if (salesPlatform === "payt") return "automation_payt";
    // Without a connection, a provider automation can only be a WhatsApp
    // label rule (the Umbler automation always names its connection).
    const origin = providerRuleOrigin({
      conversionRule: { triggerType: "provider_automation", eventName: "" },
      parserRelease: null,
      connection,
    });
    if (!origin) {
      throw new BadRequestException(
        "Automação por tag ainda só está disponível para este provedor",
      );
    }
    return origin;
  }

  /** True when every channel id belongs to the connection (and workspace). */
  private async channelsOnConnection(
    transaction: Prisma.TransactionClient,
    workspaceId: string,
    connectionId: string,
    channelIds: string[],
  ): Promise<boolean> {
    const uniqueIds = [...new Set(channelIds)];
    if (uniqueIds.length === 0) return true;
    const count = await transaction.inboundWebhookChannel.count({
      where: { workspaceId, connectionId, id: { in: uniqueIds } },
    });
    return count === uniqueIds.length;
  }

  /**
   * Channels of a rule spanning connections: any live channel of the
   * workspace whose provider supports the rule (labels only on numbers with
   * WhatsApp labels, message rules only where those messages are read).
   */
  private async assertChannelsForOrigin(
    transaction: Prisma.TransactionClient,
    workspaceId: string,
    rule: { origin: ProviderRuleOrigin; messageAuthorScope: string | null },
    channelIds: string[],
  ): Promise<void> {
    const uniqueIds = [...new Set(channelIds)];
    if (uniqueIds.length !== channelIds.length) {
      throw new BadRequestException(
        "Um ou mais canais não pertencem a este workspace",
      );
    }
    if (uniqueIds.length === 0) return;
    const channels = await transaction.inboundWebhookChannel.findMany({
      where: {
        workspaceId,
        id: { in: uniqueIds },
        connection: { is: { workspaceId, removedAt: null } },
      },
      select: { id: true, connection: { select: { provider: true } } },
    });
    if (channels.length !== uniqueIds.length) {
      throw new BadRequestException(
        "Um ou mais canais não pertencem a este workspace",
      );
    }
    const providers = providerRuleChannelProviders({
      conversionRule: {
        triggerType:
          rule.origin === "whatsapp_label" ||
          rule.origin === "automation_umbler" ||
          rule.origin === "automation_payt" ||
          rule.origin === "automation_braip" ||
          rule.origin === "automation_yampi" ||
          rule.origin === "automation_unnichat" ||
          rule.origin === "automation_gohighlevel"
            ? "provider_automation"
            : rule.origin,
        eventName: "",
      },
      parserRelease:
        rule.origin === "automation_umbler"
          ? { provider: "umbler" }
          : rule.origin === "automation_payt"
            ? { provider: "payt" }
            : rule.origin === "automation_braip"
              ? { provider: "braip" }
            : rule.origin === "automation_yampi"
              ? { provider: "yampi" }
            : rule.origin === "automation_unnichat"
              ? { provider: "unnichat" }
            : rule.origin === "automation_gohighlevel"
              ? { provider: "gohighlevel" }
              : null,
      connection: null,
      messageAuthorScope: rule.messageAuthorScope,
    });
    if (
      channels.some(
        (channel) => !providers.includes(channel.connection.provider),
      )
    ) {
      throw new BadRequestException(
        rule.origin === "whatsapp_label"
          ? "Etiquetas so estao disponiveis em numeros com etiquetas do WhatsApp"
          : "Um ou mais numeros nao suportam esta origem de regra",
      );
    }
  }

  /**
   * "Envio ativo" for any scope:
   *  - bound + specific: the historical cascade (connection and channels);
   *  - unbound + specific: the same cascade for each connection of the
   *    chosen numbers;
   *  - all numbers: only the rule switches inside this transaction. After the
   *    commit, cascadeGlobalNumbers promotes the covered numbers that can be
   *    promoted (WhatsApp connection active, Meta route present, nothing
   *    paused by an operator), each in its own transaction; the others are
   *    reported as `pendingNumbers` and each occurrence keeps being gated by
   *    the live production state of its own number (and of the Umbler
   *    connection for the automation).
   */
  private async activateScopedProduction(
    transaction: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      providerRuleId: string;
      boundConnectionId: string | null;
      scope: ProviderConversionRuleScopeDto;
      channelIds: string[];
      actorUserId: string;
    },
  ): Promise<void> {
    if (input.scope === "all_numbers") {
      this.requireProductionEnabledConfig();
      return;
    }
    if (input.boundConnectionId !== null) {
      await this.cascadeProductionActivation(transaction, {
        workspaceId: input.workspaceId,
        providerRuleId: input.providerRuleId,
        connectionId: input.boundConnectionId,
        channelIds: input.channelIds,
        actorUserId: input.actorUserId,
      });
      return;
    }
    const channels = await transaction.inboundWebhookChannel.findMany({
      where: { workspaceId: input.workspaceId, id: { in: input.channelIds } },
      select: {
        id: true,
        connectionId: true,
        connection: { select: { removedAt: true } },
        whatsappInstance: { select: { status: true } },
      },
    });
    // nod (porte do #66): a rule without a bound connection groups its
    // numbers by connection. A number whose connection was removed (any
    // removed inbound connection, including a Uazapi/WAHA bridge connection)
    // used to send the whole activation to a 404 on that connection; its scope
    // row is an orphan and is dropped here, the live numbers keep going.
    const orphanIds = [
      ...new Set([
        ...input.channelIds.filter(
          (channelId) => !channels.some((channel) => channel.id === channelId),
        ),
        ...channels
          .filter((channel) => channel.connection.removedAt !== null)
          .map((channel) => channel.id),
      ]),
    ];
    if (orphanIds.length > 0) {
      await this.dropOrphanChannelScopes(transaction, {
        workspaceId: input.workspaceId,
        providerRuleId: input.providerRuleId,
        connectionId: null,
        orphanIds,
        remainingChannelIds: channels
          .filter((channel) => channel.connection.removedAt === null)
          .map((channel) => channel.id),
        actorUserId: input.actorUserId,
      });
    }
    const byConnection = new Map<string, string[]>();
    for (const channel of channels) {
      if (channel.connection.removedAt !== null) continue;
      // nod: a Uazapi/WAHA number deleted in Integrations is never activated.
      if (channel.whatsappInstance?.status === "suspended") continue;
      byConnection.set(channel.connectionId, [
        ...(byConnection.get(channel.connectionId) ?? []),
        channel.id,
      ]);
    }
    if (byConnection.size === 0) {
      throw new ConflictException(
        "Nenhum numero valido na regra; reconecte o WhatsApp ou selecione outro numero",
      );
    }
    for (const [connectionId, channelIds] of byConnection) {
      await this.cascadeProductionActivation(transaction, {
        workspaceId: input.workspaceId,
        providerRuleId: input.providerRuleId,
        connectionId,
        channelIds,
        actorUserId: input.actorUserId,
      });
    }
  }

  /** DTO of one rule with its live effective scope. */
  private async toScopedDto(
    workspaceId: string,
    rule: PersistedProviderRule,
  ): Promise<ProviderConversionRuleDto> {
    if (providerRuleScope(rule) === "specific_numbers") {
      return this.toDto(rule);
    }
    const peers = await this.prisma.providerConversionRuleConfig.findMany({
      where: {
        workspaceId,
        removedAt: null,
        scope: "specific_numbers",
        conversionRule: {
          active: true,
          triggerType: rule.conversionRule.triggerType,
          eventName: rule.conversionRule.eventName,
        },
      },
      include: providerRuleInclude,
    });
    const [dto] = await this.toDtos(this.prisma, workspaceId, [rule], peers);
    return dto!;
  }

  /**
   * DTOs with scope information. `peers` are the rules competing for
   * precedence (usually the full list). Channels are loaded only when a
   * global rule is present, so specific-only lists cost nothing extra.
   */
  private async toDtos(
    client: Pick<Prisma.TransactionClient, "inboundWebhookChannel">,
    workspaceId: string,
    rules: PersistedProviderRule[],
    peers: PersistedProviderRule[],
  ): Promise<ProviderConversionRuleDto[]> {
    const hasGlobal = rules.some(
      (rule) => providerRuleScope(rule) === "all_numbers",
    );
    const channels = hasGlobal
      ? await listWorkspaceScopeChannels(client, workspaceId)
      : [];
    const scopes = rules.map((rule) =>
      this.effectiveScope(rule, peers, channels),
    );
    const pending = hasGlobal
      ? await this.pendingNumbersByRule(client, workspaceId, rules, scopes)
      : new Map<string, ProviderConversionRulePendingNumberDto[]>();
    return rules.map((rule, index) =>
      this.toDto(rule, scopes[index], pending.get(rule.id)),
    );
  }

  // ------------------------------------------------------------------
  // "Todos os números": production cascade of the covered numbers
  // ------------------------------------------------------------------

  /**
   * Numbers covered by each active global rule (its effective channels) that
   * do not send yet: gate connection not in production or channel not
   * active. Read-only; the reason says what would unblock each number.
   */
  private async pendingNumbersByRule(
    client: Pick<Prisma.TransactionClient, "inboundWebhookChannel">,
    workspaceId: string,
    rules: PersistedProviderRule[],
    scopes: Array<{ effectiveChannelIds: string[] }>,
  ): Promise<Map<string, ProviderConversionRulePendingNumberDto[]>> {
    const targets = rules
      .map((rule, index) => ({
        rule,
        channelIds:
          providerRuleScope(rule) === "all_numbers" &&
          rule.conversionRule.active
            ? (scopes[index]?.effectiveChannelIds ?? [])
            : [],
      }))
      .filter((target) => target.channelIds.length > 0);
    const result = new Map<string, ProviderConversionRulePendingNumberDto[]>();
    if (targets.length === 0) return result;

    const ids = [...new Set(targets.flatMap((target) => target.channelIds))];
    const rows = (await client.inboundWebhookChannel.findMany({
      where: {
        workspaceId,
        id: { in: ids },
        connection: { is: { workspaceId, removedAt: null } },
      },
      select: pendingChannelSelect(),
    })) as PendingChannelRow[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    // Bound rules: their own connection. Unbound rules and Umbler/Unnichat
    // rules for all numbers: the connection of each covered number. Payt
    // (porte do #171): the anchor, then the number's own connection (a
    // number live only on the anchor never sends).
    const gateOf = (rule: PersistedProviderRule, channel: PendingChannelRow) =>
      rule.connectionId &&
      rule.connection &&
      providerRuleNumberGateConnectionId(
        rule,
        { connectionId: channel.connection.id },
        rule.connection.status,
      ) === rule.connectionId
        ? {
            id: rule.connection.id,
            provider: rule.connection.provider as string,
            status: rule.connection.status as string,
          }
        : {
            id: channel.connection.id,
            provider: channel.connection.provider as string,
            status: channel.connection.status as string,
          };

    const gatesToPromote = new Set<string>();
    for (const target of targets) {
      for (const channelId of target.channelIds) {
        const channel = byId.get(channelId);
        if (!channel) continue;
        const gate = gateOf(target.rule, channel);
        if (gate.status !== "production") gatesToPromote.add(gate.id);
      }
    }
    const siblings = gatesToPromote.size
      ? ((await client.inboundWebhookChannel.findMany({
          where: {
            workspaceId,
            connectionId: { in: [...gatesToPromote] },
            status: "active",
          },
          select: pendingChannelSelect(),
        })) as PendingChannelRow[])
      : [];
    const siblingsByConnection = new Map<string, PendingChannelRow[]>();
    for (const sibling of siblings) {
      siblingsByConnection.set(sibling.connectionId, [
        ...(siblingsByConnection.get(sibling.connectionId) ?? []),
        sibling,
      ]);
    }

    for (const target of targets) {
      const pending: ProviderConversionRulePendingNumberDto[] = [];
      for (const channelId of target.channelIds) {
        const channel = byId.get(channelId);
        if (!channel) continue;
        const gate = gateOf(target.rule, channel);
        const state = pendingNumberState({
          channel,
          gate,
          siblings: siblingsByConnection.get(gate.id) ?? [],
        });
        if (state) pending.push(state);
      }
      result.set(target.rule.id, pending);
    }
    return result;
  }

  /**
   * After a production global rule is written (create, "Envio ativo", edit
   * into all numbers, "Unificar"): promote every covered number that can be
   * promoted. Each number runs in its OWN transaction, after the rule commit,
   * so one failing number (Meta route, replay in flight, concurrent edit)
   * never rolls the rule back nor blocks the other numbers, and a partial
   * promotion of one number is impossible. Paused channels and connections
   * are left alone (an operator paused them); numbers whose WhatsApp
   * connection is not active or without a Meta route are only reported.
   * Never throws: the rule is already committed and its pending numbers stay
   * visible on the screen.
   */
  private async cascadeGlobalNumbers(
    workspaceId: string,
    providerRuleId: string,
    actorUserId: string,
  ): Promise<GlobalNumberActivation[]> {
    try {
      const rule = await this.requireRule(
        this.prisma,
        workspaceId,
        providerRuleId,
      );
      if (
        providerRuleScope(rule) !== "all_numbers" ||
        !rule.conversionRule.active ||
        rule.mode !== "production"
      ) {
        return [];
      }
      this.requireProductionEnabledConfig();
      const dto = await this.toScopedDto(workspaceId, rule);
      const pending = dto.pendingNumbers ?? [];
      const candidates = pending.filter(
        (number) =>
          number.activatable &&
          number.channelStatus !== "paused" &&
          number.connectionStatus !== "paused" &&
          !this.salesNumberOwnConnectionGate(rule, number),
      );
      const results: GlobalNumberActivation[] = [];
      for (const number of candidates.slice(0, GLOBAL_RULE_CASCADE_LIMIT)) {
        results.push(
          await this.activateCoveredNumber({
            workspaceId,
            rule,
            channelId: number.channelId,
            actorUserId,
            allowPausedChannel: false,
          }),
        );
      }
      if (pending.length > 0) {
        await this.createAudit(this.prisma, {
          workspaceId,
          actorUserId,
          action: "provider_conversion_rule.global_numbers_activated",
          targetId: rule.id,
          resultStatus: results.some((item) => item.outcome === "promoted")
            ? "promoted"
            : "pending",
          afterSummary: {
            promotedChannelIds: results
              .filter((item) => item.outcome === "promoted")
              .map((item) => item.channelId),
            pending: [
              ...results
                .filter((item) => item.outcome === "pending")
                .map((item) => ({
                  channelId: item.channelId,
                  reason: item.reason,
                  errorCode: item.errorCode ?? null,
                })),
              ...pending
                .filter(
                  (number) =>
                    !results.some((item) => item.channelId === number.channelId),
                )
                .map((number) => ({
                  channelId: number.channelId,
                  reason: number.reason,
                  errorCode: null,
                })),
            ].slice(0, 200),
            truncated: candidates.length > GLOBAL_RULE_CASCADE_LIMIT,
          },
        });
      }
      return results;
    } catch (error) {
      this.logger.warn(
        JSON.stringify({
          event: "provider_rule_global_cascade_failed",
          workspaceId,
          providerRuleId,
          error: activationErrorCode(error),
        }),
      );
      return [];
    }
  }

  /**
   * A sales-platform number held back by its OWN connection (the anchor is
   * live). Only the explicit "Ativar envio neste número" promotes that
   * connection: it may carry other rules and numbers, so neither the save
   * cascade nor the automatic activation touches it.
   *
   * Adaptação nod: a ponte Uazapi/WAHA é uma conexão por número (1:1 com a
   * conexão WhatsApp do aluno), a mesma que a regra global de frase já ativa
   * sozinha; ela segue o cascade e a ativação automática normais.
   */
  private salesNumberOwnConnectionGate(
    rule: PersistedProviderRule,
    number: Pick<
      ProviderConversionRulePendingNumberDto,
      "connectionId" | "provider"
    >,
  ): boolean {
    return (
      providerRuleIsSalesPlatform(rule) &&
      rule.connectionId !== null &&
      number.connectionId !== rule.connectionId &&
      !isBridgedWhatsappProvider(number.provider)
    );
  }

  /**
   * Promotes ONE covered number with the same activation the Integrations
   * buttons run (channel "Ativar envio", then the connection's "Ativar envios
   * automáticos"), inside its own transaction.
   */
  private async activateCoveredNumber(input: {
    workspaceId: string;
    rule: PersistedProviderRule;
    channelId: string;
    /** null: system actor (automatic activation). */
    actorUserId: string | null;
    allowPausedChannel: boolean;
  }): Promise<GlobalNumberActivation> {
    const { workspaceId, channelId, actorUserId } = input;
    let fallback: ProviderConversionRulePendingNumberReasonDto =
      "connection_not_production";
    try {
      return await this.prisma.$transaction(async (transaction) => {
        const channel = await requireInboundWebhookChannel(
          transaction,
          workspaceId,
          channelId,
        );
        const anchorGate = await requireInboundWebhookConnection(
          transaction,
          workspaceId,
          providerRuleGateConnectionId(input.rule, channel),
        );
        // Payt: with the anchor live, the number's own connection is the
        // gate that still holds the number back.
        const numberGateId = providerRuleNumberGateConnectionId(
          input.rule,
          channel,
          anchorGate.status,
        );
        const gate =
          numberGateId === anchorGate.id
            ? anchorGate
            : await requireInboundWebhookConnection(
                transaction,
                workspaceId,
                numberGateId,
              );
        if (gate.status === "production" && channel.status === "active") {
          return { channelId, outcome: "already_live" as const, reason: null };
        }
        fallback =
          channel.status !== "active"
            ? "channel_not_active"
            : "connection_not_production";
        // A paused connection (it may carry several numbers: Umbler,
        // Gupshup) is never resumed from a rule: only Integrações does it.
        if (gate.status === "paused") {
          return {
            channelId,
            outcome: "pending" as const,
            reason: "connection_paused" as const,
          };
        }
        // A paused channel is this number alone: only an explicit click on
        // "Ativar envio neste número" resumes it, never the cascade.
        if (!input.allowPausedChannel && startsInObservation(gate.provider)) {
          // Stevo: only an explicit click takes the connection out of
          // observation; saving a rule or the automatic run never does.
          return { channelId, outcome: "pending" as const, reason: fallback };
        }
        if (!input.allowPausedChannel && channel.status === "paused") {
          return { channelId, outcome: "pending" as const, reason: fallback };
        }
        const liveRow = (await transaction.inboundWebhookChannel.findFirst({
          where: { id: channelId, workspaceId },
          select: pendingChannelSelect(),
        })) as PendingChannelRow | null;
        if (!liveRow || !channelConnectable(liveRow)) {
          return {
            channelId,
            outcome: "pending" as const,
            reason: "whatsapp_connection_inactive" as const,
          };
        }
        const requireValidMetaRoute = metaRouteRequiredForProvider(
          gate.provider,
        );
        const seats = this.seatHook();
        if (channel.status !== "active") {
          await applyInboundWebhookChannelStatus(transaction, {
            workspaceId,
            channelId,
            status: "active",
            actorUserId,
            requireValidMetaRoute,
            seats,
          });
        }
        if (gate.status !== "production") {
          await applyInboundWebhookConnectionStatus(transaction, {
            workspaceId,
            connectionId: gate.id,
            status: "production",
            actorUserId,
            requireValidMetaRoute,
            seats,
            env: this.env,
          });
        }
        return { channelId, outcome: "promoted" as const, reason: null };
      });
    } catch (error) {
      return {
        channelId,
        outcome: "pending",
        reason: pendingReasonFromError(error, fallback),
        errorCode: activationErrorCode(error),
      };
    }
  }

  /**
   * Automatic activation (system actor): every covered number of the
   * workspace's ACTIVE production "Todos os números" rules that can be
   * promoted is promoted now, with exactly the same per-number activation as
   * the cascade (Meta route gate, own transaction, paused channels/
   * connections left alone). Called by GlobalRuleAutoActivationService when a
   * QR bridge is created and by its hourly reconciliation. Idempotent and a
   * no-op when nothing applies; failures stay in pendingNumbers.
   *
   * Stricter than a human save: only numbers that were NEVER live are
   * touched. A number whose channel or gate connection has a
   * productionActivatedAt, or any connection_promoted / connection_observation
   * / connection_paused / channel_activated / channel_paused audit, was
   * decided on by an operator (e.g. "Voltar para observação") and is left
   * alone; the screen keeps it in pendingNumbers with its button.
   *
   * Backoff: a number whose last automatic attempt failed is skipped for
   * GLOBAL_AUTO_ACTIVATION_BACKOFF_MS unless a newer triggering event
   * (`eventAt`) arrived; never-tried numbers go first, then the oldest
   * attempts, so failing numbers cannot starve the others. The
   * `provider_conversion_rule.global_number_auto_activated` audit (actor
   * system) is written for every promotion, and for a failure only when its
   * reason changed since the last automatic attempt.
   */
  async autoActivateGlobalNumbers(
    workspaceId: string,
    trigger: string,
    options: {
      eventAt?: Date | null;
      now?: Date;
      /**
       * Work budget of the caller (GlobalRuleAutoActivationService): checked
       * before each number, so one workspace never outlives the run lock.
       */
      shouldStop?: () => boolean;
    } = {},
  ): Promise<{ attempted: number; promoted: number }> {
    const now = options.now ?? new Date();
    const none = { attempted: 0, promoted: 0 };
    const config = parseInboundWebhooksConfig(this.env);
    if (
      !config.enabled ||
      !config.conversionRulesEnabled ||
      !config.productionEnabled ||
      !config.conversionProductionEnabled
    ) {
      return none;
    }
    const rules = await this.prisma.providerConversionRuleConfig.findMany({
      where: {
        workspaceId,
        removedAt: null,
        scope: "all_numbers",
        mode: "production",
        conversionRule: { active: true },
      },
      include: providerRuleInclude,
      orderBy: { createdAt: "asc" },
    });
    if (rules.length === 0) return none;
    const peers = await this.prisma.providerConversionRuleConfig.findMany({
      where: { workspaceId, removedAt: null },
      include: providerRuleInclude,
    });
    const dtos = await this.toDtos(this.prisma, workspaceId, rules, peers);

    // One attempt per (gate, number): bound rules are gated by their own
    // connection, unbound ones by the number's connection.
    const targets = new Map<
      string,
      { rule: PersistedProviderRule; channelId: string; ruleIds: string[] }
    >();
    rules.forEach((rule, index) => {
      for (const number of dtos[index]?.pendingNumbers ?? []) {
        if (
          !number.activatable ||
          number.channelStatus === "paused" ||
          number.connectionStatus === "paused" ||
          this.salesNumberOwnConnectionGate(rule, number)
        ) {
          continue;
        }
        const key = `${rule.connectionId ?? ""}:${number.channelId}`;
        const target = targets.get(key);
        if (target) target.ruleIds.push(rule.id);
        else
          targets.set(key, {
            rule,
            channelId: number.channelId,
            ruleIds: [rule.id],
          });
      }
    });

    if (targets.size === 0) return none;

    const channelIds = [
      ...new Set([...targets.values()].map((target) => target.channelId)),
    ];
    const channelRows = await this.prisma.inboundWebhookChannel.findMany({
      where: { workspaceId, id: { in: channelIds } },
      select: {
        id: true,
        connectionId: true,
        productionActivatedAt: true,
        connection: { select: { id: true, productionActivatedAt: true } },
      },
    });
    const channelById = new Map(channelRows.map((row) => [row.id, row]));
    // Payt (porte do #171): with the anchor live, the gate is the number's
    // own connection (only the Uazapi/WAHA bridge reaches here; see
    // salesNumberOwnConnectionGate).
    const gateOf = (target: { rule: PersistedProviderRule; channelId: string }) => {
      const channelConnectionId = channelById.get(target.channelId)?.connectionId;
      return channelConnectionId
        ? providerRuleNumberGateConnectionId(
            target.rule,
            { connectionId: channelConnectionId },
            target.rule.connection?.status,
          )
        : (target.rule.connectionId ?? null);
    };
    const gateIds = [
      ...new Set(
        [...targets.values()]
          .map(gateOf)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const history = await this.prisma.auditLog.findMany({
      where: {
        workspaceId,
        OR: [
          {
            targetType: "InboundWebhookConnection",
            targetId: { in: gateIds },
            action: { in: [...OPERATOR_CONNECTION_ACTIONS] },
          },
          {
            targetType: "InboundWebhookChannel",
            targetId: { in: channelIds },
            action: {
              in: [...OPERATOR_CHANNEL_ACTIONS, GLOBAL_AUTO_ACTIVATED_ACTION],
            },
          },
        ],
      },
      select: {
        action: true,
        targetId: true,
        createdAt: true,
        resultStatus: true,
        afterSummary: true,
      },
      orderBy: { createdAt: "asc" },
    });
    const touched = new Set<string>();
    const lastAuto = new Map<string, (typeof history)[number]>();
    for (const entry of history) {
      if (entry.action === GLOBAL_AUTO_ACTIVATED_ACTION) {
        lastAuto.set(entry.targetId, entry);
      } else {
        touched.add(entry.targetId);
      }
    }
    const neverLive = (target: {
      rule: PersistedProviderRule;
      channelId: string;
    }) => {
      const channel = channelById.get(target.channelId);
      const gateId = gateOf(target);
      const gateActivatedAt =
        target.rule.connectionId && gateId === target.rule.connectionId
          ? (target.rule.connection?.productionActivatedAt ?? null)
          : (channel?.connection.productionActivatedAt ?? null);
      return (
        channel !== undefined &&
        gateId !== null &&
        channel.productionActivatedAt === null &&
        gateActivatedAt === null &&
        !touched.has(target.channelId) &&
        !touched.has(gateId)
      );
    };
    const failureKey = (channelId: string) => `${workspaceId}:${channelId}`;
    /** Latest failed automatic attempt: audit (durable) or memory (newer). */
    const lastFailureAt = (channelId: string): number | null => {
      const last = lastAuto.get(channelId);
      const durable =
        last && last.resultStatus === "pending" ? last.createdAt.getTime() : null;
      const memory = this.autoActivationFailures.get(failureKey(channelId)) ?? null;
      if (durable === null) return memory;
      return memory === null ? durable : Math.max(durable, memory);
    };
    const inBackoff = (channelId: string) => {
      const failedAt = lastFailureAt(channelId);
      return (
        failedAt !== null &&
        now.getTime() - failedAt < GLOBAL_AUTO_ACTIVATION_BACKOFF_MS &&
        !(options.eventAt && options.eventAt.getTime() > failedAt)
      );
    };
    const lastTryAt = (channelId: string) =>
      Math.max(
        lastAuto.get(channelId)?.createdAt.getTime() ?? -1,
        this.autoActivationFailures.get(failureKey(channelId)) ?? -1,
      );
    const queue = [...targets.values()]
      .filter((target) => neverLive(target) && !inBackoff(target.channelId))
      .sort(
        (left, right) => lastTryAt(left.channelId) - lastTryAt(right.channelId),
      );

    let attempted = 0;
    let promoted = 0;
    for (const target of queue.slice(0, GLOBAL_RULE_CASCADE_LIMIT)) {
      if (options.shouldStop?.()) break;
      const result = await this.activateCoveredNumber({
        workspaceId,
        rule: target.rule,
        channelId: target.channelId,
        actorUserId: null,
        allowPausedChannel: false,
      });
      if (result.outcome === "already_live") {
        this.autoActivationFailures.delete(failureKey(target.channelId));
        continue;
      }
      attempted += 1;
      if (result.outcome === "promoted") {
        promoted += 1;
        this.autoActivationFailures.delete(failureKey(target.channelId));
      } else {
        this.rememberAutoActivationFailure(failureKey(target.channelId), now);
      }
      const last = lastAuto.get(target.channelId);
      const lastSummary = this.auditJsonObject(last?.afterSummary ?? null);
      if (
        result.outcome === "pending" &&
        last?.resultStatus === "pending" &&
        lastSummary?.reason === result.reason &&
        (lastSummary?.errorCode ?? null) === (result.errorCode ?? null)
      ) {
        // Same failure as last time: no new audit row (dedupe).
        continue;
      }
      await this.prisma.auditLog.create({
        data: {
          workspaceId,
          actorUserId: null,
          actorType: "system",
          action: GLOBAL_AUTO_ACTIVATED_ACTION,
          targetType: "InboundWebhookChannel",
          targetId: target.channelId,
          reason: trigger.slice(0, 80),
          sourceIp: null,
          resultStatus: result.outcome,
          afterSummary: {
            ruleIds: target.ruleIds,
            channelId: target.channelId,
            trigger: trigger.slice(0, 80),
            reason: result.reason,
            errorCode: result.errorCode ?? null,
          },
        },
      });
    }
    return { attempted, promoted };
  }

  /** Bounded: old entries (past the backoff) are dropped first. */
  private rememberAutoActivationFailure(key: string, now: Date): void {
    this.autoActivationFailures.delete(key);
    this.autoActivationFailures.set(key, now.getTime());
    if (this.autoActivationFailures.size <= 10_000) return;
    for (const [entry, at] of this.autoActivationFailures) {
      if (
        this.autoActivationFailures.size <= 10_000 &&
        now.getTime() - at < GLOBAL_AUTO_ACTIVATION_BACKOFF_MS
      ) {
        break;
      }
      this.autoActivationFailures.delete(entry);
    }
  }

  /**
   * "Ativar envio neste número" on a production global rule. Same activation
   * as the Integrations buttons. An explicit click may resume a paused
   * CHANNEL (this number only); a paused connection stays paused
   * (connection_paused, see Integrações) and a WhatsApp connection that is
   * not active (suspended/removed) is only reactivated in Integrações.
   */
  async activateGlobalRuleNumber(
    workspaceId: string,
    providerRuleId: string,
    channelId: string,
    actorUserId: string,
  ): Promise<ProviderConversionRuleNumberActivationResultDto> {
    this.requireProductionEnabledConfig();
    const rule = await this.requireRule(
      this.prisma,
      workspaceId,
      providerRuleId,
    );
    if (providerRuleScope(rule) !== "all_numbers") {
      throw new BadRequestException(
        "Esta ação vale apenas para regras de todos os números",
      );
    }
    if (!rule.conversionRule.active || rule.mode !== "production") {
      throw new ConflictException(
        "Ative o envio automático da regra antes de ativar um número",
      );
    }
    const dto = await this.toScopedDto(workspaceId, rule);
    if (!(dto.effectiveChannelIds ?? []).includes(channelId)) {
      throw new BadRequestException("Este número não é coberto por esta regra");
    }
    const pending = (dto.pendingNumbers ?? []).find(
      (number) => number.channelId === channelId,
    );
    if (!pending) {
      return { outcome: "already_live", reason: null, rule: dto };
    }
    const result = pending.activatable
      ? await this.activateCoveredNumber({
          workspaceId,
          rule,
          channelId,
          actorUserId,
          allowPausedChannel: true,
        })
      : ({
          channelId,
          outcome: "pending",
          reason: pending.reason,
        } satisfies GlobalNumberActivation);
    await this.createAudit(this.prisma, {
      workspaceId,
      actorUserId,
      action: "provider_conversion_rule.number_activation",
      targetId: rule.id,
      resultStatus: result.outcome,
      afterSummary: {
        channelId,
        reason: result.reason,
        errorCode: result.errorCode ?? null,
      },
    });
    const fresh = await this.toScopedDto(
      workspaceId,
      await this.requireRule(this.prisma, workspaceId, providerRuleId),
    );
    return { outcome: result.outcome, reason: result.reason, rule: fresh };
  }

  private effectiveScope(
    rule: PersistedProviderRule,
    peers: PersistedProviderRule[],
    channels: ScopedChannel[],
  ): ScopeInfo {
    if (providerRuleScope(rule) === "specific_numbers") {
      return {
        effectiveChannelIds: rule.conversionRule.active
          ? rule.channels.map((channel) => channel.channelId)
          : [],
        overriddenChannelIds: [],
        overriddenBy: [],
        duplicatePhoneChannelIds: [],
        observationCanonicalChannels: [],
      };
    }
    if (!rule.conversionRule.active) {
      return {
        effectiveChannelIds: [],
        overriddenChannelIds: [],
        overriddenBy: [],
        duplicatePhoneChannelIds: [],
        observationCanonicalChannels: [],
      };
    }
    return this.globalPlacement(rule, peers, channels);
  }

  private requireRulesEnabled() {
    const config = parseInboundWebhooksConfig(this.env);

    if (!config.enabled || !config.conversionRulesEnabled) {
      throw new ServiceUnavailableException(
        "Eventos de conversao por provedor ainda nao estao habilitados",
      );
    }

    return config;
  }

  /**
   * Fase 6.1c (produção direta): modo de nascimento de uma regra. Produção
   * quando o envio de conversões está ligado no servidor e o leitor é
   * validado (ou a regra abrange conexões: cada ocorrência é barrada pelo
   * leitor da própria conexão). Do contrário, observação.
   */
  private bornRuleMode(
    config: { conversionProductionEnabled: boolean },
    parserStatus: "observation_only" | "certified" | "retired" | null,
  ): "observation" | "production" {
    return config.conversionProductionEnabled &&
      (parserStatus === null || parserStatus === "certified")
      ? "production"
      : "observation";
  }

  private assertModeAllowed(
    mode: "observation" | "production",
    /**
     * null: the rule spans connections and has no parser of its own; each
     * occurrence is gated by its connection's certified parser.
     */
    parserStatus: "observation_only" | "certified" | "retired" | null,
  ): void {
    if (mode !== "production") return;
    const config = this.requireRulesEnabled();

    if (!config.conversionProductionEnabled) {
      throw new ServiceUnavailableException(
        "Materializacao de conversoes por provedor ainda nao esta habilitada",
      );
    }
    if (parserStatus !== null && parserStatus !== "certified") {
      throw new ConflictException(
        "Certifique o parser antes de ativar esta regra em producao",
      );
    }
  }

  /**
   * The operator only sees one switch: "Envio ativo" on the conversion rule.
   * Before this cascade existed, flipping it stamped the rule alone, so the
   * inbound connection stayed in `observation` and its channels in
   * `discovered`, and every decision was later blocked with
   * `connection_not_production` / `channel_not_active`. Turning the rule on now
   * runs exactly the same activation the Integrations panel buttons run, so the
   * three switches can never drift apart again.
   *
   * Fail-closed on purpose: when the connection cannot be promoted (parser not
   * certified, replay in flight, missing Meta route) the whole rule update
   * rolls back with that reason instead of leaving a green "Envio ativo" that
   * sends nothing.
   */
  private async cascadeProductionActivation(
    transaction: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      providerRuleId: string;
      connectionId: string;
      channelIds: string[];
      actorUserId: string;
    },
  ): Promise<void> {
    this.requireProductionEnabledConfig();

    const { workspaceId, connectionId, actorUserId } = input;
    const connection = await requireInboundWebhookConnection(
      transaction,
      workspaceId,
      connectionId,
    );
    // Stevo: the rule may be on, but only the explicit activation of the
    // connection starts the sending (until then its occurrences are observed).
    if (
      startsInObservation(connection.provider) &&
      connection.status !== "production"
    ) {
      return;
    }
    const requireValidMetaRoute = metaRouteRequiredForProvider(
      connection.provider,
    );
    const seats = this.seatHook();
    const channelIds = await this.pruneOrphanChannelScopes(transaction, {
      workspaceId,
      providerRuleId: input.providerRuleId,
      connectionId,
      channelIds: input.channelIds,
      actorUserId,
    });

    // Channels first: promoting the connection refuses to run without at least
    // one active channel, and it stamps productionActivatedAt on every channel
    // that is already active by then.
    for (const channelId of channelIds) {
      const channel = await requireInboundWebhookChannel(
        transaction,
        workspaceId,
        channelId,
      );

      if (channel.connectionId !== connectionId) {
        throw new BadRequestException(
          "Um ou mais canais não pertencem a esta conexão e workspace",
        );
      }

      // Porte do #85 (ff28d8a1): a channel that is already active is already
      // part of the connection's live input surface. Do not replay its
      // activation just because a legacy row lacks productionActivatedAt:
      // doing so re-runs the Meta-route guard while enabling an independent
      // sibling rule. When a connection is promoted below it stamps all active
      // channels; an already-production connection does not need this
      // idempotent rewrite at all.
      if (channel.status === "active") {
        continue;
      }

      await applyInboundWebhookChannelStatus(transaction, {
        workspaceId,
        channelId,
        status: "active",
        actorUserId,
        requireValidMetaRoute,
        seats,
      });
    }

    if (connection.status === "production") {
      return;
    }

    await applyInboundWebhookConnectionStatus(transaction, {
      workspaceId,
      connectionId,
      status: "production",
      actorUserId,
      requireValidMetaRoute,
      seats,
      env: this.env,
    });
  }

  /**
   * Porte do #66 (3f59e2f7) e do #86 (71e69a95).
   *
   * A rule keeps its `ProviderConversionRuleChannel` rows when the channel they
   * point at goes away with its connection: a bridge connection (Uazapi or
   * WAHA) or any inbound connection removed in Integrations, a channel moved
   * to another connection. The orphan is invisible in the builder but fatal
   * on activation: the cascade used to walk it and fail with "Recurso de
   * webhook não encontrado" (404) or "Um ou mais canais não pertencem a esta
   * conexão e workspace", leaving the rule stuck in Observando with no way out
   * from the UI.
   *
   * So drop the orphans here and keep going with the channels that are really
   * on this rule's live connection. Only a rule left with no valid channel at
   * all is a genuine dead end, and it says so instead of blaming the webhook.
   *
   * #86: discovery is keyed by provider channel + organization, not by phone,
   * so a provider can rediscover a number under a new identity while its
   * original channel is already the live input surface. The stale
   * `discovered` row is remapped to its active sibling (same connection, same
   * phone) instead of being promoted (which would demand a second Meta route).
   */
  private async pruneOrphanChannelScopes(
    transaction: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      providerRuleId: string;
      connectionId: string;
      channelIds: string[];
      actorUserId: string;
    },
  ): Promise<string[]> {
    const { workspaceId, providerRuleId, connectionId } = input;
    const requested = [...new Set(input.channelIds)];
    const live = await transaction.inboundWebhookChannel.findMany({
      where: {
        workspaceId,
        connectionId,
        id: { in: requested },
        connection: { is: { workspaceId, removedAt: null } },
      },
      select: {
        id: true,
        connectedPhone: true,
        status: true,
        whatsappInstance: { select: { status: true } },
      },
    });
    // nod: a Uazapi/WAHA number deleted in Integrations keeps its bridge
    // connection (only the WhatsappInstance is suspended). It is skipped here
    // (never activated) but its scope row is kept: reconnecting the same
    // WhatsApp connection brings it back.
    const suspendedIds = new Set(
      live
        .filter((channel) => channel.whatsappInstance?.status === "suspended")
        .map((channel) => channel.id),
    );

    const liveIds = new Set(live.map((channel) => channel.id));
    const orphanIds = requested.filter((channelId) => !liveIds.has(channelId));

    const discoveredPhones = [
      ...new Set(
        live
          .filter(
            (channel) =>
              channel.status === "discovered" && channel.connectedPhone,
          )
          .map((channel) => channel.connectedPhone),
      ),
    ];
    const activeSiblings =
      discoveredPhones.length === 0
        ? []
        : await transaction.inboundWebhookChannel.findMany({
            where: {
              workspaceId,
              connectionId,
              status: "active",
              connectedPhone: { in: discoveredPhones },
              connection: { is: { workspaceId, removedAt: null } },
            },
            select: { id: true, connectedPhone: true },
            orderBy: { id: "asc" },
          });
    const activeSiblingByPhone = new Map<string, string>();
    for (const sibling of activeSiblings) {
      if (!activeSiblingByPhone.has(sibling.connectedPhone)) {
        activeSiblingByPhone.set(sibling.connectedPhone, sibling.id);
      }
    }
    const replacements = new Map<string, string>();
    for (const channel of live) {
      const activeSibling =
        channel.status === "discovered"
          ? activeSiblingByPhone.get(channel.connectedPhone)
          : undefined;
      if (activeSibling && activeSibling !== channel.id) {
        replacements.set(channel.id, activeSibling);
      }
    }
    const resolvedIds = [
      ...new Set(
        requested
          .filter(
            (channelId) => liveIds.has(channelId) && !suspendedIds.has(channelId),
          )
          .map((channelId) => replacements.get(channelId) ?? channelId),
      ),
    ];

    if (orphanIds.length > 0) {
      await this.dropOrphanChannelScopes(transaction, {
        workspaceId,
        providerRuleId,
        connectionId,
        orphanIds,
        remainingChannelIds: [...liveIds],
        actorUserId: input.actorUserId,
      });
    }

    if (replacements.size > 0) {
      const staleIds = [...replacements.keys()];
      await transaction.providerConversionRuleChannel.deleteMany({
        where: {
          workspaceId,
          providerRuleId,
          channelId: { in: staleIds },
        },
      });
      const requestedSet = new Set(requested);
      const replacementIds = [...new Set(replacements.values())].filter(
        (channelId) => !requestedSet.has(channelId),
      );
      if (replacementIds.length > 0) {
        await transaction.providerConversionRuleChannel.createMany({
          data: replacementIds.map((channelId) => ({
            workspaceId,
            providerRuleId,
            channelId,
          })),
          // nod: the sibling may already be on the rule without being in the
          // requested list (an edit that sent a partial list).
          skipDuplicates: true,
        });
      }
      await this.createAudit(transaction, {
        workspaceId,
        actorUserId: input.actorUserId,
        action: "provider_conversion_rule.channel_scope_remapped",
        targetId: providerRuleId,
        resultStatus: "remapped",
        afterSummary: {
          connectionId,
          remappedChannels: [...replacements].map(
            ([fromChannelId, toChannelId]) => ({
              fromChannelId,
              toChannelId,
            }),
          ),
          remainingChannelIds: resolvedIds,
        },
      });
    }

    if (resolvedIds.length === 0) {
      throw new ConflictException(
        "Nenhum número válido na conexão da regra; reconecte o WhatsApp ou selecione outro número",
      );
    }

    return resolvedIds;
  }

  /** Deletes orphan rule -> channel scope rows, audited (porte do #66). */
  private async dropOrphanChannelScopes(
    transaction: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      providerRuleId: string;
      connectionId: string | null;
      orphanIds: string[];
      remainingChannelIds: string[];
      actorUserId: string;
    },
  ): Promise<void> {
    await transaction.providerConversionRuleChannel.deleteMany({
      where: {
        workspaceId: input.workspaceId,
        providerRuleId: input.providerRuleId,
        channelId: { in: input.orphanIds },
      },
    });
    await this.createAudit(transaction, {
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      action: "provider_conversion_rule.channel_scope_pruned",
      targetId: input.providerRuleId,
      resultStatus: "pruned",
      afterSummary: {
        connectionId: input.connectionId,
        prunedChannelIds: input.orphanIds,
        remainingChannelIds: input.remainingChannelIds,
      },
    });
  }

  private requireProductionEnabledConfig() {
    const config = this.requireRulesEnabled();

    if (!config.productionEnabled) {
      throw new ServiceUnavailableException(
        "Envio automatico de webhooks ainda nao esta habilitado",
      );
    }

    return config;
  }

  /**
   * Mirrors InboundWebhookConnectionsService: enforcement is resolved lazily
   * because it throws when billing is on without a seat service wired, and the
   * cascade must only reach that point when it actually bills a seat.
   */
  private seatHook(): ExternalChannelSeatHook {
    return {
      enforcementEnabled: () => this.externalChannelEnforcementEnabled(),
      activateSeat: () => {
        throw new Error(
          "External channel seat activation is unavailable once billing/ is removed.",
        );
      },
    };
  }

  private externalChannelEnforcementEnabled(): boolean {
    // rastrackdash sanitize (rewrite_rules.external-channel-seat-gate-noop):
    // billing/ is stripped in this edition, so external-channel seat
    // enforcement can never be enabled — hardcode the noop outcome instead
    // of inferring it from now-absent optional billing deps.
    return false;
  }

  private async assertChannelsBelongToConnection(
    transaction: Prisma.TransactionClient,
    workspaceId: string,
    connectionId: string,
    channelIds: string[],
  ): Promise<void> {
    const uniqueIds = [...new Set(channelIds)];
    const count = await transaction.inboundWebhookChannel.count({
      where: {
        workspaceId,
        connectionId,
        id: { in: uniqueIds },
      },
    });

    if (count !== uniqueIds.length || uniqueIds.length !== channelIds.length) {
      throw new BadRequestException(
        "Um ou mais canais não pertencem a esta conexão e workspace",
      );
    }
  }

  /**
   * A sales-platform callback (Payt, Braip) is not itself a WhatsApp channel. Its automation rule may
   * scope any channel of the workspace; the selected channels still scope
   * lookup and observation. Other providers keep the stricter connection
   * ownership check.
   */
  private async assertChannelsForProvider(
    transaction: Prisma.TransactionClient,
    workspaceId: string,
    connectionId: string,
    provider: string,
    channelIds: string[],
  ): Promise<void> {
    if (!isSalesPlatformProvider(provider)) {
      return this.assertChannelsBelongToConnection(
        transaction,
        workspaceId,
        connectionId,
        channelIds,
      );
    }

    const uniqueIds = [...new Set(channelIds)];
    const count = await transaction.inboundWebhookChannel.count({
      where: { workspaceId, id: { in: uniqueIds } },
    });
    if (count !== uniqueIds.length || uniqueIds.length !== channelIds.length) {
      throw new BadRequestException(
        "Um ou mais canais não pertencem a este workspace",
      );
    }
  }

  /**
   * Anchor of a new Webhook / n8n rule (porte do oneCodeAnchorConnection do
   * SaaS): a live WhatsApp connection of the workspace (production first,
   * then the oldest not paused). It only stores the deliveries and owns the
   * rule URL; each call lands on the lead's own number, on any connection.
   */
  private async webhookAnchorConnection(
    transaction: Prisma.TransactionClient,
    workspaceId: string,
  ) {
    // Only a connection that receives (a paused anchor would refuse every
    // call routed to the rule).
    const candidates = await transaction.inboundWebhookConnection.findMany({
      where: {
        workspaceId,
        removedAt: null,
        status: { in: ["observation", "production"] },
        provider: { in: [...WHATSAPP_CHANNEL_PROVIDERS] },
      },
      include: { parserRelease: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 100,
    });
    return (
      candidates.find((candidate) => candidate.status === "production") ??
      candidates[0] ??
      null
    );
  }

  /** Fase 6.8: ROI Chat purchase rule (its parser release names the provider). */
  private isRoichatPurchaseRule(rule: {
    conversionRule: { triggerType: string };
    parserRelease?: { provider: string } | null;
  }): boolean {
    return (
      rule.conversionRule.triggerType === "provider_automation" &&
      rule.parserRelease?.provider === "roichat"
    );
  }

  /**
   * GoHighLevel rule born on the opportunity reader (pipeline + stage): the
   * value comes from the opportunity (lead_value); the rule's own is only an
   * optional fallback and may be removed.
   */
  private isGhlOpportunityRule(rule: {
    conversionRule: { triggerType: string };
    parserRelease?: { provider: string; version: string } | null;
  }): boolean {
    return (
      rule.conversionRule.triggerType === "provider_automation" &&
      rule.parserRelease?.provider === "gohighlevel" &&
      rule.parserRelease.version === GOHIGHLEVEL_AUTOMATION_V2_PARSER_VERSION
    );
  }

  /** Sales-platform rule (Payt, Braip): its parser release names it. */
  private isPaytAutomationRule(rule: PersistedProviderRule): boolean {
    return this.salesPlatformOfRule(rule) !== null;
  }

  private salesPlatformOfRule(
    rule: PersistedProviderRule,
  ): SalesPlatformProviderDto | null {
    const provider = rule.parserRelease?.provider;
    return rule.conversionRule.triggerType === "provider_automation" &&
      isSalesPlatformProvider(provider)
      ? provider
      : null;
  }

  private messagePhraseConfig(input: {
    valueMode: MessagePhraseValueModeDto;
    exampleMessage: string | null;
  }): Prisma.InputJsonValue {
    return {
      kind: messagePhraseConfigKind,
      valueMode: input.valueMode,
      exampleMessage: input.exampleMessage,
    } satisfies MessagePhraseConfigDto;
  }

  private assertUpdateMatchesRule(
    current: PersistedProviderRule,
    input: ProviderConversionRuleUpdateInputDto,
  ): void {
    // The event catalog decides whether this rule may carry a value at all:
    // QualifiedLead, OrderShipped and friends never do.
    const eventName = conversionEventNameSchema.safeParse(
      current.conversionRule.eventName,
    );
    const isValuedRule =
      ["provider_automation", "message_phrase"].includes(
        current.conversionRule.triggerType,
      ) &&
      eventName.success &&
      conversionEventCarriesValue(eventName.data);
    const isMessagePhraseRule =
      current.conversionRule.triggerType === "message_phrase";
    // The message template is meaningful for every message rule, but the value
    // mode only exists where the event can carry a value.
    const isValuedMessageRule = isMessagePhraseRule && isValuedRule;
    const hasValueUpdate =
      input.defaultValueCents !== undefined ||
      input.defaultCurrency !== undefined ||
      input.defaultContentName !== undefined;

    if (hasValueUpdate && !isValuedRule) {
      throw new BadRequestException(
        "Valores padrão pertencem apenas a regras de compra/checkout com valor",
      );
    }
    if (input.exampleMessage !== undefined && !isMessagePhraseRule) {
      throw new BadRequestException(
        "O exemplo de mensagem pertence apenas a regras por mensagem",
      );
    }
    if (input.valueMode !== undefined && !isValuedMessageRule) {
      throw new BadRequestException(
        "O modo de valor pertence apenas a regras por mensagem com valor",
      );
    }
    if (
      input.productFilterCodes !== undefined &&
      !this.isPaytAutomationRule(current)
    ) {
      throw new BadRequestException(
        "Filtro de produto só existe para plataformas de venda",
      );
    }
    if (
      input.publicUrlDisabled !== undefined &&
      current.conversionRule.triggerType !== "provider_automation"
    ) {
      throw new BadRequestException(
        "Só regras com URL própria têm URL antiga para desativar",
      );
    }
    // Webhook / n8n: value source, all numbers; "valor recebido" keeps the
    // fixed value optional (fallback only).
    const webhook = assertWebhookUpdate(current, input);
    // Only extracted-value message rules may drop the average value: the value
    // then comes from the message itself.
    const nextValueMode = isValuedMessageRule
      ? (input.valueMode ??
        readMessagePhraseConfig(current.conversionRule.defaultItems).valueMode)
      : "fixed";
    if (
      isValuedRule &&
      input.defaultValueCents === null &&
      nextValueMode !== "message_extracted" &&
      // ROI Chat: the sale carries its value; the rule's is only a fallback.
      !this.isRoichatPurchaseRule(current) &&
      // GoHighLevel pipeline + stage: lead_value is the value; fixed is a fallback.
      !this.isGhlOpportunityRule(current) &&
      !webhook.valueOptional
    ) {
      throw new BadRequestException(
        "Regras com valor fixo precisam manter um valor positivo",
      );
    }
    if (
      isValuedMessageRule &&
      input.valueMode === "fixed" &&
      !(input.defaultValueCents ?? current.conversionRule.defaultValueCents)
    ) {
      throw new BadRequestException(
        "Informe o valor medio antes de voltar para o modo de valor fixo",
      );
    }
    if (
      input.catalog &&
      current.conversionRule.triggerType !== "structured_catalog"
    ) {
      throw new BadRequestException(
        "Catálogos pertencem apenas a regras de compra estruturada",
      );
    }
    const isMessageRule = ["message_phrase", "structured_catalog"].includes(
      current.conversionRule.triggerType,
    );
    if (
      (input.triggerPhrases !== undefined ||
        input.messageAuthorScope !== undefined) &&
      !isMessageRule
    ) {
      throw new BadRequestException(
        "Frases gatilho pertencem apenas a regras baseadas em mensagem",
      );
    }
    if (
      input.triggerLabels !== undefined &&
      providerRuleOrigin(current) !== "whatsapp_label"
    ) {
      throw new BadRequestException(
        "Etiquetas pertencem apenas a automação UAZAPI",
      );
    }
    if (
      input.mode === "production" &&
      (input.active === false || !current.conversionRule.active)
    ) {
      throw new ConflictException(
        "Ative a regra antes de promover para producao",
      );
    }
  }

  private assertUniqueCatalogVariants(input: {
    triggerType: string;
    catalog?: ProviderConversionCatalogInputDto;
  }): void {
    if (input.triggerType !== "structured_catalog" || !input.catalog) return;
    const keys = input.catalog.variants.map((variant) =>
      this.catalogVariantKey(variant.attributeValues),
    );

    if (new Set(keys).size !== keys.length) {
      throw new BadRequestException(
        "Cada combinacao de atributos do catalogo deve ser unica",
      );
    }
  }

  private async createCatalog(
    transaction: Prisma.TransactionClient,
    workspaceId: string,
    providerRuleId: string,
    catalog: ProviderConversionCatalogInputDto,
  ): Promise<void> {
    const created = await transaction.conversionCatalog.create({
      data: {
        workspaceId,
        providerRuleId,
        name: catalog.name,
        productName: catalog.productName,
        currency: catalog.currency,
      },
    });

    await transaction.conversionCatalogAttribute.createMany({
      data: catalog.attributes.map((attribute, index) => ({
        workspaceId,
        catalogId: created.id,
        position: index + 1,
        key: attribute.key,
        label: attribute.label,
      })),
    });
    await transaction.conversionCatalogVariant.createMany({
      data: catalog.variants.map((variant) => ({
        workspaceId,
        catalogId: created.id,
        normalizedKey: this.catalogVariantKey(variant.attributeValues),
        attributeValues: variant.attributeValues as Prisma.InputJsonValue,
        aliases: variant.aliases as Prisma.InputJsonValue,
        valueCents: variant.valueCents,
        contentName: variant.contentName ?? null,
      })),
    });
  }

  private async replaceCatalog(
    transaction: Prisma.TransactionClient,
    workspaceId: string,
    providerRuleId: string,
    catalog: ProviderConversionCatalogInputDto,
  ): Promise<void> {
    const current = await transaction.conversionCatalog.findFirst({
      where: { workspaceId, providerRuleId },
      select: { id: true },
    });

    if (!current) {
      await this.createCatalog(
        transaction,
        workspaceId,
        providerRuleId,
        catalog,
      );
      return;
    }

    await transaction.conversionCatalogVariant.deleteMany({
      where: { workspaceId, catalogId: current.id },
    });
    await transaction.conversionCatalogAttribute.deleteMany({
      where: { workspaceId, catalogId: current.id },
    });
    await transaction.conversionCatalog.update({
      where: { id: current.id },
      data: {
        name: catalog.name,
        productName: catalog.productName,
        currency: catalog.currency,
        active: true,
      },
    });
    await transaction.conversionCatalogAttribute.createMany({
      data: catalog.attributes.map((attribute, index) => ({
        workspaceId,
        catalogId: current.id,
        position: index + 1,
        key: attribute.key,
        label: attribute.label,
      })),
    });
    await transaction.conversionCatalogVariant.createMany({
      data: catalog.variants.map((variant) => ({
        workspaceId,
        catalogId: current.id,
        normalizedKey: this.catalogVariantKey(variant.attributeValues),
        attributeValues: variant.attributeValues as Prisma.InputJsonValue,
        aliases: variant.aliases as Prisma.InputJsonValue,
        valueCents: variant.valueCents,
        contentName: variant.contentName ?? null,
      })),
    });
  }

  private catalogAliasUpdates(
    current: NonNullable<PersistedProviderRule["catalog"]>,
    next: ProviderConversionCatalogInputDto,
  ): Array<{ id: string; aliases: string[][] }> | null {
    const currentDto = this.catalogToDto(current);
    if (
      currentDto.name !== next.name ||
      currentDto.productName !== next.productName ||
      currentDto.currency !== next.currency ||
      currentDto.attributes.length !== next.attributes.length ||
      currentDto.variants.length !== next.variants.length
    ) {
      return null;
    }

    const attributesUnchanged = currentDto.attributes.every(
      (attribute, index) =>
        attribute.key === next.attributes[index]?.key &&
        attribute.label === next.attributes[index]?.label,
    );
    if (!attributesUnchanged) return null;

    const currentByKey = new Map(
      currentDto.variants.map((variant) => [variant.normalizedKey, variant]),
    );
    const updates: Array<{ id: string; aliases: string[][] }> = [];

    for (const variant of next.variants) {
      const currentVariant = currentByKey.get(
        this.catalogVariantKey(variant.attributeValues),
      );
      if (
        !currentVariant ||
        currentVariant.valueCents !== variant.valueCents ||
        (currentVariant.contentName ?? null) !==
          (variant.contentName ?? null) ||
        !this.sameStrings(
          currentVariant.attributeValues,
          variant.attributeValues,
        )
      ) {
        return null;
      }

      if (!this.sameNestedStrings(currentVariant.aliases, variant.aliases)) {
        updates.push({ id: currentVariant.id, aliases: variant.aliases });
      }
    }

    return updates;
  }

  private sameStrings(current: string[], next: string[]): boolean {
    return (
      current.length === next.length &&
      current.every((value, index) => value === next[index])
    );
  }

  private sameNestedStrings(current: string[][], next: string[][]): boolean {
    return (
      current.length === next.length &&
      current.every((values, index) =>
        this.sameStrings(values, next[index] ?? []),
      )
    );
  }

  private catalogVariantKey(values: string[]): string {
    return values
      .map((value) => this.normalizeCatalogValue(value))
      .join("\u001f");
  }

  private normalizeCatalogValue(value: string): string {
    return value
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLocaleLowerCase("pt-BR")
      .replace(/\s+/g, " ");
  }

  private async requireRule(
    client: Pick<Prisma.TransactionClient, "providerConversionRuleConfig">,
    workspaceId: string,
    providerRuleId: string,
    options: { includeRemovedConnection?: boolean } = {},
  ): Promise<PersistedProviderRule> {
    const rule = await client.providerConversionRuleConfig.findFirst({
      where: {
        id: providerRuleId,
        workspaceId,
        removedAt: null,
        // Bound rules disappear with their connection; unbound rules belong
        // to the workspace. Deleting is the exception (#161): the list still
        // shows "Número removido" rules and they must be deletable.
        ...(options.includeRemovedConnection
          ? {}
          : {
              OR: [
                { connectionId: null },
                { connection: { is: { removedAt: null } } },
              ],
            }),
      },
      include: providerRuleInclude,
    });

    if (!rule) {
      throw new NotFoundException(ruleNotFoundMessage);
    }

    return rule;
  }

  private toDto(
    rule: PersistedProviderRule,
    scopeInfo?: ScopeInfo,
    pendingNumbers?: ProviderConversionRulePendingNumberDto[],
  ): ProviderConversionRuleDto {
    const scope = providerRuleScope(rule);
    const effective: ScopeInfo = scopeInfo ?? {
      effectiveChannelIds:
        scope === "specific_numbers" && rule.conversionRule.active
          ? rule.channels.map((channel) => channel.channelId)
          : [],
      overriddenChannelIds: [],
      overriddenBy: [],
      duplicatePhoneChannelIds: [],
      observationCanonicalChannels: [],
    };
    const messagePhrase =
      rule.conversionRule.triggerType === "message_phrase"
        ? readMessagePhraseConfig(rule.conversionRule.defaultItems)
        : { valueMode: "fixed" as const, exampleMessage: null };

    return {
      id: rule.id,
      workspaceId: rule.workspaceId,
      conversionRule: {
        id: rule.conversionRule.id,
        workspaceId: rule.conversionRule.workspaceId,
        name: rule.conversionRule.name,
        triggerType: rule.conversionRule.triggerType,
        triggerValue: rule.conversionRule.triggerValue,
        matchMode: rule.conversionRule.matchMode,
        eventName: rule.conversionRule
          .eventName as ProviderConversionRuleDto["conversionRule"]["eventName"],
        pixelId: rule.conversionRule.pixelId,
        defaultValueCents: rule.conversionRule.defaultValueCents,
        defaultCurrency: rule.conversionRule.defaultCurrency,
        defaultContentName: rule.conversionRule.defaultContentName,
        defaultItems: Array.isArray(rule.conversionRule.defaultItems)
          ? (rule.conversionRule
              .defaultItems as ProviderConversionRuleDto["conversionRule"]["defaultItems"])
          : null,
        active: rule.conversionRule.active,
        createdAt: rule.conversionRule.createdAt.toISOString(),
        updatedAt: rule.conversionRule.updatedAt.toISOString(),
      },
      connectionId: rule.connectionId,
      mode: rule.mode,
      parserReleaseId: rule.parserReleaseId,
      productionActivatedAt: rule.productionActivatedAt?.toISOString() ?? null,
      scope,
      origin: providerRuleOrigin(rule),
      channelIds: rule.channels.map((channel) => channel.channelId),
      effectiveChannelIds: effective.effectiveChannelIds,
      overriddenChannelIds: effective.overriddenChannelIds,
      overriddenBy: effective.overriddenBy,
      duplicatePhoneChannelIds: effective.duplicatePhoneChannelIds,
      observationCanonicalChannels: effective.observationCanonicalChannels,
      globalPrecedence: PROVIDER_RULE_GLOBAL_PRECEDENCE,
      unifiedIntoRuleId: rule.unifiedIntoProviderRuleId ?? null,
      numberRemoved: providerRuleNumberRemoved(rule),
      crossConnectionScope: rule.crossConnectionScope === true,
      ...(scope === "all_numbers"
        ? { pendingNumbers: pendingNumbers ?? [] }
        : {}),
      triggerPhrases: rule.messageTriggerPhrases,
      messageAuthorScope: rule.messageAuthorScope,
      valueMode: messagePhrase.valueMode,
      exampleMessage: messagePhrase.exampleMessage,
      // The parser release is stored with the rule, so this remains available
      // after a connection changes and does not require a new database column.
      automationSource:
        this.salesPlatformOfRule(rule) ??
        (this.isRoichatPurchaseRule(rule)
          ? "roichat"
          : webhookFamilyProviderOf(rule)),
      productFilterCodes: rule.productFilterCodes ?? [],
      ...(rule.parserRelease?.provider === "gohighlevel"
        ? {
            ghlOpportunityReader:
              rule.parserRelease.version ===
              GOHIGHLEVEL_AUTOMATION_V2_PARSER_VERSION,
          }
        : {}),
      ...(rule.ghlPipelineId && rule.ghlStageName
        ? {
            ghlStage: {
              pipelineId: rule.ghlPipelineId,
              pipelineName: rule.ghlPipelineName ?? rule.ghlPipelineId,
              stageId: rule.ghlStageId ?? rule.ghlStageName,
              stageName: rule.ghlStageName,
            },
          }
        : {}),
      ...(isWebhookRule(rule)
        ? {
            webhookValueSource: readWebhookValueSource(
              rule.conversionRule.defaultItems,
            ),
          }
        : {}),
      endpoint: rule.endpoint ? this.endpointToDto(rule.endpoint) : null,
      catalog: rule.catalog ? this.catalogToDto(rule.catalog) : null,
      lastExecution: rule.executions[0]
        ? {
            id: rule.executions[0].id,
            workspaceId: rule.executions[0].workspaceId,
            providerRuleId: rule.executions[0].providerRuleId,
            sourceDeliveryId: rule.executions[0].sourceDeliveryId,
            channelId: rule.executions[0].channelId,
            externalExecutionKey: rule.executions[0].externalExecutionKey,
            occurredAt: rule.executions[0].occurredAt.toISOString(),
            status: rule.executions[0].status,
            reasonCode: rule.executions[0].reasonCode,
            matchedCatalogVariantId: rule.executions[0].matchedCatalogVariantId,
            valueCents: rule.executions[0].valueCents,
            currency: rule.executions[0].currency,
            leadId: rule.executions[0].leadId,
            conversionEventLogId: rule.executions[0].conversionEventLogId,
            attemptCount: rule.executions[0].attemptCount,
            createdAt: rule.executions[0].createdAt.toISOString(),
            updatedAt: rule.executions[0].updatedAt.toISOString(),
          }
        : null,
      createdAt: rule.createdAt.toISOString(),
      updatedAt: rule.updatedAt.toISOString(),
    };
  }

  /**
   * nameOnly: the rule spans WhatsApp instances, where a label id only means
   * something inside its own instance. Matching then uses the label name.
   */
  private uazapiLabelsConfig(
    labels: Array<{ id: string; name: string }>,
    options: { nameOnly?: boolean } = {},
  ): Prisma.InputJsonValue {
    return {
      uazapiLabels: labels.map((label) => {
        const id = label.id.trim();
        const localId = id.includes(":") ? id.split(":").pop()! : id;
        return options.nameOnly
          ? { id, labelId: localId, matchKeys: [], name: label.name.trim() }
          : {
              id,
              labelId: localId,
              matchKeys: [...new Set([id, localId])],
              name: label.name.trim(),
            };
      }),
    } as Prisma.InputJsonValue;
  }

  private storedLabelNames(
    value: Prisma.JsonValue | null,
  ): Array<{ id: string; name: string }> {
    const raw =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>).uazapiLabels
        : null;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const label = item as Record<string, unknown>;
      const name = typeof label.name === "string" ? label.name.trim() : "";
      const id = typeof label.id === "string" ? label.id.trim() : name;
      return name ? [{ id: id || name, name }] : [];
    });
  }

  private endpointToDto(
    endpoint: PersistedProviderRule["endpoint"] extends infer T
      ? NonNullable<T>
      : never,
  ): ProviderConversionEndpointDto {
    return {
      id: endpoint.id,
      workspaceId: endpoint.workspaceId,
      providerRuleId: endpoint.providerRuleId,
      secretVersion: endpoint.secretVersion,
      lastDeliveryAt: endpoint.lastDeliveryAt?.toISOString() ?? null,
      lastSuccessfulParseAt:
        endpoint.lastSuccessfulParseAt?.toISOString() ?? null,
      rotatedAt: endpoint.rotatedAt?.toISOString() ?? null,
      removedAt: endpoint.removedAt?.toISOString() ?? null,
      publicUrlDisabledAt: endpoint.publicUrlDisabledAt?.toISOString() ?? null,
      createdAt: endpoint.createdAt.toISOString(),
      updatedAt: endpoint.updatedAt.toISOString(),
    };
  }

  private catalogToDto(
    catalog: NonNullable<PersistedProviderRule["catalog"]>,
  ): ProviderConversionCatalogDto {
    return {
      id: catalog.id,
      name: catalog.name,
      productName: catalog.productName,
      currency: catalog.currency,
      active: catalog.active,
      attributes: catalog.attributes.map((attribute) => ({
        id: attribute.id,
        position: attribute.position,
        key: attribute.key,
        label: attribute.label,
      })),
      variants: catalog.variants.map((variant) => ({
        id: variant.id,
        normalizedKey: variant.normalizedKey,
        attributeValues: this.toStringArray(variant.attributeValues),
        aliases: this.toNestedStringArray(variant.aliases),
        valueCents: variant.valueCents,
        contentName: variant.contentName,
        active: variant.active,
      })),
    };
  }

  private toStringArray(value: Prisma.JsonValue): string[] {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  }

  private toNestedStringArray(value: Prisma.JsonValue | null): string[][] {
    if (!Array.isArray(value)) return [];
    return value.map((items) => this.toStringArray(items));
  }

  private generateSecret(): string {
    return randomBytes(32).toString("base64url");
  }

  private hashSecret(secret: string): string {
    return createHash("sha256").update(secret, "utf8").digest("hex");
  }

  private buildWebhookUrl(
    apiPublicUrl: string,
    endpointId: string,
    secret: string,
  ): string {
    const url = new URL(
      `/webhooks/inbound/conversions/${encodeURIComponent(endpointId)}`,
      apiPublicUrl,
    );
    url.searchParams.set("token", secret);
    return url.toString();
  }

  private auditSummary(rule: PersistedProviderRule): Prisma.InputJsonObject {
    return {
      eventName: rule.conversionRule.eventName,
      triggerType: rule.conversionRule.triggerType,
      connectionId: rule.connectionId,
      scope: providerRuleScope(rule),
      crossConnectionScope: rule.crossConnectionScope === true,
      channelCount: rule.channels.length,
      mode: rule.mode,
      active: rule.conversionRule.active,
      endpointSecretVersion: rule.endpoint?.secretVersion ?? null,
      catalogVariantCount: rule.catalog?.variants.length ?? 0,
    };
  }

  private async createAudit(
    transaction: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      actorUserId: string;
      action: string;
      targetId: string;
      resultStatus: string;
      afterSummary: Prisma.InputJsonObject;
    },
  ): Promise<void> {
    await transaction.auditLog.create({
      data: {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        actorType: "user",
        action: input.action,
        targetType: "ProviderConversionRuleConfig",
        targetId: input.targetId,
        reason: null,
        sourceIp: null,
        resultStatus: input.resultStatus,
        beforeSummary: undefined,
        afterSummary: input.afterSummary,
      },
    });
  }
}
