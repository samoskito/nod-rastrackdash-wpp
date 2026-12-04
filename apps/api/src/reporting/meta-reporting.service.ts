import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type {
  AdReportOverviewDto,
  AdReportRowDto,
  AdSetReportOverviewDto,
  AdSetReportRowDto,
  CampaignOptionsResponseDto,
  CampaignReportRowDto,
  ConversionAuditDeliveryStateDto,
  ConversionAuditEventDetailDto,
  ConversionAuditEventDto,
  ConversionAuditOverviewDto,
  ConversionAuditSourceDto,
  ConversionEventCustomDataDto,
  ConversionEventLogStatusDto,
  FunnelStageConfigurationDto,
  MetaBudgetUpdateInputDto,
  MetaEntityMutationResultDto,
  MetaEntityStatusUpdateInputDto,
  MetaStructureReportDto,
  ReportDailyComparisonPointDto,
  MetaSyncCoverageDto,
  ReportOverviewDto,
  ReportPaginationDto,
  ReportSortDto,
  ReportTotalsDto,
} from "@wpptrack/shared";
import {
  DEFAULT_CURRENCY_CODE,
  effectiveAccountCurrency,
  type CurrencyCode,
  type ReportCurrencyGroupDto,
  type UnconvertedRevenueDto,
} from "@wpptrack/shared";
import {
  ExchangeRateService,
  ExchangeRateTable,
  type ExchangeRateRequest,
} from "../currency/exchange-rate.service";
import { loadWorkspaceConversionCurrency } from "../currency/workspace-currency";
import {
  buildCurrencyBreakdown,
  convertEventValues,
  exchangeRateRequests,
  reportCurrencies,
  rowExchangeRateFields,
  type AttributionCurrencyResolver,
  type CurrencyBreakdown,
  type CurrencyConvertedEvent,
  type CurrencyEntity,
} from "./reporting-currency";
import { PrismaService } from "../common/prisma/prisma.service";
import { isSupportedConversionEventName } from "../conversion-events/conversion-event-registry";
import {
  BLOCKED_CONVERSION_RETRY_LIMIT,
  canRetryConversionEvent,
  canRetryFixableMetaRejectionConversionEvent,
  fixableMetaRejectionCandidateWhere,
  hasPinnedCtwaDestination,
  isFixableMetaRejectionResponse,
  REJECTED_RETRY_CANDIDATE_LIMIT,
  retryableMetaAuthFailureConversionEventWhere,
  retryBlockedConversionEventWhere,
} from "../conversion-events/conversion-event-retry";
import {
  conversionEventRejectionText,
  safeMetaDestinationReason,
} from "../conversion-events/meta-capi-rejection";
import { buildMetaCapiPayload } from "../conversion-events/meta-capi-payload.builder";
import { FunnelConfigurationService } from "../conversion-rules/funnel-configuration.service";
import { InboundWebhookChannelRoutesService } from "../inbound-webhooks/inbound-webhook-channel-routes.service";
import {
  dateRangeInTimezone,
  dateInTimezone,
} from "../external-data/external-event-policy";
import {
  MetaAdapter,
  type MetaAdAsset,
  type MetaAdDailyInsight,
  type MetaAdInsight,
  type MetaAdSetAsset,
  type MetaAdSetDailyInsight,
  type MetaAdSetInsight,
  type MetaCampaignAsset,
  type MetaCampaignDailyInsight,
  type MetaCampaignInsight,
  type MetaPreviewEnrichmentStats,
  type MetaAdInsightRow,
  type MetaInsightReadMode,
} from "../integrations/meta/meta.adapter";
import {
  aggregateAdDailyInsightRows,
  aggregateAdInsightRows,
  compareInsightTotals,
  metaInsightsLevelMode,
} from "./meta-insights-aggregation";
import { evaluateMetaPreviewUrlFreshness } from "../integrations/meta/meta-preview-url-freshness";
import { MetaAdDestinationRoutingService } from "../integrations/meta/meta-ad-destination-routing.service";
import { liveHttpUrl } from "../integrations/meta/meta-cdn-url";
import { MetaCreativeThumbnailService } from "../integrations/meta/meta-creative-thumbnail.service";
import {
  META_PERMISSION_MESSAGE,
  META_RATE_LIMIT_MESSAGE,
  META_RECONNECT_MESSAGE,
  MetaCredentialInvalidError,
  type MetaCredentialFatalScope,
  isMetaRateLimitError,
  metaCredentialFatalScope,
  metaGraphErrorDetail,
  metaGraphFailureText,
  metaGraphProviderErrorCode,
  sanitizedMetaGraphReason,
} from "../integrations/meta/meta-graph-error";
import {
  META_ERROR_DETAIL_CLEAR,
  blockMetaReportingSync,
} from "../integrations/meta/meta-reporting-sync-block";
import type { MetaGraphErrorDetailDto } from "@wpptrack/shared";
import { MetaTokenEncryptionService } from "../integrations/meta/meta-token-encryption.service";
import { MetaConnectionResolverService } from "../integrations/meta/meta-connection-resolver.service";
import {
  WhatsappCampaignClassifierService,
  type WhatsappClassification,
} from "./whatsapp-campaign-classifier.service";
import { RUNTIME_ENV, type RuntimeEnv } from "../common/runtime/runtime.module";
import { leadSubmittedRuleOverrideEnabled } from "../config/lead-submitted-rule-override-flag";
import {
  applyDeferredLeadNovoTiming,
  chunked,
  isRuleOriginatedTrigger,
  leadFirstContactBeforeWhere,
  leadFirstContactInRangeWhere,
  loadLeadIdsByPhoneHash,
  paidLeadSubmittedWhereFor,
  resolveRuleOverrideReportMode,
  phoneHashesWithoutLeadId,
  withFirstContactAttribution,
  type LeadPeriodRange,
} from "../leads/lead-cohort";
import {
  ReportingMetricsEngine,
  type ReportingMetricEvent,
  type ReportingMetricLead,
  type ReportingMetricScope,
} from "./reporting-metrics.engine";
import { readManualSourcePayload } from "../leads/manual-conversion-payload";
import { dedupeLocalManualLifetimeEvents } from "./manual-conversion-report-dedupe";
import {
  sortReportRowsByCurrency,
  type SortableReportRow,
} from "./report-row-sort";
import { buildMetaSyncCoverage, type MetaCoverageAccount } from "./meta-sync-coverage";

export type MetaStructureSyncInput = {
  workspaceId: string;
  businessConnectionId?: string | null;
  reportingAccountId?: string | null;
  since: string;
  until: string;
  /**
   * Incremental auto-sync: entity totals cover [totalsSince, until] while
   * daily rows are refreshed only for [since, until].
   */
  totalsSince?: string | null;
};

export type MetaStructureSyncResult = {
  workspaceId: string;
  accountsSynced: number;
  accountsFailed: number;
  campaignsSynced: number;
  adSetsSynced: number;
  adsSynced: number;
};

export type ReportCsvResult = {
  filename: string;
  content: string;
};

type WhatsappClassificationFilter =
  "whatsapp" | "needs_review" | "excluded" | "all";
type ReportNameScope = "campaign" | "adset" | "ad";
type ReportStatusFilter = "all" | "active" | "paused";
type ReportDeliveryFilter = "all" | "had_delivery";

type ReportFilterInput = {
  businessId?: string;
  adAccountId?: string;
  /** Several ad accounts (Visão Geral / Relatórios filter). */
  adAccountIds?: string[];
  campaignId?: string;
  campaignIds?: string[];
  adSetId?: string;
  adId?: string;
  nameScope?: ReportNameScope;
  nameContains?: string;
  status?: ReportStatusFilter;
  delivery?: ReportDeliveryFilter;
  selectedEntityIds?: string[];
  whatsappClassification?: WhatsappClassificationFilter;
  whatsappInstanceId?: string;
  page?: number;
  pageSize?: number;
  sort?: ReportSortDto;
};

type ReportMetricScopeFilter = {
  campaignIds?: string[];
  adSetIds?: string[];
  adIds?: string[];
};

type PaginatedRecords<T> = {
  items: T[];
  pagination?: ReportPaginationDto;
};

type StringFilter = string | { in: string[] };

type MetaSnapshotWhere = {
  workspaceId: string;
  businessId?: StringFilter;
  adAccountId?: StringFilter;
  campaignId?: StringFilter;
  adSetId?: StringFilter;
  adId?: StringFilter;
  whatsappClassification?:
    WhatsappClassification | { in: WhatsappClassification[] };
};

type ReportCurrencyContext = {
  accountCurrency(adAccountId: string | null | undefined): CurrencyCode;
  attributionCurrency: AttributionCurrencyResolver;
  /** Effective currencies of the active accounts in the filter scope. */
  scopeCurrencies: CurrencyCode[];
};

type MetaHierarchyScope = {
  where: Omit<MetaSnapshotWhere, "whatsappClassification">;
  accountCurrencies: Map<string, CurrencyCode>;
};

type MetaIntegrationRecord = {
  workspaceId: string;
  encryptedAccessToken: string;
  tokenIv: string;
  tokenTag: string;
  selectedAdAccountId: string | null;
};

type LegacyRouteShadowParity = {
  comparisonStatus: "matched" | "mismatch" | "unavailable";
  credentialFingerprintMatch: boolean | null;
  adAccountMatch: boolean | null;
  pixelMatch: null;
  pageMatch: null;
  parity: boolean;
};

type MetaReportingAccountRecord = {
  id: string;
  workspaceId: string;
  businessId: string;
  businessName: string;
  adAccountId: string;
  adAccountName: string;
  active: boolean;
  reportingSyncBlockedAt?: Date | null;
  syncError?: string | null;
};

/** How long a /me liveness verdict is reused per token fingerprint. */
const TOKEN_PROBE_CACHE_TTL_MS = 10 * 60_000;

/**
 * Media previously saved for one workspace + reporting account, keyed by
 * creative id so it is only ever applied to the same creative.
 */
type SavedAdMedia = {
  /**
   * Any saved preview of the creative, reused without asking Graph again.
   * The fbcdn `oe` expiry hint is only used to prefer the freshest of several
   * saved URLs, never to force a refetch (Graph calls count against the
   * shared app-level rate limit).
   */
  reusablePreviewUrls: Map<string, string>;
  /** Any saved preview, used only when enrichment of that creative failed. */
  previewByCreative: Map<string, string>;
  thumbnailByCreative: Map<string, string>;
  /**
   * Creatives that recently came back from Graph without a usable preview
   * (absent or failed). They are not requested again until the TTL expires.
   */
  skipPreviewCreativeIds: Set<string>;
  /**
   * Persisted marker (MetaAd.previewMissUntil): epoch ms until which the
   * creative is not requested again. Survives restarts and deploys.
   */
  previewMissUntilByCreative: Map<string, number>;
};

/**
 * How long a creative that came back failed (Graph error) is not requested
 * again. Persisted in MetaAd.previewMissUntil (and mirrored in memory).
 */
export const META_PREVIEW_MISS_TTL_MS = 24 * 60 * 60 * 1000;
/** Creative read fine but has no media: Meta rarely changes that. */
export const META_PREVIEW_ABSENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type AdMediaResolutionCounters = {
  preservedAfterFailure: number;
  thumbnailsPreserved: number;
};

type ExistingClassificationRecord = {
  classificationOverride?: WhatsappClassification | null;
  whatsappClassification?: WhatsappClassification | null;
};

type MetaCampaignRecord = {
  campaignId: string;
  name: string;
  status: string | null;
  effectiveStatus?: string | null;
  objective?: string | null;
  dailyBudgetCents?: number | null;
  lifetimeBudgetCents?: number | null;
  businessId?: string | null;
  adAccountId?: string | null;
  whatsappClassification?: WhatsappClassification;
  spendCents: number;
  metaConversationsStarted: number;
};

type MetaCampaignDailyInsightRecord = {
  campaignId: string;
  localDate: string;
  spendCents: number;
  metaConversationsStarted: number;
};

type MetaAdSetDailyInsightRecord = {
  adSetId: string;
  localDate: string;
  spendCents: number;
  metaConversationsStarted: number;
};

type MetaAdDailyInsightRecord = {
  adId: string;
  localDate: string;
  spendCents: number;
  metaConversationsStarted: number;
};

type MetaAdSetRecord = {
  adSetId: string;
  campaignId: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  destinationType?: string | null;
  dailyBudgetCents?: number | null;
  lifetimeBudgetCents?: number | null;
  businessId?: string | null;
  adAccountId?: string | null;
  whatsappClassification?: WhatsappClassification;
  spendCents: number;
  metaConversationsStarted: number;
};

type MetaAdRecord = {
  adId: string;
  adSetId: string;
  campaignId: string;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  destinationType?: string | null;
  callToActionType?: string | null;
  creativeId?: string | null;
  thumbnailUrl?: string | null;
  previewUrl?: string | null;
  businessId?: string | null;
  adAccountId?: string | null;
  whatsappClassification?: WhatsappClassification;
  spendCents: number;
  metaConversationsStarted: number;
};

type ConversionEventRecord = ReportingMetricEvent;

type ConversionAuditFilters = {
  workspaceId: string;
  since?: string;
  until?: string;
  eventName?: string;
  deliveryState?: ConversionAuditDeliveryStateDto;
  source?: ConversionAuditSourceDto;
};

/**
 * Sender statuses outside conversionEventLogStatusSchema (CTWA/manual
 * dispatch fence): always shown in Portuguese on Eventos Meta.
 */
const SENDER_STATUS_TEXT: Record<string, { label: string; detail: string }> = {
  dispatching: {
    label: "Enviando",
    detail: "Envio à Meta em andamento",
  },
  delivery_unknown: {
    label: "Envio não confirmado",
    detail:
      "Não foi possível confirmar se a Meta recebeu; sem reenvio automático",
  },
};

type ConversionAuditEventRecord = {
  id: string;
  eventName: string;
  leadId: string | null;
  phoneHash: string | null;
  sourceTrigger: string;
  campaignId: string | null;
  adSetId: string | null;
  adId: string | null;
  ctwaClid: string | null;
  pixelId: string | null;
  pageId: string | null;
  eventOccurredAt: Date;
  sentAt: Date | null;
  status: ConversionEventLogStatusDto;
  providerResponseSummary: unknown;
  errorCode: string | null;
  errorMessage: string | null;
  valueCents: number | null;
  valueSource: "actual" | "configured_average" | "manual" | null;
  /** ready_to_send stuck > 10 min is retryable (7ac17df7). */
  createdAt?: Date | null;
  /** Read for manual conversions ("Manual por <usuário>"). */
  sourcePayload?: unknown;
};

type ConversionAuditEventDetailRecord = ConversionAuditEventRecord & {
  workspaceId: string | null;
  eventId: string | null;
  dedupeKey: string | null;
  sourceEventId: string | null;
  sourcePayload: unknown;
  providerRequestPayload: unknown;
  customData: unknown;
  currency: string | null;
  contentName: string | null;
};

type ConversionAuditContext = {
  leadsById: Map<string, ConversionAuditLeadRecord>;
  leadsByPhoneHash: Map<string, ConversionAuditLeadRecord>;
  campaigns: Map<string, ConversionAuditCampaignRecord>;
  adSets: Map<string, ConversionAuditAdSetRecord>;
  ads: Map<string, ConversionAuditAdRecord>;
};

type ConversionAuditLeadRecord = {
  id: string;
  name: string | null;
  phoneDisplay: string | null;
  phoneHash: string;
};

type ConversionAuditNamedRecord = {
  name: string;
};

type ConversionAuditCampaignRecord = ConversionAuditNamedRecord & {
  campaignId: string;
};

type ConversionAuditAdSetRecord = ConversionAuditNamedRecord & {
  adSetId: string;
};

type ConversionAuditAdRecord = ConversionAuditNamedRecord & {
  adId: string;
};

type LeadRecord = ReportingMetricLead;

type ReportRowMetrics = Omit<
  CampaignReportRowDto,
  | "id"
  | "name"
  | "status"
  | "businessId"
  | "businessName"
  | "adAccountId"
  | "adAccountName"
  | "whatsappClassification"
>;

type LeadEvidenceMaps = {
  campaigns: Set<string>;
  adSets: Set<string>;
  ads: Set<string>;
};

type WhatsappInstanceRecord = {
  id: string;
  name: string;
};

type CampaignInstanceLeadGroup = {
  campaignId: string | null;
  whatsappInstanceId: string | null;
  _count: { _all: number };
};

type CampaignInstanceLead = {
  instanceId: string;
  instanceName: string;
  leads: number;
};

type CampaignInstanceLeadsResult = {
  leads: CampaignInstanceLead[];
  instanceIdsWithLeads: Set<string | null>;
};

type CampaignMetricOverride = {
  spendCents: number;
  metaConversationsStarted: number;
  adSetIds: Set<string>;
  adIds: Set<string>;
};

type EntityMetricOverride = Pick<
  CampaignMetricOverride,
  "spendCents" | "metaConversationsStarted"
>;

type WhatsappOverrideLevel = "campaign" | "adset" | "ad";
type WhatsappManualOverride = "manual_include" | "manual_exclude";
type WhatsappOverrideUpdateData = {
  classificationOverride: WhatsappManualOverride | null;
  whatsappClassification: WhatsappClassification;
  classificationSource: string;
};

@Injectable()
export class MetaReportingService {
  private readonly logger = new Logger(MetaReportingService.name);
  private readonly tokenProbeCache = new Map<
    string,
    { dead: boolean; expiresAt: number }
  >();
  /** `${workspaceId}|${businessId}|${adAccountId}|${creativeId}` -> expiry ms */
  private readonly previewMissUntil = new Map<string, number>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly encryption: MetaTokenEncryptionService,
    private readonly metaAdapter: MetaAdapter,
    private readonly adDestinationRouting: MetaAdDestinationRoutingService,
    private readonly whatsappClassifier: WhatsappCampaignClassifierService,
    private readonly metricsEngine: ReportingMetricsEngine,
    private readonly funnelConfiguration: FunnelConfigurationService,
    @Optional()
    private readonly connectionResolver?: MetaConnectionResolverService,
    @Optional()
    private readonly inboundRoutes?: InboundWebhookChannelRoutesService,
    @Optional()
    @Inject(ExchangeRateService)
    private readonly exchangeRates?: ExchangeRateService,
    @Optional()
    @Inject(RUNTIME_ENV)
    private readonly env?: RuntimeEnv,
    @Optional()
    @Inject(MetaCreativeThumbnailService)
    private readonly creativeThumbnails?: MetaCreativeThumbnailService,
  ) {}

  async syncWorkspaceMetaStructure(
    input: MetaStructureSyncInput,
  ): Promise<MetaStructureSyncResult> {
    const startedAt = new Date();
    const normalizedJob = Boolean(
      input.businessConnectionId || input.reportingAccountId,
    );

    if (
      normalizedJob &&
      (!input.businessConnectionId || !input.reportingAccountId)
    ) {
      throw new BadRequestException(
        "A sincronização manual exige conta e conexão Meta",
      );
    }

    let accessToken: string;
    let accounts: MetaReportingAccountRecord[];
    let legacyShadowParity: LegacyRouteShadowParity | null = null;
    let credentialId: string | null = null;

    if (normalizedJob) {
      if (!this.connectionResolver) {
        throw new NotFoundException("Roteamento Meta indisponível");
      }

      const route = await this.connectionResolver.resolveReportingRoute({
        workspaceId: input.workspaceId,
        businessConnectionId: input.businessConnectionId,
        reportingAccountId: input.reportingAccountId,
      });
      const account = (await this.prisma.metaReportingAccount.findFirst({
        where: {
          id: route.reportingAccountId,
          workspaceId: input.workspaceId,
          businessConnectionId: route.businessConnectionId,
          active: true,
        },
      })) as MetaReportingAccountRecord | null;

      if (!account) {
        throw new NotFoundException("Conta Meta ativa não encontrada");
      }

      if (account.reportingSyncBlockedAt) {
        // Reporting-only breaker: no Meta calls until revalidation.
        throw new MetaCredentialInvalidError(
          account.syncError ?? META_RECONNECT_MESSAGE,
          "reporting_sync_blocked",
        );
      }

      accessToken = route.accessToken;
      credentialId = route.credentialId;
      accounts = [account];
    } else {
      // Existing OAuth workspaces stay on the original token and account path.
      const connection = await this.getConnection(input.workspaceId);
      accessToken = this.encryption.decrypt({
        encryptedAccessToken: connection.encryptedAccessToken,
        tokenIv: connection.tokenIv,
        tokenTag: connection.tokenTag,
      });
      accounts = (await this.prisma.metaReportingAccount.findMany({
        where: { workspaceId: input.workspaceId, active: true },
      })) as MetaReportingAccountRecord[];
      legacyShadowParity = await this.compareLegacyReportingProjection({
        workspaceId: input.workspaceId,
        accessToken,
        selectedAdAccountId: connection.selectedAdAccountId,
        accounts,
      });
      const runnable = accounts.filter(
        (account) => !account.reportingSyncBlockedAt,
      );

      if (accounts.length > 0 && runnable.length === 0) {
        throw new MetaCredentialInvalidError(
          accounts[0].syncError ?? META_RECONNECT_MESSAGE,
          "reporting_sync_blocked",
        );
      }

      accounts = runnable;
    }

    if (accounts.length === 0) {
      throw new NotFoundException("Nenhuma conta Meta ativa para relatórios");
    }

    const result: MetaStructureSyncResult = {
      workspaceId: input.workspaceId,
      accountsSynced: 0,
      accountsFailed: 0,
      campaignsSynced: 0,
      adSetsSynced: 0,
      adsSynced: 0,
    };

    // Reporting-only breaker state; never credential/connection status.
    let deadToken: { error: unknown } | null = null;
    const blockedAccounts: Array<{
      id: string;
      error: unknown;
      scope: MetaCredentialFatalScope;
    }> = [];
    const processedAccountIds = new Set<string>();
    // Real Meta errors per account, for the IntegrationLog (no token).
    const accountErrors: Array<
      MetaGraphErrorDetailDto & { adAccountId: string | null }
    > = [];

    for (const account of accounts) {
      if (deadToken) {
        // Confirmed dead token: do not spend calls on the remaining accounts.
        break;
      }

      processedAccountIds.add(account.id);

      try {
        await this.prisma.metaReportingAccount.update({
          where: { id: account.id },
          data: {
            syncStatus: "syncing",
            syncError: null,
          },
        });

        const accountResult = await this.syncReportingAccount({
          workspaceId: input.workspaceId,
          accessToken,
          account,
          since: input.since,
          until: input.until,
          totalsSince: input.totalsSince ?? undefined,
          insightReadMode: normalizedJob ? "manual" : "legacy",
        });

        await this.prisma.metaReportingAccount.update({
          where: { id: account.id },
          data: {
            // Parked during this run: keep the "error"/reconnect state that
            // blockMetaReportingSync wrote instead of showing "synced".
            ...(accountResult.reportingBlocked
              ? {}
              : {
                  syncStatus: "synced",
                  syncError: null,
                  syncErrorDetail: META_ERROR_DETAIL_CLEAR,
                }),
            lastSyncedAt: new Date(),
            lastSyncSince: input.since,
            lastSyncUntil: input.until,
          },
        });

        if (input.businessConnectionId) {
          await this.prisma.metaBusinessConnection.updateMany({
            where: {
              id: input.businessConnectionId,
              workspaceId: input.workspaceId,
            },
            data: {
              lastSyncedAt: new Date(),
              validationError: null,
            },
          });
        }

        result.accountsSynced += 1;
        result.campaignsSynced += accountResult.campaignsSynced;
        result.adSetsSynced += accountResult.adSetsSynced;
        result.adsSynced += accountResult.adsSynced;
      } catch (error) {
        result.accountsFailed += 1;
        const detail = metaGraphErrorDetail(error);

        if (detail) {
          accountErrors.push({ ...detail, adAccountId: account.adAccountId });
        }

        if (isMetaRateLimitError(error)) {
          // Yield the whole job: the processor delays it instead of retrying.
          await this.prisma.metaReportingAccount.update({
            where: { id: account.id },
            data: {
              syncStatus: "pending",
              syncError: META_RATE_LIMIT_MESSAGE,
              ...(detail
                ? { syncErrorDetail: detail as Prisma.InputJsonValue }
                : {}),
            },
          });

          // nod: accounts already found dead/without permission in this run
          // stay blocked (otherwise the delayed job would call Meta again).
          if (blockedAccounts.length > 0) {
            await this.blockReportingSync({
              workspaceId: input.workspaceId,
              normalizedJob,
              credentialId,
              deadToken: Boolean(deadToken),
              blockedAccounts,
            });
          }

          throw error;
        }

        const fatalScope = metaCredentialFatalScope(error);

        if (fatalScope) {
          blockedAccounts.push({ id: account.id, error, scope: fatalScope });

          // 190/102 only escalate to every account of the token after a
          // cheap, cached /me probe confirms the token is really dead.
          if (
            fatalScope === "credential" &&
            (await this.isAccessTokenConfirmedDead(accessToken))
          ) {
            deadToken = { error };
          }
        }

        await this.prisma.metaReportingAccount.update({
          where: { id: account.id },
          data: {
            syncStatus: "error",
            // pt-BR text from the real Meta error (subcode-aware), instead of
            // the raw "Invalid parameter".
            syncError: metaGraphFailureText(
              detail,
              fatalScope
                ? this.credentialFailureMessage(fatalScope)
                : this.errorMessage(error),
            ),
            ...(detail
              ? { syncErrorDetail: detail as Prisma.InputJsonValue }
              : {}),
          },
        });
      }
    }

    if (blockedAccounts.length > 0) {
      const first = deadToken ?? blockedAccounts[0];
      const reason = sanitizedMetaGraphReason(first.error);
      const skippedAccounts = accounts.filter(
        (account) => !processedAccountIds.has(account.id),
      );

      await this.blockReportingSync({
        workspaceId: input.workspaceId,
        normalizedJob,
        credentialId,
        deadToken: Boolean(deadToken),
        blockedAccounts,
      });
      result.accountsFailed += skippedAccounts.length;

      this.logger.warn(
        `META_REPORTING_SYNC_BLOCKED workspace=${input.workspaceId} accounts=${blockedAccounts.length} tokenWide=${Boolean(deadToken)} ${reason}`,
      );

      if (result.accountsSynced === 0) {
        const error = new MetaCredentialInvalidError(
          metaGraphFailureText(
            metaGraphErrorDetail(first.error),
            this.credentialFailureMessage(
              deadToken ? "credential" : blockedAccounts[0].scope,
            ),
          ),
          reason,
        );
        await this.recordMetaReportingSyncDiagnostics({
          input,
          startedAt,
          result,
          error,
          legacyShadowParity,
          accountErrors,
        });
        throw error;
      }
    }

    if (result.accountsSynced === 0 && result.accountsFailed > 0) {
      const error = new Error("Todas as contas Meta falharam na sincronização");
      await this.recordMetaReportingSyncDiagnostics({
        input,
        startedAt,
        result,
        error,
        legacyShadowParity,
        accountErrors,
      });
      throw error;
    }

    if (result.accountsSynced > 0 && this.inboundRoutes) {
      try {
        await this.inboundRoutes.reevaluateWorkspaceOpenEvents(
          input.workspaceId,
        );
      } catch (error) {
        this.logger.warn(
          `Meta sync completed, but inbound routes could not be reevaluated: ${this.errorMessage(error)}`,
        );
      }
    }

    await this.recordMetaReportingSyncDiagnostics({
      input,
      startedAt,
      result,
      legacyShadowParity,
      accountErrors,
    });

    return result;
  }

  private async syncReportingAccount(input: {
    workspaceId: string;
    accessToken: string;
    account: MetaReportingAccountRecord;
    since: string;
    until: string;
    totalsSince?: string;
    insightReadMode: "legacy" | "manual";
  }): Promise<{
    campaignsSynced: number;
    adSetsSynced: number;
    adsSynced: number;
    /** The account was parked during this run (dead token confirmed). */
    reportingBlocked?: boolean;
  }> {
    const adAccountId = input.account.adAccountId;
    const {
      campaigns,
      adSets,
      adListing,
      campaignInsights,
      adSetInsights,
      adInsights,
      campaignDailyInsights,
      adSetDailyInsights,
      adDailyInsights,
      dailySince,
    } = await this.fetchAccountInsights({
      accessToken: input.accessToken,
      adAccountId,
      since: input.since,
      until: input.until,
      totalsSince: this.effectiveTotalsSince(input.totalsSince, input.since),
      readMode: input.insightReadMode,
      workspaceId: input.workspaceId,
      account: input.account,
    });
    const { ads, previewStats, savedMedia } = adListing;
    const mediaCounters: AdMediaResolutionCounters = {
      preservedAfterFailure: 0,
      thumbnailsPreserved: 0,
    };
    const mediaByAdId = new Map(
      ads.map((ad) => [
        ad.id,
        this.resolveAdMedia(ad, savedMedia, mediaCounters, Date.now()),
      ]),
    );
    this.logPreviewEnrichment({
      workspaceId: input.workspaceId,
      reportingAccountId: input.account.id,
      adCount: ads.length,
      stats: previewStats,
      savedMedia,
      counters: mediaCounters,
    });
    const insightByCampaign = new Map(
      campaignInsights.map((item) => [item.campaignId, item]),
    );
    const insightByAdSet = new Map(
      adSetInsights.map((item) => [item.adSetId, item]),
    );
    const insightByAd = new Map(adInsights.map((item) => [item.adId, item]));
    const adSetById = new Map(adSets.map((adSet) => [adSet.id, adSet]));
    const [existingCampaigns, existingAdSets, existingAds] = await Promise.all([
      this.prisma.metaCampaign.findMany({
        where: {
          workspaceId: input.workspaceId,
          campaignId: { in: campaigns.map((campaign) => campaign.id) },
        },
        select: {
          campaignId: true,
          classificationOverride: true,
          whatsappClassification: true,
        },
      }) as Promise<
        Array<ExistingClassificationRecord & { campaignId: string }>
      >,
      this.prisma.metaAdSet.findMany({
        where: {
          workspaceId: input.workspaceId,
          adSetId: { in: adSets.map((adSet) => adSet.id) },
        },
        select: {
          adSetId: true,
          classificationOverride: true,
          whatsappClassification: true,
        },
      }) as Promise<Array<ExistingClassificationRecord & { adSetId: string }>>,
      this.prisma.metaAd.findMany({
        where: {
          workspaceId: input.workspaceId,
          adId: { in: ads.map((ad) => ad.id) },
        },
        select: {
          adId: true,
          classificationOverride: true,
          whatsappClassification: true,
        },
      }) as Promise<Array<ExistingClassificationRecord & { adId: string }>>,
    ]);
    const existingCampaignById = new Map(
      existingCampaigns.map((campaign) => [campaign.campaignId, campaign]),
    );
    const existingAdSetById = new Map(
      existingAdSets.map((adSet) => [adSet.adSetId, adSet]),
    );
    const existingAdById = new Map(existingAds.map((ad) => [ad.adId, ad]));
    const leadEvidence = await this.loadLeadEvidence({
      workspaceId: input.workspaceId,
      campaignIds: campaigns.map((campaign) => campaign.id),
      adSetIds: adSets.map((adSet) => adSet.id),
      adIds: ads.map((ad) => ad.id),
    });
    const adSetClassificationById = new Map(
      adSets.map((adSet) => [
        adSet.id,
        this.whatsappClassifier.classify({
          destinationType: adSet.destinationType,
          callToActionType: null,
          hasLeadEvidence: leadEvidence.adSets.has(adSet.id),
          override: this.manualOverride(existingAdSetById.get(adSet.id)),
        }),
      ]),
    );
    const adClassificationById = new Map(
      ads.map((ad) => [
        ad.id,
        this.whatsappClassifier.classify({
          destinationType: adSetById.get(ad.adSetId)?.destinationType ?? null,
          callToActionType: ad.callToActionType,
          hasLeadEvidence: leadEvidence.ads.has(ad.id),
          override: this.manualOverride(existingAdById.get(ad.id)),
        }),
      ]),
    );
    const campaignClassificationById = new Map(
      campaigns.map((campaign) => {
        const override = this.manualOverride(
          existingCampaignById.get(campaign.id),
        );
        if (override) {
          return [
            campaign.id,
            {
              classification: override,
              source: "manual",
            },
          ];
        }

        const classification = this.campaignClassificationFromChildren([
          ...(leadEvidence.campaigns.has(campaign.id)
            ? [{ whatsappClassification: "detected_by_leads" }]
            : []),
          ...adSets
            .filter((adSet) => adSet.campaignId === campaign.id)
            .map((adSet) => ({
              whatsappClassification:
                adSetClassificationById.get(adSet.id)?.classification ??
                "not_whatsapp",
            })),
          ...ads
            .filter((ad) => ad.campaignId === campaign.id)
            .map((ad) => ({
              whatsappClassification:
                adClassificationById.get(ad.id)?.classification ??
                "not_whatsapp",
            })),
        ]);

        return [
          campaign.id,
          {
            classification,
            source:
              classification === "not_whatsapp"
                ? "children:no_signal"
                : "children",
          },
        ];
      }),
    );
    const syncedAt = new Date();

    await Promise.all([
      ...campaigns.map((campaign) =>
        this.upsertCampaign({
          workspaceId: input.workspaceId,
          account: input.account,
          campaign,
          insight: insightByCampaign.get(campaign.id),
          classification:
            campaignClassificationById.get(campaign.id)?.classification ??
            "not_whatsapp",
          classificationSource:
            campaignClassificationById.get(campaign.id)?.source ??
            "children:no_signal",
          syncedAt,
        }),
      ),
      ...adSets.map((adSet) =>
        this.upsertAdSet({
          workspaceId: input.workspaceId,
          account: input.account,
          adSet,
          insight: insightByAdSet.get(adSet.id),
          classification:
            adSetClassificationById.get(adSet.id)?.classification ??
            "not_whatsapp",
          classificationSource:
            adSetClassificationById.get(adSet.id)?.source ?? "no_signal",
          syncedAt,
        }),
      ),
      ...ads.map((ad) =>
        this.upsertAd({
          workspaceId: input.workspaceId,
          account: input.account,
          ad,
          media: mediaByAdId.get(ad.id) ?? {
            previewUrl: null,
            thumbnailUrl: null,
            previewMissUntil: null,
          },
          destinationType: adSetById.get(ad.adSetId)?.destinationType ?? null,
          insight: insightByAd.get(ad.id),
          classification:
            adClassificationById.get(ad.id)?.classification ?? "not_whatsapp",
          classificationSource:
            adClassificationById.get(ad.id)?.source ?? "no_signal",
          syncedAt,
        }),
      ),
    ]);

    await this.adDestinationRouting.reconcileReportingAccount({
      workspaceId: input.workspaceId,
      reportingAccountId: input.account.id,
      adIds: ads.map((ad) => ad.id),
    });

    await Promise.all([
      this.replaceCampaignDailyInsights({
        workspaceId: input.workspaceId,
        account: input.account,
        campaignIds: campaigns.map((campaign) => campaign.id),
        insights: campaignDailyInsights,
        since: dailySince,
        syncedAt,
        until: input.until,
      }),
      this.replaceAdSetDailyInsights({
        workspaceId: input.workspaceId,
        account: input.account,
        adSets: adSets.map((adSet) => ({
          adSetId: adSet.id,
          campaignId: adSet.campaignId,
        })),
        insights: adSetDailyInsights,
        since: dailySince,
        syncedAt,
        until: input.until,
      }),
      this.replaceAdDailyInsights({
        workspaceId: input.workspaceId,
        account: input.account,
        ads: ads.map((ad) => ({
          adId: ad.id,
          adSetId: ad.adSetId,
          campaignId: ad.campaignId,
        })),
        insights: adDailyInsights,
        since: dailySince,
        syncedAt,
        until: input.until,
      }),
    ]);

    await this.reconcileTrackingHierarchy(input.workspaceId, ads);

    // Persisted thumbnails: Meta is called only for new creatives or rows
    // whose backoff elapsed (bounded count and ~30s budget, delivering ads
    // first; paused after a Meta rate limit). Cosmetic: never fails a sync.
    const thumbnailRefresh = await this.creativeThumbnails
      ?.refreshCreatives({
        workspaceId: input.workspaceId,
        accessToken: input.accessToken,
        creativeIds: [
          ...ads.filter((ad) => insightByAd.has(ad.id)),
          ...ads.filter((ad) => !insightByAd.has(ad.id)),
        ].map((ad) => ad.creativeId),
      })
      .catch(() => undefined);

    let reportingBlocked = false;

    // Token died mid-sync: park the account (reporting-only breaker) so the
    // next cycles do not call Meta again until the customer reconnects. Only
    // after /me confirms the token itself is dead (a bad item is not enough).
    if (
      thumbnailRefresh?.credentialInvalid &&
      (await this.isAccessTokenConfirmedDead(input.accessToken))
    ) {
      reportingBlocked = true;
      await blockMetaReportingSync(
        this.prisma,
        { id: input.account.id, workspaceId: input.workspaceId },
        {
          reason: "creative_thumbnail_credential_invalid",
          message: META_RECONNECT_MESSAGE,
        },
      ).catch(() => undefined);
    }

    return {
      campaignsSynced: campaigns.length,
      adSetsSynced: adSets.length,
      adsSynced: ads.length,
      reportingBlocked,
    };
  }

  private async listAdsReusingSavedMedia(input: {
    workspaceId: string;
    accessToken: string;
    account: MetaReportingAccountRecord;
  }): Promise<{
    ads: MetaAdAsset[];
    previewStats: MetaPreviewEnrichmentStats;
    savedMedia: SavedAdMedia;
  }> {
    const savedMedia = await this.loadSavedAdMedia(input);
    const { ads, previewStats } =
      await this.metaAdapter.listAdsWithPreviewStats({
        accessToken: input.accessToken,
        adAccountId: input.account.adAccountId,
        reusablePreviewUrls: savedMedia.reusablePreviewUrls,
        skipPreviewCreativeIds: savedMedia.skipPreviewCreativeIds,
      });
    this.rememberPreviewMisses(input, ads, savedMedia);

    return { ads, previewStats, savedMedia };
  }

  private previewMissKey(
    input: { workspaceId: string; account: MetaReportingAccountRecord },
    creativeId: string,
  ): string {
    return [
      input.workspaceId,
      input.account.businessId ?? "",
      input.account.adAccountId,
      creativeId,
    ].join("|");
  }

  /**
   * Remembers creatives Graph just returned without a usable preview so the
   * next syncs do not request them again within META_PREVIEW_MISS_TTL_MS.
   */
  private rememberPreviewMisses(
    input: { workspaceId: string; account: MetaReportingAccountRecord },
    ads: MetaAdAsset[],
    savedMedia: SavedAdMedia,
  ): void {
    for (const ad of ads) {
      const until =
        Date.now() +
        (ad.previewSource === "absent"
          ? META_PREVIEW_ABSENT_TTL_MS
          : META_PREVIEW_MISS_TTL_MS);

      if (
        ad.creativeId &&
        (ad.previewSource === "absent" || ad.previewSource === "failed") &&
        !ad.previewUrl &&
        !savedMedia.previewByCreative.has(ad.creativeId)
      ) {
        this.previewMissUntil.set(
          this.previewMissKey(input, ad.creativeId),
          until,
        );
      }
    }
  }

  private async loadSavedAdMedia(input: {
    workspaceId: string;
    account: MetaReportingAccountRecord;
  }): Promise<SavedAdMedia> {
    // Scoped to this tenant and this exact ad account: media saved by another
    // workspace or account is never reused, even for the same creative id.
    const rows = (await this.prisma.metaAd.findMany({
      where: {
        workspaceId: input.workspaceId,
        businessId: input.account.businessId,
        adAccountId: input.account.adAccountId,
        creativeId: { not: null },
      },
      select: {
        creativeId: true,
        previewUrl: true,
        thumbnailUrl: true,
        previewMissUntil: true,
      },
    })) as Array<{
      creativeId: string | null;
      previewUrl: string | null;
      thumbnailUrl: string | null;
      previewMissUntil?: Date | null;
    }>;
    const now = new Date();
    const savedMedia: SavedAdMedia = {
      reusablePreviewUrls: new Map(),
      previewByCreative: new Map(),
      thumbnailByCreative: new Map(),
      skipPreviewCreativeIds: new Set(),
      previewMissUntilByCreative: new Map(),
    };
    const reusableExpiryByCreative = new Map<string, number>();
    const nowMs = now.getTime();

    for (const [key, until] of this.previewMissUntil) {
      if (until <= nowMs) {
        this.previewMissUntil.delete(key);
      }
    }

    for (const row of rows) {
      const creativeId = row.creativeId;

      if (!creativeId) {
        continue;
      }

      if (row.thumbnailUrl && !savedMedia.thumbnailByCreative.has(creativeId)) {
        savedMedia.thumbnailByCreative.set(creativeId, row.thumbnailUrl);
      }

      if (!row.previewUrl) {
        const persistedUntil = row.previewMissUntil?.getTime() ?? 0;

        if (persistedUntil > nowMs) {
          savedMedia.previewMissUntilByCreative.set(
            creativeId,
            Math.max(
              persistedUntil,
              savedMedia.previewMissUntilByCreative.get(creativeId) ?? 0,
            ),
          );
        }

        if (
          persistedUntil > nowMs ||
          this.previewMissUntil.has(this.previewMissKey(input, creativeId))
        ) {
          savedMedia.skipPreviewCreativeIds.add(creativeId);
        }

        continue;
      }

      if (!savedMedia.previewByCreative.has(creativeId)) {
        savedMedia.previewByCreative.set(creativeId, row.previewUrl);
        savedMedia.reusablePreviewUrls.set(creativeId, row.previewUrl);
      }

      // Expired/unknown hints still reuse the saved URL; the hint only picks
      // the freshest one when the same creative has several saved URLs.
      const freshness = evaluateMetaPreviewUrlFreshness(row.previewUrl, now);

      if (
        freshness.reusable &&
        freshness.expiresAt.getTime() >
          (reusableExpiryByCreative.get(creativeId) ?? 0)
      ) {
        reusableExpiryByCreative.set(creativeId, freshness.expiresAt.getTime());
        savedMedia.reusablePreviewUrls.set(creativeId, row.previewUrl);
        savedMedia.previewByCreative.set(creativeId, row.previewUrl);
      }
    }

    for (const creativeId of savedMedia.reusablePreviewUrls.keys()) {
      savedMedia.skipPreviewCreativeIds.delete(creativeId);
    }

    return savedMedia;
  }

  /**
   * Picks the media to persist for one ad. Prior media is only carried over
   * for the same creative id: a failed lookup keeps that creative's saved
   * preview, a thumbnail missing from the ads list keeps that creative's saved
   * thumbnail. A changed or removed creative never inherits old media, and a
   * creative Graph returned without media ("absent") is stored as null.
   */
  private resolveAdMedia(
    ad: MetaAdAsset,
    savedMedia: SavedAdMedia,
    counters: AdMediaResolutionCounters,
    nowMs: number,
  ): {
    previewUrl: string | null;
    thumbnailUrl: string | null;
    previewMissUntil: Date | null;
  } {
    let previewUrl = ad.previewUrl ?? null;
    let thumbnailUrl = ad.thumbnailUrl ?? null;

    if (!ad.creativeId) {
      return { previewUrl: null, thumbnailUrl, previewMissUntil: null };
    }

    if (ad.previewSource === "failed") {
      const priorPreview = savedMedia.previewByCreative.get(ad.creativeId);

      if (priorPreview) {
        previewUrl = priorPreview;
        counters.preservedAfterFailure += 1;
      }
    }

    if (!thumbnailUrl) {
      const priorThumbnail = savedMedia.thumbnailByCreative.get(ad.creativeId);

      if (priorThumbnail) {
        thumbnailUrl = priorThumbnail;
        counters.thumbnailsPreserved += 1;
      }
    }

    // Persisted "do not ask Meta again before" marker. Set when Graph just
    // answered without a usable preview; kept while the creative is skipped;
    // cleared as soon as any preview exists.
    let previewMissUntil: Date | null = null;

    if (!previewUrl) {
      if (ad.previewSource === "absent" || ad.previewSource === "failed") {
        previewMissUntil = new Date(
          nowMs +
            (ad.previewSource === "absent"
              ? META_PREVIEW_ABSENT_TTL_MS
              : META_PREVIEW_MISS_TTL_MS),
        );
      } else if (ad.previewSource === "skipped") {
        const kept = savedMedia.previewMissUntilByCreative.get(ad.creativeId);

        previewMissUntil = kept && kept > nowMs ? new Date(kept) : null;
      }
    }

    return { previewUrl, thumbnailUrl, previewMissUntil };
  }

  private logPreviewEnrichment(input: {
    workspaceId: string;
    reportingAccountId: string;
    adCount: number;
    stats: MetaPreviewEnrichmentStats;
    savedMedia: SavedAdMedia;
    counters: AdMediaResolutionCounters;
  }): void {
    const { stats } = input;
    const savedNotReusable =
      input.savedMedia.previewByCreative.size -
      input.savedMedia.reusablePreviewUrls.size;

    // Aggregate counters only: no URLs, tokens or Graph error text.
    this.logger.log(
      [
        "Meta preview enrichment",
        `workspaceId=${input.workspaceId}`,
        `reportingAccountId=${input.reportingAccountId}`,
        `ads=${input.adCount}`,
        `distinctCreatives=${stats.distinctCreatives}`,
        `reused=${stats.creativesReused}`,
        `skipped=${stats.creativesSkipped}`,
        `requested=${stats.creativesRequested}`,
        `succeeded=${stats.creativesSucceeded}`,
        `failed=${stats.creativesFailed}`,
        `absent=${stats.creativesWithoutPreview}`,
        `creativeBatches=${stats.creativeBatchRequests}`,
        `videosRequested=${stats.videosRequested}`,
        `videosSucceeded=${stats.videosSucceeded}`,
        `videosFailed=${stats.videosFailed}`,
        `videoBatches=${stats.videoBatchRequests}`,
        `rateLimited=${stats.failureReasons.rateLimited}`,
        `serverError=${stats.failureReasons.serverError}`,
        `clientError=${stats.failureReasons.clientError}`,
        `missingItem=${stats.failureReasons.missingItem}`,
        `notAttempted=${stats.failureReasons.notAttempted}`,
        `transportError=${stats.failureReasons.transportError}`,
        `unexpected=${stats.failureReasons.unexpected}`,
        `savedNotReusable=${savedNotReusable}`,
        `preservedAfterFailure=${input.counters.preservedAfterFailure}`,
        `thumbnailsPreserved=${input.counters.thumbnailsPreserved}`,
      ].join(" "),
    );
  }

  /** totalsSince only widens the window (incremental auto-sync). */
  private effectiveTotalsSince(
    totalsSince: string | null | undefined,
    since: string,
  ): string {
    return typeof totalsSince === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(totalsSince) &&
      totalsSince < since
      ? totalsSince
      : since;
  }

  private shiftReportDate(date: string, days: number): string {
    const value = new Date(`${date}T12:00:00.000Z`);
    value.setUTCDate(value.getUTCDate() + days);

    return value.toISOString().slice(0, 10);
  }

  /**
   * Reads entities and insights for one ad account.
   *
   * - Entity totals (campaign/ad set/ad columns) always cover
   *   [totalsSince, until], exactly like a full sync.
   * - Daily rows are read for [since, until]. When totalsSince < since
   *   (incremental auto-sync) the fresh days plus the stored older days must
   *   add up to Meta's window totals; otherwise the full daily window is read
   *   again, so stored numbers equal what a full sync would store.
   * - META_INSIGHTS_LEVEL_MODE=ad_level reads ad rows only (incl.
   *   ARCHIVED/DELETED) and aggregates campaign/ad set totals locally.
   */
  private async fetchAccountInsights(input: {
    workspaceId: string;
    account: MetaReportingAccountRecord;
    accessToken: string;
    adAccountId: string;
    since: string;
    until: string;
    totalsSince: string;
    readMode: MetaInsightReadMode;
  }): Promise<{
    campaigns: MetaCampaignAsset[];
    adSets: MetaAdSetAsset[];
    // nod: ads come with the saved-preview reuse of the URGENT mitigation.
    adListing: Awaited<
      ReturnType<MetaReportingService["listAdsReusingSavedMedia"]>
    >;
    campaignInsights: MetaCampaignInsight[];
    adSetInsights: MetaAdSetInsight[];
    adInsights: MetaAdInsight[];
    campaignDailyInsights: MetaCampaignDailyInsight[];
    adSetDailyInsights: MetaAdSetDailyInsight[];
    adDailyInsights: MetaAdDailyInsight[];
    dailySince: string;
  }> {
    const mode = metaInsightsLevelMode();
    const { accessToken, adAccountId, until, readMode } = input;
    const totalsRange = {
      accessToken,
      adAccountId,
      since: input.totalsSince,
      until,
      readMode,
    };
    type Daily = {
      campaigns: MetaCampaignDailyInsight[];
      adSets: MetaAdSetDailyInsight[];
      ads: MetaAdDailyInsight[];
    };
    const fetchDaily = async (since: string): Promise<Daily> => {
      const range = { accessToken, adAccountId, since, until, readMode };

      if (mode === "ad_level") {
        return aggregateAdDailyInsightRows(
          await this.metaAdapter.listAdInsightRows({ ...range, daily: true }),
          readMode,
        );
      }

      const [campaigns, adSets, ads] = await Promise.all([
        this.metaAdapter.listCampaignDailyInsights(range),
        this.metaAdapter.listAdSetDailyInsights(range),
        this.metaAdapter.listAdDailyInsights(range),
      ]);

      return { campaigns, adSets, ads };
    };
    const fetchAggregates = async () => {
      if (mode === "ad_level") {
        return aggregateAdInsightRows(
          await this.metaAdapter.listAdInsightRows({
            ...totalsRange,
            daily: false,
          }),
          readMode,
        );
      }

      const [campaigns, adSets, ads] = await Promise.all([
        this.metaAdapter.listCampaignInsights(totalsRange),
        this.metaAdapter.listAdSetInsights(totalsRange),
        this.metaAdapter.listAdInsights(totalsRange),
      ]);

      return { campaigns, adSets, ads };
    };
    const [campaigns, adSets, adListing, aggregates, initialDaily] =
      await Promise.all([
        this.metaAdapter.listCampaigns({ accessToken, adAccountId }),
        this.metaAdapter.listAdSets({ accessToken, adAccountId }),
        this.listAdsReusingSavedMedia({
          workspaceId: input.workspaceId,
          accessToken,
          account: input.account,
        }),
        fetchAggregates(),
        fetchDaily(input.since),
      ]);
    let daily = initialDaily;
    let dailySince = input.since;
    let verified = false;

    if (input.totalsSince < input.since) {
      const stored = await this.loadStoredDailySpend({
        workspaceId: input.workspaceId,
        adAccountId,
        since: input.totalsSince,
        until: this.shiftReportDate(input.since, -1),
      });
      // Spend (rounding tolerance) AND conversations (exact) must add up per
      // entity; late-attributed conversations on an older stored day, or a
      // missing/failed previous full sync, force the full daily window.
      const matches = <
        T extends { spendCents: number; metaConversationsStarted: number },
      >(
        aggregate: T[],
        rows: T[],
        id: (row: T) => string,
      ) =>
        this.dailySpendMatchesAggregate(
          aggregate,
          rows,
          id,
          id,
          input.totalsSince,
          until,
        ) && this.dailyConversationsMatchAggregate(aggregate, rows, id);

      verified =
        matches<{
          spendCents: number;
          metaConversationsStarted: number;
          campaignId: string;
        }>(
          aggregates.campaigns,
          [...stored.campaigns, ...daily.campaigns],
          (row) => row.campaignId,
        ) &&
        matches<{
          spendCents: number;
          metaConversationsStarted: number;
          adSetId: string;
        }>(
          aggregates.adSets,
          [...stored.adSets, ...daily.adSets],
          (row) => row.adSetId,
        ) &&
        matches<{
          spendCents: number;
          metaConversationsStarted: number;
          adId: string;
        }>(aggregates.ads, [...stored.ads, ...daily.ads], (row) => row.adId);

      if (!verified) {
        this.logger.warn(
          `META_INSIGHTS_INCREMENTAL_MISMATCH account=${adAccountId} window=${input.totalsSince}..${until}; reading the full daily window`,
        );
        dailySince = input.totalsSince;
        daily = await fetchDaily(dailySince);
      }
    }

    if (!verified && readMode === "manual") {
      const window = {
        accessToken,
        adAccountId,
        since: dailySince,
        until,
      };

      if (mode === "ad_level") {
        daily = await this.resolveManualAdRowDailyInsights({
          ...window,
          aggregateInsights: aggregates.ads,
          daily,
        });
      } else {
        const campaignsDaily = await this.resolveManualCampaignDailyInsights({
          ...window,
          aggregateInsights: aggregates.campaigns,
          dailyInsights: daily.campaigns,
        });
        const adSetsDaily = await this.resolveManualAdSetDailyInsights({
          ...window,
          aggregateInsights: aggregates.adSets,
          dailyInsights: daily.adSets,
        });
        const adsDaily = await this.resolveManualAdDailyInsights({
          ...window,
          aggregateInsights: aggregates.ads,
          dailyInsights: daily.ads,
        });
        daily = {
          campaigns: campaignsDaily,
          adSets: adSetsDaily,
          ads: adsDaily,
        };
      }
    }

    if (mode === "shadow") {
      await this.logAdLevelParity({
        accessToken,
        adAccountId,
        totalsSince: input.totalsSince,
        dailySince,
        until,
        readMode,
        aggregates,
        daily,
      });
    }

    return {
      campaigns,
      adSets,
      adListing,
      campaignInsights: aggregates.campaigns,
      adSetInsights: aggregates.adSets,
      adInsights: aggregates.ads,
      campaignDailyInsights: daily.campaigns,
      adSetDailyInsights: daily.adSets,
      adDailyInsights: daily.ads,
      dailySince,
    };
  }

  /** Exact per-entity conversation totals (no rounding involved). */
  private dailyConversationsMatchAggregate<
    T extends { metaConversationsStarted: number },
  >(aggregate: T[], rows: T[], id: (row: T) => string): boolean {
    const expected = new Map<string, number>();
    const actual = new Map<string, number>();

    for (const row of aggregate) {
      expected.set(id(row), row.metaConversationsStarted);
    }

    for (const row of rows) {
      actual.set(
        id(row),
        (actual.get(id(row)) ?? 0) + row.metaConversationsStarted,
      );
    }

    return [...new Set([...expected.keys(), ...actual.keys()])].every(
      (key) => (expected.get(key) ?? 0) === (actual.get(key) ?? 0),
    );
  }

  /** Stored daily spend/conversations of older days (incremental check). */
  private async loadStoredDailySpend(input: {
    workspaceId: string;
    adAccountId: string;
    since: string;
    until: string;
  }): Promise<{
    campaigns: Array<{
      campaignId: string;
      spendCents: number;
      metaConversationsStarted: number;
    }>;
    adSets: Array<{
      adSetId: string;
      spendCents: number;
      metaConversationsStarted: number;
    }>;
    ads: Array<{
      adId: string;
      spendCents: number;
      metaConversationsStarted: number;
    }>;
  }> {
    const where = {
      workspaceId: input.workspaceId,
      adAccountId: input.adAccountId,
      localDate: { gte: input.since, lte: input.until },
    };
    const [campaigns, adSets, ads] = await Promise.all([
      this.prisma.metaCampaignDailyInsight.findMany({
        where,
        select: {
          campaignId: true,
          spendCents: true,
          metaConversationsStarted: true,
        },
      }) as Promise<
        Array<{
          campaignId: string;
          spendCents: number;
          metaConversationsStarted: number;
        }>
      >,
      this.prisma.metaAdSetDailyInsight.findMany({
        where,
        select: {
          adSetId: true,
          spendCents: true,
          metaConversationsStarted: true,
        },
      }) as Promise<
        Array<{
          adSetId: string;
          spendCents: number;
          metaConversationsStarted: number;
        }>
      >,
      this.prisma.metaAdDailyInsight.findMany({
        where,
        select: {
          adId: true,
          spendCents: true,
          metaConversationsStarted: true,
        },
      }) as Promise<
        Array<{
          adId: string;
          spendCents: number;
          metaConversationsStarted: number;
        }>
      >,
    ]);

    return { campaigns, adSets, ads };
  }

  /**
   * ad_level counterpart of the manual daily recovery: only the ad level is
   * re-read one day at a time (campaign/ad set days are aggregated from it),
   * i.e. 1 call per day instead of 3.
   */
  private async resolveManualAdRowDailyInsights(input: {
    accessToken: string;
    adAccountId: string;
    since: string;
    until: string;
    aggregateInsights: MetaAdInsight[];
    daily: {
      campaigns: MetaCampaignDailyInsight[];
      adSets: MetaAdSetDailyInsight[];
      ads: MetaAdDailyInsight[];
    };
  }) {
    const matchesAggregate = (dailyInsights: MetaAdDailyInsight[]) =>
      this.dailySpendMatchesAggregate(
        input.aggregateInsights,
        dailyInsights,
        (insight) => insight.adId,
        (insight) => insight.adId,
        input.since,
        input.until,
      );

    if (matchesAggregate(input.daily.ads)) {
      return input.daily;
    }

    this.logger.warn(
      `Meta ad daily insights diverged for ${input.adAccountId} from ${input.since} to ${input.until}; retrying one day at a time`,
    );
    const dates = this.reportDateRange(input.since, input.until);
    const rows: MetaAdInsightRow[] = [];
    const concurrency = 3;

    for (let index = 0; index < dates.length; index += concurrency) {
      const batch = await Promise.all(
        dates.slice(index, index + concurrency).map(async (date) => {
          const dayRows = await this.metaAdapter.listAdInsightRows({
            accessToken: input.accessToken,
            adAccountId: input.adAccountId,
            since: date,
            until: date,
            daily: false,
            readMode: "manual",
          });

          return dayRows.map((row) => ({ ...row, date }));
        }),
      );

      rows.push(...batch.flat());
    }

    const recovered = aggregateAdDailyInsightRows(rows, "manual");

    if (!matchesAggregate(recovered.ads)) {
      throw new Error(
        "Meta retornou totais diários de anúncios inconsistentes com o investimento agregado",
      );
    }

    return recovered;
  }

  /**
   * Shadow mode: reads ad-level rows too (2 extra calls) and logs whether the
   * locally aggregated campaign/ad set totals match Meta's own. Never fails
   * the sync and never changes stored data.
   */
  private async logAdLevelParity(input: {
    accessToken: string;
    adAccountId: string;
    totalsSince: string;
    dailySince: string;
    until: string;
    readMode: MetaInsightReadMode;
    aggregates: {
      campaigns: MetaCampaignInsight[];
      adSets: MetaAdSetInsight[];
    };
    daily: {
      campaigns: MetaCampaignDailyInsight[];
    };
  }): Promise<void> {
    try {
      const base = {
        accessToken: input.accessToken,
        adAccountId: input.adAccountId,
        until: input.until,
        readMode: input.readMode,
      };
      const [aggregateRows, dailyRows] = await Promise.all([
        this.metaAdapter.listAdInsightRows({
          ...base,
          since: input.totalsSince,
          daily: false,
        }),
        this.metaAdapter.listAdInsightRows({
          ...base,
          since: input.dailySince,
          daily: true,
        }),
      ]);
      const local = aggregateAdInsightRows(aggregateRows, input.readMode);
      const localDaily = aggregateAdDailyInsightRows(dailyRows, input.readMode);
      // Rounding tolerance: 1 cent per ad row summed into the entity.
      const rowsPer = (
        rows: MetaAdInsightRow[],
        key: (row: MetaAdInsightRow) => string,
      ) => {
        const counts = new Map<string, number>();
        rows.forEach((row) =>
          counts.set(key(row), (counts.get(key(row)) ?? 0) + 1),
        );

        return (id: string) => Math.max(1, counts.get(id) ?? 1);
      };
      const reports = [
        {
          scope: "window",
          report: compareInsightTotals({
            level: "campaign",
            expected: input.aggregates.campaigns,
            actual: local.campaigns,
            idOf: (row) => row.campaignId,
            spendToleranceCentsFor: rowsPer(
              aggregateRows,
              (row) => row.campaignId,
            ),
          }),
        },
        {
          scope: "window",
          report: compareInsightTotals({
            level: "adset",
            expected: input.aggregates.adSets,
            actual: local.adSets,
            idOf: (row) => row.adSetId,
            spendToleranceCentsFor: rowsPer(
              aggregateRows,
              (row) => row.adSetId,
            ),
          }),
        },
        {
          scope: "daily",
          report: compareInsightTotals({
            level: "campaign",
            expected: input.daily.campaigns,
            actual: localDaily.campaigns,
            idOf: (row) => `${row.campaignId}:${row.date}`,
            spendToleranceCentsFor: rowsPer(
              dailyRows,
              (row) => `${row.campaignId}:${row.date}`,
            ),
          }),
        },
      ];

      for (const { scope, report } of reports) {
        const line = `META_INSIGHTS_AD_LEVEL_PARITY account=${input.adAccountId} level=${report.level} scope=${scope} compared=${report.compared} mismatched=${report.mismatched} maxSpendDeltaCents=${report.maxSpendDeltaCents}`;

        if (report.mismatched > 0) {
          this.logger.warn(`${line} sample=${JSON.stringify(report.sample)}`);
        } else {
          this.logger.log(line);
        }
      }
    } catch (error) {
      this.logger.warn(
        `META_INSIGHTS_AD_LEVEL_PARITY_FAILED account=${input.adAccountId} ${sanitizedMetaGraphReason(error)}`,
      );
    }
  }

  private async resolveManualCampaignDailyInsights(input: {
    accessToken: string;
    adAccountId: string;
    since: string;
    until: string;
    aggregateInsights: MetaCampaignInsight[];
    dailyInsights: MetaCampaignDailyInsight[];
  }): Promise<MetaCampaignDailyInsight[]> {
    if (
      this.campaignDailySpendMatchesAggregate(
        input.aggregateInsights,
        input.dailyInsights,
        input.since,
        input.until,
      )
    ) {
      return input.dailyInsights;
    }

    this.logger.warn(
      `Meta daily insights diverged for ${input.adAccountId} from ${input.since} to ${input.until}; retrying one day at a time`,
    );
    const recoveredInsights = await this.listCampaignDailyInsightsByDate(input);

    if (
      !this.campaignDailySpendMatchesAggregate(
        input.aggregateInsights,
        recoveredInsights,
        input.since,
        input.until,
      )
    ) {
      throw new Error(
        "Meta retornou totais diários inconsistentes com o investimento agregado",
      );
    }

    return recoveredInsights;
  }

  private campaignDailySpendMatchesAggregate(
    aggregateInsights: MetaCampaignInsight[],
    dailyInsights: MetaCampaignDailyInsight[],
    since: string,
    until: string,
  ): boolean {
    return this.dailySpendMatchesAggregate(
      aggregateInsights,
      dailyInsights,
      (insight) => insight.campaignId,
      (insight) => insight.campaignId,
      since,
      until,
    );
  }

  private async resolveManualAdSetDailyInsights(input: {
    accessToken: string;
    adAccountId: string;
    since: string;
    until: string;
    aggregateInsights: MetaAdSetInsight[];
    dailyInsights: MetaAdSetDailyInsight[];
  }): Promise<MetaAdSetDailyInsight[]> {
    const matchesAggregate = (dailyInsights: MetaAdSetDailyInsight[]) =>
      this.dailySpendMatchesAggregate(
        input.aggregateInsights,
        dailyInsights,
        (insight) => insight.adSetId,
        (insight) => insight.adSetId,
        input.since,
        input.until,
      );

    if (matchesAggregate(input.dailyInsights)) {
      return input.dailyInsights;
    }

    this.logger.warn(
      `Meta ad set daily insights diverged for ${input.adAccountId} from ${input.since} to ${input.until}; retrying one day at a time`,
    );
    const recoveredInsights = await this.listAdSetDailyInsightsByDate(input);

    if (!matchesAggregate(recoveredInsights)) {
      throw new Error(
        "Meta retornou totais diários de conjuntos inconsistentes com o investimento agregado",
      );
    }

    return recoveredInsights;
  }

  private async resolveManualAdDailyInsights(input: {
    accessToken: string;
    adAccountId: string;
    since: string;
    until: string;
    aggregateInsights: MetaAdInsight[];
    dailyInsights: MetaAdDailyInsight[];
  }): Promise<MetaAdDailyInsight[]> {
    const matchesAggregate = (dailyInsights: MetaAdDailyInsight[]) =>
      this.dailySpendMatchesAggregate(
        input.aggregateInsights,
        dailyInsights,
        (insight) => insight.adId,
        (insight) => insight.adId,
        input.since,
        input.until,
      );

    if (matchesAggregate(input.dailyInsights)) {
      return input.dailyInsights;
    }

    this.logger.warn(
      `Meta ad daily insights diverged for ${input.adAccountId} from ${input.since} to ${input.until}; retrying one day at a time`,
    );
    const recoveredInsights = await this.listAdDailyInsightsByDate(input);

    if (!matchesAggregate(recoveredInsights)) {
      throw new Error(
        "Meta retornou totais diários de anúncios inconsistentes com o investimento agregado",
      );
    }

    return recoveredInsights;
  }

  private dailySpendMatchesAggregate<
    TAggregate extends { spendCents: number },
    TDaily extends { spendCents: number },
  >(
    aggregateInsights: TAggregate[],
    dailyInsights: TDaily[],
    aggregateId: (insight: TAggregate) => string,
    dailyId: (insight: TDaily) => string,
    since: string,
    until: string,
  ): boolean {
    const aggregateSpend = new Map<string, number>();
    const dailySpend = new Map<string, number>();

    for (const insight of aggregateInsights) {
      aggregateSpend.set(aggregateId(insight), insight.spendCents);
    }

    for (const insight of dailyInsights) {
      const entityId = dailyId(insight);
      dailySpend.set(
        entityId,
        (dailySpend.get(entityId) ?? 0) + insight.spendCents,
      );
    }

    const campaignIds = new Set([
      ...aggregateSpend.keys(),
      ...dailySpend.keys(),
    ]);
    const roundingToleranceCents = Math.max(
      1,
      this.reportDateRange(since, until).length,
    );

    return [...campaignIds].every(
      (entityId) =>
        Math.abs(
          (aggregateSpend.get(entityId) ?? 0) - (dailySpend.get(entityId) ?? 0),
        ) <= roundingToleranceCents,
    );
  }

  private async listCampaignDailyInsightsByDate(input: {
    accessToken: string;
    adAccountId: string;
    since: string;
    until: string;
  }): Promise<MetaCampaignDailyInsight[]> {
    const dates = this.reportDateRange(input.since, input.until);
    const results: MetaCampaignDailyInsight[] = [];
    const concurrency = 3;

    for (let index = 0; index < dates.length; index += concurrency) {
      const batch = await Promise.all(
        dates.slice(index, index + concurrency).map(async (date) => {
          const insights = await this.metaAdapter.listCampaignInsights({
            accessToken: input.accessToken,
            adAccountId: input.adAccountId,
            since: date,
            until: date,
            readMode: "manual",
          });

          return insights.map((insight) => ({ ...insight, date }));
        }),
      );

      results.push(...batch.flat());
    }

    return results;
  }

  private async listAdSetDailyInsightsByDate(input: {
    accessToken: string;
    adAccountId: string;
    since: string;
    until: string;
  }): Promise<MetaAdSetDailyInsight[]> {
    const dates = this.reportDateRange(input.since, input.until);
    const results: MetaAdSetDailyInsight[] = [];
    const concurrency = 3;

    for (let index = 0; index < dates.length; index += concurrency) {
      const batch = await Promise.all(
        dates.slice(index, index + concurrency).map(async (date) => {
          const insights = await this.metaAdapter.listAdSetInsights({
            accessToken: input.accessToken,
            adAccountId: input.adAccountId,
            since: date,
            until: date,
            readMode: "manual",
          });

          return insights.map((insight) => ({ ...insight, date }));
        }),
      );

      results.push(...batch.flat());
    }

    return results;
  }

  private async listAdDailyInsightsByDate(input: {
    accessToken: string;
    adAccountId: string;
    since: string;
    until: string;
  }): Promise<MetaAdDailyInsight[]> {
    const dates = this.reportDateRange(input.since, input.until);
    const results: MetaAdDailyInsight[] = [];
    const concurrency = 3;

    for (let index = 0; index < dates.length; index += concurrency) {
      const batch = await Promise.all(
        dates.slice(index, index + concurrency).map(async (date) => {
          const insights = await this.metaAdapter.listAdInsights({
            accessToken: input.accessToken,
            adAccountId: input.adAccountId,
            since: date,
            until: date,
            readMode: "manual",
          });

          return insights.map((insight) => ({ ...insight, date }));
        }),
      );

      results.push(...batch.flat());
    }

    return results;
  }

  private async replaceCampaignDailyInsights(input: {
    workspaceId: string;
    account: MetaReportingAccountRecord;
    campaignIds: string[];
    insights: MetaCampaignDailyInsight[];
    since: string;
    until: string;
    syncedAt: Date;
  }): Promise<void> {
    await this.prisma.metaCampaignDailyInsight.deleteMany({
      where: {
        workspaceId: input.workspaceId,
        adAccountId: input.account.adAccountId,
        localDate: { gte: input.since, lte: input.until },
      },
    });

    if (input.campaignIds.length === 0) {
      return;
    }

    const insightByCampaignAndDate = new Map(
      input.insights.map((insight) => [
        `${insight.campaignId}:${insight.date}`,
        insight,
      ]),
    );
    const dates = this.reportDateRange(input.since, input.until);

    await this.prisma.metaCampaignDailyInsight.createMany({
      data: input.campaignIds.flatMap((campaignId) =>
        dates.map((localDate) => {
          const insight = insightByCampaignAndDate.get(
            `${campaignId}:${localDate}`,
          );

          return {
            workspaceId: input.workspaceId,
            businessId: input.account.businessId,
            adAccountId: input.account.adAccountId,
            campaignId,
            localDate,
            spendCents: insight?.spendCents ?? 0,
            impressions: insight?.impressions ?? 0,
            clicks: insight?.clicks ?? 0,
            metaConversationsStarted: insight?.metaConversationsStarted ?? 0,
            syncedAt: input.syncedAt,
          };
        }),
      ),
    });
  }

  private async replaceAdSetDailyInsights(input: {
    workspaceId: string;
    account: MetaReportingAccountRecord;
    adSets: Array<{ adSetId: string; campaignId: string }>;
    insights: MetaAdSetDailyInsight[];
    since: string;
    until: string;
    syncedAt: Date;
  }): Promise<void> {
    await this.prisma.metaAdSetDailyInsight.deleteMany({
      where: {
        workspaceId: input.workspaceId,
        adAccountId: input.account.adAccountId,
        localDate: { gte: input.since, lte: input.until },
      },
    });

    if (input.adSets.length === 0) {
      return;
    }

    const insightByAdSetAndDate = new Map(
      input.insights.map((insight) => [
        `${insight.adSetId}:${insight.date}`,
        insight,
      ]),
    );
    const dates = this.reportDateRange(input.since, input.until);

    await this.prisma.metaAdSetDailyInsight.createMany({
      data: input.adSets.flatMap((adSet) =>
        dates.map((localDate) => {
          const insight = insightByAdSetAndDate.get(
            `${adSet.adSetId}:${localDate}`,
          );

          return {
            workspaceId: input.workspaceId,
            businessId: input.account.businessId,
            adAccountId: input.account.adAccountId,
            campaignId: adSet.campaignId,
            adSetId: adSet.adSetId,
            localDate,
            spendCents: insight?.spendCents ?? 0,
            impressions: insight?.impressions ?? 0,
            clicks: insight?.clicks ?? 0,
            metaConversationsStarted: insight?.metaConversationsStarted ?? 0,
            syncedAt: input.syncedAt,
          };
        }),
      ),
    });
  }

  private async replaceAdDailyInsights(input: {
    workspaceId: string;
    account: MetaReportingAccountRecord;
    ads: Array<{ adId: string; adSetId: string; campaignId: string }>;
    insights: MetaAdDailyInsight[];
    since: string;
    until: string;
    syncedAt: Date;
  }): Promise<void> {
    await this.prisma.metaAdDailyInsight.deleteMany({
      where: {
        workspaceId: input.workspaceId,
        adAccountId: input.account.adAccountId,
        localDate: { gte: input.since, lte: input.until },
      },
    });

    if (input.ads.length === 0) {
      return;
    }

    const insightByAdAndDate = new Map(
      input.insights.map((insight) => [
        `${insight.adId}:${insight.date}`,
        insight,
      ]),
    );
    const dates = this.reportDateRange(input.since, input.until);

    await this.prisma.metaAdDailyInsight.createMany({
      data: input.ads.flatMap((ad) =>
        dates.map((localDate) => {
          const insight = insightByAdAndDate.get(`${ad.adId}:${localDate}`);

          return {
            workspaceId: input.workspaceId,
            businessId: input.account.businessId,
            adAccountId: input.account.adAccountId,
            campaignId: ad.campaignId,
            adSetId: ad.adSetId,
            adId: ad.adId,
            localDate,
            spendCents: insight?.spendCents ?? 0,
            impressions: insight?.impressions ?? 0,
            clicks: insight?.clicks ?? 0,
            metaConversationsStarted: insight?.metaConversationsStarted ?? 0,
            syncedAt: input.syncedAt,
          };
        }),
      ),
    });
  }

  private async reconcileTrackingHierarchy(
    workspaceId: string,
    ads: MetaAdAsset[],
  ): Promise<void> {
    const hierarchyGroups = new Map<
      string,
      { campaignId: string; adSetId: string; adIds: string[] }
    >();

    for (const ad of ads) {
      const key = `${ad.campaignId}:${ad.adSetId}`;
      const group = hierarchyGroups.get(key);

      if (group) {
        group.adIds.push(ad.id);
      } else {
        hierarchyGroups.set(key, {
          campaignId: ad.campaignId,
          adSetId: ad.adSetId,
          adIds: [ad.id],
        });
      }
    }

    let leadsUpdated = 0;
    let eventsUpdated = 0;

    for (const group of hierarchyGroups.values()) {
      const [leadResult, eventResult] = await Promise.all([
        this.prisma.lead.updateMany({
          where: {
            workspaceId,
            adId: { in: group.adIds },
            OR: [
              { campaignId: null },
              { adSetId: null },
              { campaignId: { not: group.campaignId } },
              { adSetId: { not: group.adSetId } },
            ],
          },
          data: {
            campaignId: group.campaignId,
            adSetId: group.adSetId,
          },
        }),
        this.prisma.conversionEventLog.updateMany({
          where: {
            workspaceId,
            adId: { in: group.adIds },
            OR: [
              { campaignId: null },
              { adSetId: null },
              { campaignId: { not: group.campaignId } },
              { adSetId: { not: group.adSetId } },
            ],
          },
          data: {
            campaignId: group.campaignId,
            adSetId: group.adSetId,
          },
        }),
      ]);
      leadsUpdated += leadResult.count;
      eventsUpdated += eventResult.count;
    }

    if (leadsUpdated > 0 || eventsUpdated > 0) {
      this.logger.log(
        `Meta ad hierarchy reconciled for workspace ${workspaceId}: ${leadsUpdated} leads, ${eventsUpdated} events`,
      );
    }
  }

  private async recordMetaReportingSyncDiagnostics(input: {
    input: MetaStructureSyncInput;
    startedAt: Date;
    result?: MetaStructureSyncResult;
    error?: unknown;
    legacyShadowParity?: LegacyRouteShadowParity | null;
    accountErrors?: Array<
      MetaGraphErrorDetailDto & { adAccountId: string | null }
    >;
  }): Promise<void> {
    const finishedAt = new Date();
    const metaErrors = (input.accountErrors ?? []).slice(0, 20);
    const firstMetaError = metaErrors[0] ?? null;
    const metaErrorText = firstMetaError
      ? `${metaGraphFailureText(firstMetaError, "")} Meta: ${
          firstMetaError.userMessage ?? firstMetaError.message ?? "-"
        }`.slice(0, 1000)
      : null;
    const errorMessage =
      input.error instanceof Error
        ? input.error.message
        : input.error
          ? "Erro desconhecido ao sincronizar relatórios Meta"
          : null;
    // A run where some accounts failed is not a plain success anymore.
    const partial =
      !input.error && (input.result?.accountsFailed ?? 0) > 0;
    const status = input.error ? "error" : partial ? "partial" : "success";
    const providerErrorCode =
      metaGraphProviderErrorCode(firstMetaError) ??
      (input.error || partial ? "MetaReportingSyncError" : null);
    const providerErrorMessage = input.error
      ? [errorMessage, metaErrorText].filter(Boolean).join(" | ")
      : metaErrorText;

    try {
      const integrationLog = await this.prisma.integrationLog.create({
        data: {
          workspaceId: input.input.workspaceId,
          source: "meta",
          operation: "meta.reporting.sync",
          status,
          startedAt: input.startedAt,
          finishedAt,
          durationMs: Math.max(
            0,
            finishedAt.getTime() - input.startedAt.getTime(),
          ),
          // fbtrace_id is Meta's own request id: support can trace the call.
          providerRequestId: firstMetaError?.fbtraceId ?? null,
          httpStatus: firstMetaError?.httpStatus ?? null,
          providerErrorCode,
          providerErrorMessage,
          requestSummary: {
            since: input.input.since,
            until: input.input.until,
            ...(input.input.businessConnectionId
              ? {
                  businessConnectionId: input.input.businessConnectionId,
                  reportingAccountId: input.input.reportingAccountId,
                }
              : {}),
            ...(input.legacyShadowParity
              ? { legacyShadowParity: input.legacyShadowParity }
              : {}),
          } as Prisma.InputJsonValue,
          responseSummary: input.result
            ? ({
                accountsSynced: input.result.accountsSynced,
                accountsFailed: input.result.accountsFailed,
                campaignsSynced: input.result.campaignsSynced,
                adSetsSynced: input.result.adSetsSynced,
                adsSynced: input.result.adsSynced,
                ...(metaErrors.length > 0 ? { metaErrors } : {}),
              } as Prisma.InputJsonValue)
            : ({
                errorMessage,
                ...(metaErrors.length > 0 ? { metaErrors } : {}),
              } as Prisma.InputJsonValue),
        },
      });
      await this.prisma.diagnosticEvent.create({
        data: {
          workspaceId: input.input.workspaceId,
          source: "meta",
          eventType: "meta.reporting.sync",
          severity: input.error ? "error" : partial ? "warning" : "info",
          status,
          occurredAt: finishedAt,
          title: input.error
            ? "Falha na sincronização de relatórios Meta"
            : partial
              ? "Sincronização Meta com contas em erro"
              : "Sincronização de relatórios Meta concluída",
          message: input.error
            ? (providerErrorMessage ?? "A sincronização Meta falhou.")
            : partial
              ? (providerErrorMessage ??
                "Algumas contas Meta falharam na sincronização.")
              : "Campanhas, conjuntos e anúncios Meta foram sincronizados.",
          jobId: null,
          errorCode: providerErrorCode,
          integrationLogId: integrationLog.id,
          summaryPayload: {
            since: input.input.since,
            until: input.input.until,
            status,
            ...(input.input.businessConnectionId
              ? {
                  businessConnectionId: input.input.businessConnectionId,
                  reportingAccountId: input.input.reportingAccountId,
                }
              : {}),
            ...(input.legacyShadowParity
              ? { legacyShadowParity: input.legacyShadowParity }
              : {}),
            ...(input.result
              ? {
                  accountsSynced: input.result.accountsSynced,
                  accountsFailed: input.result.accountsFailed,
                  campaignsSynced: input.result.campaignsSynced,
                  adSetsSynced: input.result.adSetsSynced,
                  adsSynced: input.result.adsSynced,
                }
              : {
                  errorMessage,
                }),
          } as Prisma.InputJsonValue,
        },
      });
    } catch {
      return;
    }
  }

  private async compareLegacyReportingProjection(input: {
    workspaceId: string;
    accessToken: string;
    selectedAdAccountId: string | null;
    accounts: MetaReportingAccountRecord[];
  }): Promise<LegacyRouteShadowParity | null> {
    if (!this.connectionResolver) {
      return null;
    }

    try {
      const projection =
        await this.connectionResolver.getLegacyCompatibilityProjection(
          input.workspaceId,
          "reporting",
        );
      const credentialFingerprintMatch =
        this.encryption.fingerprint(input.accessToken) ===
        projection.credentialFingerprint;
      const adAccountMatch =
        input.selectedAdAccountId === projection.adAccountId &&
        (projection.adAccountId === null ||
          input.accounts.some(
            (account) => account.adAccountId === projection.adAccountId,
          ));
      const parity = credentialFingerprintMatch && adAccountMatch;

      return {
        comparisonStatus: parity ? "matched" : "mismatch",
        credentialFingerprintMatch,
        adAccountMatch,
        pixelMatch: null,
        pageMatch: null,
        parity,
      };
    } catch {
      return {
        comparisonStatus: "unavailable",
        credentialFingerprintMatch: null,
        adAccountMatch: null,
        pixelMatch: null,
        pageMatch: null,
        parity: false,
      };
    }
  }

  async getCampaignReportOverview(
    input: {
      workspaceId: string;
      rangeLabel: string;
      since?: string;
      until?: string;
      includeSummary?: boolean;
      includeDaily?: boolean;
    } & ReportFilterInput,
  ): Promise<ReportOverviewDto> {
    const startedAt = Date.now();
    const whatsappInstance = await this.resolveWhatsappInstance(input);
    const selectedCampaigns = await this.resolveCampaigns(input);
    const selectedCampaignIds = selectedCampaigns.map(
      (campaign) => campaign.campaignId,
    );
    const hierarchyScope = await this.metaHierarchyScope(input);
    const campaignWhere = this.metaSnapshotWhereFromHierarchy(
      hierarchyScope.where,
      input,
    );
    const usesWhatsappDefault =
      (input.whatsappClassification ?? "whatsapp") === "whatsapp";
    const needsChildNameFilter = this.needsCampaignChildNameFilter(input);
    const whatsappAdSetWhere = usesWhatsappDefault ? campaignWhere : null;
    const childWhere =
      whatsappAdSetWhere ?? (needsChildNameFilter ? campaignWhere : null);
    const [campaigns, whatsappAdSets, whatsappAds, funnelStages, deliveredIds] =
      (await Promise.all([
        this.prisma.metaCampaign.findMany({
          where: campaignWhere,
          orderBy: { name: "asc" },
        }),
        childWhere
          ? this.prisma.metaAdSet.findMany({
              where: childWhere,
              orderBy: { name: "asc" },
            })
          : Promise.resolve([]),
        childWhere
          ? this.prisma.metaAd.findMany({
              where: childWhere,
              orderBy: { name: "asc" },
            })
          : Promise.resolve([]),
        this.getFunnelStages(input.workspaceId),
        this.deliveredEntityIds("campaign", input),
      ])) as [
        MetaCampaignRecord[],
        MetaAdSetRecord[],
        MetaAdRecord[],
        FunnelStageConfigurationDto[],
        Set<string> | null,
      ];
    const filteredCampaigns = this.filterCampaignRecords(
      campaigns,
      input,
      whatsappAdSets,
      whatsappAds,
      deliveredIds,
    );
    const campaignIds = filteredCampaigns.map(
      (campaign) => campaign.campaignId,
    );
    const summaryScope = this.summaryMetricScope(input, campaignIds);
    const needsWorkspaceMetrics = input.includeSummary || input.includeDaily;
    const [
      leads,
      workspaceLeads,
      dailyInsights,
      campaignInstanceLeadsResult,
      returningEvents,
      workspaceReturningEvents,
    ] = await Promise.all([
      this.getLeads(input, { campaignIds }),
      needsWorkspaceMetrics
        ? this.getLeads(input, summaryScope)
        : Promise.resolve([]),
      // A period always reads the stored daily rows: they are the only Meta
      // numbers bound to dates (entity columns hold the last sync window).
      input.since &&
      input.until &&
      (selectedCampaignIds.length || campaignIds.length)
        ? (this.prisma.metaCampaignDailyInsight.findMany({
            where: {
              workspaceId: input.workspaceId,
              campaignId: {
                in: selectedCampaignIds.length
                  ? selectedCampaignIds
                  : campaignIds,
              },
              localDate: { gte: input.since, lte: input.until },
            },
            select: {
              campaignId: true,
              localDate: true,
              spendCents: true,
              metaConversationsStarted: true,
            },
          }) as Promise<MetaCampaignDailyInsightRecord[]>)
        : Promise.resolve([] as MetaCampaignDailyInsightRecord[]),
      selectedCampaigns.length > 0
        ? this.getCampaignInstanceLeads({
            workspaceId: input.workspaceId,
            campaignIds: selectedCampaignIds,
            since: input.since,
            until: input.until,
          })
        : Promise.resolve({
            leads: [],
            instanceIdsWithLeads: new Set<string | null>(),
          } satisfies CampaignInstanceLeadsResult),
      this.getReturningLeadEvents(input, { campaignIds }),
      needsWorkspaceMetrics
        ? this.getReturningLeadEvents(input, summaryScope)
        : Promise.resolve([]),
    ]);
    const campaignInstanceLeads = campaignInstanceLeadsResult.leads;
    const [rawConversionLogs, rawWorkspaceConversionLogs] = await Promise.all([
      this.getMetricConversionEvents(
        input,
        { campaignIds },
        this.metricEventLeadIds(leads),
      ),
      needsWorkspaceMetrics
        ? this.getMetricConversionEvents(
            input,
            summaryScope,
            this.metricEventLeadIds(workspaceLeads),
          )
        : Promise.resolve([]),
    ]);
    // Revenue attributed to an ad is converted to its account currency.
    const currencyContext = this.reportCurrencyContext({
      accountCurrencies: hierarchyScope.accountCurrencies,
      campaigns,
      adSets: whatsappAdSets,
      ads: whatsappAds,
    });
    const [conversionLogs, workspaceConversionLogs] =
      await this.convertReportEvents(currencyContext, [
        rawConversionLogs,
        rawWorkspaceConversionLogs,
      ]);
    // "Conversaram mais de uma vez": conversations without a lead id count
    // for every lead of their phone, resolved from the database like the
    // Leads page does (shared helper).
    const leadIdsByPhoneHash = await loadLeadIdsByPhoneHash(
      this.prisma,
      input.workspaceId,
      phoneHashesWithoutLeadId(
        [...conversionLogs, ...workspaceConversionLogs].filter(
          (event) =>
            event.eventName === "LeadSubmitted" &&
            event.status !== "skipped" &&
            event.businessSource?.trim().toLowerCase() !== "organic" &&
            // A rule-sent LeadSubmitted is not a conversation (tarefa 20).
            !isRuleOriginatedTrigger(event.sourceTrigger),
        ),
      ),
    );
    const conversionLogsByCampaign = this.groupByOptionalKey(
      conversionLogs,
      "campaignId",
    );
    const leadsByCampaign = this.groupByOptionalKey(leads, "campaignId");
    const returningEventsByCampaign = this.groupByOptionalKey(
      returningEvents,
      "campaignId",
    );
    const periodRequested = Boolean(input.since && input.until);
    // WhatsApp ad sets/ads keep scoping a mixed campaign's Meta numbers; with
    // a period their spend comes from that period's daily rows, never from
    // the entity columns (totals of the last sync window).
    const [childAdSets, childAds] = !usesWhatsappDefault
      ? [[], []]
      : periodRequested
        ? await this.withPeriodChildMetrics({
            workspaceId: input.workspaceId,
            since: input.since!,
            until: input.until!,
            adSets: whatsappAdSets,
            ads: whatsappAds,
          })
        : [whatsappAdSets, whatsappAds];
    const childMetricByCampaign = this.campaignMetricOverrides(
      childAdSets,
      childAds,
    );
    const dailyMetricByCampaign = this.dailyCampaignMetrics(dailyInsights);
    const expectedDailyDates =
      input.since && input.until
        ? this.reportDateRange(input.since, input.until).length
        : 0;
    const dailyDatesByCampaign = new Map<string, Set<string>>();

    for (const insight of dailyInsights) {
      const dates =
        dailyDatesByCampaign.get(insight.campaignId) ?? new Set<string>();
      dates.add(insight.localDate);
      dailyDatesByCampaign.set(insight.campaignId, dates);
    }
    const dailyComparisonAvailable =
      Boolean(input.includeDaily) &&
      expectedDailyDates > 0 &&
      filteredCampaigns.length > 0 &&
      filteredCampaigns.every(
        (campaign) =>
          dailyDatesByCampaign.get(campaign.campaignId)?.size ===
          expectedDailyDates,
      );
    // With a period, Meta spend/conversations come only from the stored daily
    // rows of that period; a campaign without rows there has no confirmed
    // delivery (0). The entity columns hold the totals of the LAST SYNC
    // WINDOW, not of the requested period: falling back to them froze the
    // values (spend shown for days after the ads stopped, "today" equal to
    // the whole window). Without a period the snapshot stays the source.
    const metricByCampaign = dailyComparisonAvailable
      ? dailyMetricByCampaign
      : periodRequested
        ? this.periodMetricsWithZeros(
            filteredCampaigns.map((campaign) => campaign.campaignId),
            selectedCampaigns.length > 1
              ? new Map([...childMetricByCampaign, ...dailyMetricByCampaign])
              : new Map([...dailyMetricByCampaign, ...childMetricByCampaign]),
          )
        : selectedCampaigns.length > 1
          ? new Map([...childMetricByCampaign, ...dailyMetricByCampaign])
          : childMetricByCampaign;
    const paginated = this.paginateReportRows(
      filteredCampaigns,
      input,
      (campaign) => ({
        ...this.toReportRow(
          campaign,
          conversionLogsByCampaign.get(campaign.campaignId) ?? [],
          leadsByCampaign.get(campaign.campaignId) ?? [],
          funnelStages,
          metricByCampaign.get(campaign.campaignId),
          returningEventsByCampaign.get(campaign.campaignId) ?? [],
          leadIdsByPhoneHash,
        ),
        currency: currencyContext.accountCurrency(campaign.adAccountId),
        ...rowExchangeRateFields(
          conversionLogsByCampaign.get(campaign.campaignId) ?? [],
        ),
      }),
    );
    const rows = paginated.items;
    const workspaceMeta = filteredCampaigns.reduce(
      (totals, campaign) => {
        const metricOverride = metricByCampaign.get(campaign.campaignId);

        totals.spendCents += metricOverride?.spendCents ?? campaign.spendCents;
        totals.metaConversationsStarted +=
          metricOverride?.metaConversationsStarted ??
          campaign.metaConversationsStarted;

        return totals;
      },
      { spendCents: 0, metaConversationsStarted: 0 },
    );
    const totals = this.calculateMetrics({
      funnelStages,
      spendCents: workspaceMeta.spendCents,
      metaConversationsStarted: workspaceMeta.metaConversationsStarted,
      events: conversionLogs,
      leads,
      returningEvents,
      leadIdsByPhoneHash,
      scope: {},
    });
    const summary: CampaignReportRowDto | undefined = input.includeSummary
      ? {
          id: "workspace_summary",
          name: "Resumo do workspace",
          status: filteredCampaigns.some(
            (campaign) => this.toReportStatus(campaign.status) === "active",
          )
            ? "active"
            : "unknown",
          ...this.calculateMetrics({
            funnelStages,
            spendCents: workspaceMeta.spendCents,
            metaConversationsStarted: workspaceMeta.metaConversationsStarted,
            events: workspaceConversionLogs,
            leads: workspaceLeads,
            returningEvents: workspaceReturningEvents,
            leadIdsByPhoneHash,
            scope: {},
          }),
        }
      : undefined;
    // Never sum different currencies: one group per currency with activity.
    const campaignCurrencyEntities: CurrencyEntity[] = filteredCampaigns.map(
      (campaign) => {
        const metricOverride = metricByCampaign.get(campaign.campaignId);

        return {
          currency: currencyContext.accountCurrency(campaign.adAccountId),
          adAccountId: campaign.adAccountId ?? null,
          spendCents: metricOverride?.spendCents ?? campaign.spendCents,
          metaConversationsStarted:
            metricOverride?.metaConversationsStarted ??
            campaign.metaConversationsStarted,
        };
      },
    );
    const totalsCurrency = await this.currencyBreakdown({
      workspaceId: input.workspaceId,
      context: currencyContext,
      funnelStages,
      entities: campaignCurrencyEntities,
      events: conversionLogs,
      leads,
      returningEvents,
      leadIdsByPhoneHash,
    });
    const summaryCurrency = summary
      ? await this.currencyBreakdown({
          workspaceId: input.workspaceId,
          context: currencyContext,
          funnelStages,
          entities: campaignCurrencyEntities,
          events: workspaceConversionLogs,
          leads: workspaceLeads,
          returningEvents: workspaceReturningEvents,
          leadIdsByPhoneHash,
        })
      : null;
    const reportCurrency =
      totalsCurrency.currency &&
      (!summaryCurrency || summaryCurrency.currency === totalsCurrency.currency)
        ? totalsCurrency.currency
        : null;
    // `currency: null` always comes with `byCurrency`: when only the summary
    // mixes currencies (e.g. an organic sale in USD), the single-currency
    // totals become their one group.
    const totalsByCurrency =
      totalsCurrency.byCurrency ??
      (reportCurrency === null && totalsCurrency.currency
        ? [
            {
              ...totals,
              currency: totalsCurrency.currency,
              adAccountIds: [
                ...new Set(
                  campaignCurrencyEntities
                    .filter(
                      (entity) => entity.currency === totalsCurrency.currency,
                    )
                    .map((entity) => entity.adAccountId)
                    .filter((id): id is string => Boolean(id)),
                ),
              ],
              exchangeRateMissing: totalsCurrency.exchangeRateMissing,
              unconvertedRevenue: totalsCurrency.unconvertedRevenue,
            },
          ]
        : undefined);
    const summaryByCurrency =
      summaryCurrency?.byCurrency ??
      (reportCurrency === null && summary && summaryCurrency?.currency
        ? (() => {
            const {
              id: _id,
              name: _name,
              status: _status,
              ...summaryMetrics
            } = summary;

            return [
              {
                ...summaryMetrics,
                currency: summaryCurrency.currency,
                adAccountIds: [
                  ...new Set(
                    campaignCurrencyEntities
                      .filter(
                        (entity) =>
                          entity.currency === summaryCurrency.currency,
                      )
                      .map((entity) => entity.adAccountId)
                      .filter((id): id is string => Boolean(id)),
                  ),
                ],
                exchangeRateMissing: summaryCurrency.exchangeRateMissing,
                unconvertedRevenue: summaryCurrency.unconvertedRevenue,
              },
            ];
          })()
        : undefined);
    const dailyComparison =
      input.includeDaily && input.since && input.until
        ? this.dailyComparison({
            dailyInsights,
            events: workspaceConversionLogs,
            leads: workspaceLeads,
            returningEvents: workspaceReturningEvents,
            since: input.since,
            until: input.until,
          })
        : undefined;
    // The separate "Lead event" series only exists when the Lead is sent
    // later than the entry: the rule override mode of the period (PR #155),
    // the same mode that dates the leads novos of this report.
    const dailyComparisonLeadEventDeferred = dailyComparison
      ? await this.ruleOverrideMode(input)
      : false;

    const metaSyncCoverage = await this.getMetaSyncCoverage(
      input.workspaceId,
      input.since,
    );
    const metaMetricsScope =
      selectedCampaigns.length > 0
        ? this.campaignMetaMetricsScope({
            whatsappInstanceId: whatsappInstance?.id,
            instanceIdsWithLeads:
              campaignInstanceLeadsResult.instanceIdsWithLeads,
            hasInsightRows: dailyInsights.length > 0,
          })
        : whatsappInstance
          ? ("ad_account" as const)
          : undefined;

    this.logReportRead("campaigns", startedAt, {
      returned: rows.length,
      total: filteredCampaigns.length,
    });

    return {
      workspaceId: input.workspaceId,
      rangeLabel: input.rangeLabel,
      since: input.since ?? null,
      until: input.until ?? null,
      campaigns: rows,
      ...(metaSyncCoverage ? { metaSyncCoverage } : {}),
      ...(summary
        ? {
            summary: {
              ...summary,
              ...(summaryCurrency?.currency
                ? { currency: summaryCurrency.currency }
                : {}),
              ...(summaryCurrency?.exchangeRateMissing
                ? {
                    exchangeRateMissing: true,
                    unconvertedRevenue: summaryCurrency.unconvertedRevenue,
                  }
                : {}),
            },
          }
        : {}),
      totals,
      ...this.currencyFields({
        ...totalsCurrency,
        currency: reportCurrency,
        ...(totalsByCurrency ? { byCurrency: totalsByCurrency } : {}),
      }),
      ...(summaryByCurrency ? { summaryByCurrency } : {}),
      ...(dailyComparison ? { dailyComparison } : {}),
      ...(input.includeDaily ? { dailyComparisonAvailable } : {}),
      ...(dailyComparison ? { dailyComparisonLeadEventDeferred } : {}),
      ...(paginated.pagination ? { pagination: paginated.pagination } : {}),
      ...(whatsappInstance || selectedCampaigns.length > 0
        ? {
            filters: {
              ...(whatsappInstance
                ? {
                    whatsappInstanceId: whatsappInstance.id,
                    whatsappInstanceName: whatsappInstance.name,
                  }
                : {}),
              ...(selectedCampaigns.length === 1
                ? {
                    campaignId: selectedCampaigns[0]!.campaignId,
                    campaignName: selectedCampaigns[0]!.name,
                  }
                : {}),
              ...(selectedCampaigns.length > 0
                ? {
                    campaignIds: selectedCampaignIds,
                    campaignNames: selectedCampaigns.map(
                      (campaign) => campaign.name,
                    ),
                  }
                : {}),
            },
            ...(selectedCampaigns.length > 0 ? { campaignInstanceLeads } : {}),
            ...(metaMetricsScope ? { metaMetricsScope } : {}),
          }
        : {}),
    };
  }

  async getCampaignOptions(input: {
    workspaceId: string;
    since?: string;
    until?: string;
    businessId?: string;
    adAccountId?: string;
    adAccountIds?: string[];
  }): Promise<CampaignOptionsResponseDto> {
    const campaignWhere = this.metaSnapshotWhereFromHierarchy(
      await this.metaHierarchyWhere(input),
      input,
    );
    const [campaigns, deliveredIds] = await Promise.all([
      this.prisma.metaCampaign.findMany({
        where: campaignWhere,
        orderBy: { name: "asc" },
      }) as Promise<MetaCampaignRecord[]>,
      this.deliveredEntityIds("campaign", {
        ...input,
        delivery: "had_delivery",
      }),
    ]);
    const campaignIds = campaigns.map((campaign) => campaign.campaignId);
    let leadGroups: CampaignInstanceLeadGroup[] = [];

    if (campaignIds.length) {
      const groups = await this.prisma.lead.groupBy({
        by: ["campaignId", "whatsappInstanceId"],
        where: {
          workspaceId: input.workspaceId,
          campaignId: { in: campaignIds },
          ...this.leadPeriodWhere(input),
        },
        _count: { _all: true },
      });
      leadGroups = groups as CampaignInstanceLeadGroup[];
    }
    const leadsByCampaign = new Map<string, Record<string, number>>();

    for (const group of leadGroups) {
      if (!group.campaignId || !group.whatsappInstanceId) {
        continue;
      }

      const leadsByInstance = leadsByCampaign.get(group.campaignId) ?? {};
      leadsByInstance[group.whatsappInstanceId] = group._count._all;
      leadsByCampaign.set(group.campaignId, leadsByInstance);
    }

    return {
      campaigns: campaigns
        .filter(
          (campaign) =>
            deliveredIds?.has(campaign.campaignId) ||
            Boolean(leadsByCampaign.get(campaign.campaignId)),
        )
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, 500)
        .flatMap((campaign) =>
          campaign.businessId && campaign.adAccountId
            ? [
                {
                  id: campaign.campaignId,
                  name: campaign.name,
                  status: this.toCampaignOptionStatus(campaign.status),
                  businessId: campaign.businessId,
                  adAccountId: campaign.adAccountId,
                  leadsByInstance:
                    leadsByCampaign.get(campaign.campaignId) ?? {},
                },
              ]
            : [],
        ),
    };
  }

  /**
   * Cobertura dos dados da Meta para os avisos de Visão Geral e Relatórios.
   * Duas leituras baratas (contas ativas + MIN indexado de localDate por
   * conta). Nunca derruba o relatório: sem cobertura calculável, devolve
   * undefined e a tela simplesmente não avisa. Conta com
   * `reportingSyncBlockedAt` (disjuntor da Fase 6.4) aparece como "bloqueada".
   */
  async getMetaSyncCoverage(
    workspaceId: string,
    since?: string,
    now: Date = new Date(),
  ): Promise<MetaSyncCoverageDto | undefined> {
    try {
      const [accounts, mins] = await Promise.all([
        this.prisma.metaReportingAccount.findMany({
          where: { workspaceId, active: true },
          select: {
            adAccountId: true,
            adAccountName: true,
            syncStatus: true,
            syncError: true,
            lastSyncedAt: true,
            reportingSyncBlockedAt: true,
            createdAt: true,
          },
        }),
        this.prisma.metaCampaignDailyInsight.groupBy({
          by: ["adAccountId"],
          where: { workspaceId },
          _min: { localDate: true },
        }),
      ]);

      return buildMetaSyncCoverage({
        accounts: accounts as MetaCoverageAccount[],
        minDates: (
          mins as Array<{
            adAccountId: string;
            _min: { localDate: string | null };
          }>
        ).map((row) => ({
          adAccountId: row.adAccountId,
          localDate: row._min.localDate,
        })),
        since,
        now,
      });
    } catch (error) {
      this.logger.warn(
        `Cobertura da Meta indisponível (${error instanceof Error ? error.name : typeof error})`,
      );

      return undefined;
    }
  }

  async getConversionEventAudit(input: {
    workspaceId: string;
    rangeLabel: string;
    since?: string;
    until?: string;
    eventName?: string;
    deliveryState?: ConversionAuditDeliveryStateDto;
    source?: ConversionAuditSourceDto;
    page: number;
    pageSize: number;
  }): Promise<ConversionAuditOverviewDto> {
    const where = this.conversionAuditWhere(input);
    const [events, statusGroups, funnelStages, metaAuthRetryable, rejected] =
      await Promise.all([
      this.prisma.conversionEventLog.findMany({
        where,
        orderBy: [{ eventOccurredAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
        select: {
          id: true,
          eventName: true,
          leadId: true,
          phoneHash: true,
          sourceTrigger: true,
          campaignId: true,
          adSetId: true,
          adId: true,
          ctwaClid: true,
          pixelId: true,
          pageId: true,
          eventOccurredAt: true,
          sentAt: true,
          status: true,
          providerResponseSummary: true,
          errorCode: true,
          errorMessage: true,
          valueCents: true,
          valueSource: true,
          createdAt: true,
          sourcePayload: true,
        },
      }) as Promise<ConversionAuditEventRecord[]>,
      this.prisma.conversionEventLog.groupBy({
        by: ["status"],
        where,
        _count: { _all: true },
      }),
      this.getFunnelStages(input.workspaceId),
      // "Reenviar bloqueados" also covers Meta login failures (code 190/102)
      // still inside Meta's 7-day window: they count toward the button.
      this.prisma.conversionEventLog.count({
        where: { AND: [where, retryableMetaAuthFailureConversionEventWhere()] },
      }),
      // "Reenviar recusados" (1.3.1): recusas corrigíveis dentro dos 7 dias.
      this.fixableRejectedConversionEventIds(where),
    ]);
    const eventLabels = new Map<string, string>(
      funnelStages.map((stage) => [stage.eventName, stage.label]),
    );
    const context = await this.conversionAuditContext(
      input.workspaceId,
      events,
    );
    const statusCounts = new Map(
      statusGroups.map((group) => [group.status, group._count._all]),
    );
    const total = statusGroups.reduce(
      (sum, group) => sum + group._count._all,
      0,
    );
    const summary = {
      total,
      sent: this.conversionAuditStateCount(statusCounts, "sent"),
      queued: this.conversionAuditStateCount(statusCounts, "queued"),
      blocked: this.conversionAuditStateCount(statusCounts, "blocked"),
      failed: this.conversionAuditStateCount(statusCounts, "failed"),
      notEligible: this.conversionAuditStateCount(statusCounts, "not_eligible"),
      shadowObserved: this.conversionAuditStateCount(statusCounts, "shadow"),
      historical: this.conversionAuditStateCount(statusCounts, "historical"),
      discarded: this.conversionAuditStateCount(statusCounts, "discarded"),
      metaAuthRetryable,
      metaRejectedRetryable: rejected.length,
    };

    return {
      workspaceId: input.workspaceId,
      rangeLabel: input.rangeLabel,
      summary,
      pagination: {
        page: input.page,
        pageSize: input.pageSize,
        totalItems: total,
        totalPages: Math.ceil(total / input.pageSize),
      },
      events: events.map((event) =>
        this.conversionAuditEventDto(event, eventLabels, context),
      ),
      // Todo evento configurado no workspace precisa aparecer no filtro, na
      // mesma ordem do funil. Escopo: funnelStages ja vem por workspaceId.
      availableEvents: funnelStages.map((stage) => ({
        eventName: stage.eventName,
        label: stage.label,
      })),
    };
  }

  async getBlockedConversionEventRetryIds(
    input: ConversionAuditFilters,
  ): Promise<string[]> {
    const events = await this.prisma.conversionEventLog.findMany({
      where: {
        AND: [
          this.conversionAuditWhere(input),
          retryBlockedConversionEventWhere,
        ],
      },
      orderBy: [{ eventOccurredAt: "desc" }, { id: "desc" }],
      take: BLOCKED_CONVERSION_RETRY_LIMIT,
      select: { id: true },
    });

    return events.map((event) => event.id);
  }

  /** Ids do "Reenviar recusados" (até 500), com os filtros da tela. */
  async getRejectedConversionEventRetryIds(
    input: ConversionAuditFilters,
  ): Promise<string[]> {
    return (
      await this.fixableRejectedConversionEventIds(
        this.conversionAuditWhere(input),
      )
    ).slice(0, BLOCKED_CONVERSION_RETRY_LIMIT);
  }

  /**
   * Recusas corrigíveis (código 100, 10, 200-299 ou recusa antiga sem
   * código) dentro dos 7 dias: o filtro do código é em JS, sobre os
   * candidatos da janela.
   */
  private async fixableRejectedConversionEventIds(
    where: Prisma.ConversionEventLogWhereInput,
  ): Promise<string[]> {
    const candidates = await this.prisma.conversionEventLog.findMany({
      where: { AND: [where, fixableMetaRejectionCandidateWhere()] },
      orderBy: [{ eventOccurredAt: "desc" }, { id: "desc" }],
      take: REJECTED_RETRY_CANDIDATE_LIMIT,
      select: { id: true, providerResponseSummary: true },
    });

    return candidates
      .filter((event) =>
        isFixableMetaRejectionResponse(event.providerResponseSummary),
      )
      .map((event) => event.id);
  }

  async getConversionEventAuditDetail(input: {
    workspaceId: string;
    eventId: string;
  }): Promise<ConversionAuditEventDetailDto> {
    const event = (await this.prisma.conversionEventLog.findFirst({
      where: {
        id: input.eventId,
        workspaceId: input.workspaceId,
      },
      select: {
        id: true,
        workspaceId: true,
        eventName: true,
        leadId: true,
        phoneHash: true,
        sourceTrigger: true,
        campaignId: true,
        adSetId: true,
        adId: true,
        pixelId: true,
        pageId: true,
        eventId: true,
        dedupeKey: true,
        sourceEventId: true,
        ctwaClid: true,
        eventOccurredAt: true,
        sentAt: true,
        status: true,
        sourcePayload: true,
        providerRequestPayload: true,
        providerResponseSummary: true,
        customData: true,
        valueCents: true,
        valueSource: true,
        currency: true,
        contentName: true,
        errorCode: true,
        errorMessage: true,
        createdAt: true,
      },
    })) as ConversionAuditEventDetailRecord | null;

    if (!event) {
      throw new NotFoundException("Evento de conversão não encontrado");
    }

    const [funnelStages, ingestionRecord, context] = await Promise.all([
      this.getFunnelStages(input.workspaceId),
      this.prisma.externalIngestionRecord.findFirst({
        where: {
          workspaceId: input.workspaceId,
          conversionEventLogId: event.id,
        },
        orderBy: { lastReceivedAt: "desc" },
        select: {
          summaryPayload: true,
          errorCode: true,
          errorMessage: true,
        },
      }),
      this.conversionAuditContext(input.workspaceId, [event]),
    ]);
    const eventLabels = new Map<string, string>(
      funnelStages.map((stage) => [stage.eventName, stage.label]),
    );
    const base = this.conversionAuditEventDto(event, eventLabels, context);
    const sourceSnapshot = this.conversionAuditSourceSnapshot(
      event,
      ingestionRecord?.summaryPayload,
    );
    const storedRequest = this.conversionAuditObject(
      event.providerRequestPayload,
    );
    const reconstructedRequest = storedRequest
      ? null
      : this.reconstructMetaCapiRequest(event);
    const response = this.conversionAuditObject(event.providerResponseSummary);
    const missingFields = this.conversionAuditMissingFields(event);
    // "Enviar para" do Reenviar recusado: os pixels configurados da conta.
    // O destino CTWA do número é refeito no reenvio, sem escolha.
    const retryDestinations =
      base.canRetryRejected && !hasPinnedCtwaDestination(event.sourcePayload)
        ? await this.prisma.metaConversionDestination.findMany({
            where: { workspaceId: input.workspaceId, status: "configured" },
            orderBy: { updatedAt: "desc" },
            select: {
              id: true,
              pixelId: true,
              pixelName: true,
              pageName: true,
            },
          })
        : undefined;
    const reasonCode =
      event.errorCode ??
      ingestionRecord?.errorCode ??
      this.conversionAuditInferredReasonCode(event, missingFields);

    return {
      ...base,
      reasonCode,
      reason: reasonCode
        ? this.conversionAuditEventError(event, reasonCode)
        : missingFields.length
          ? this.conversionAuditMissingFieldsReason(missingFields)
          : null,
      missingFields,
      ...(retryDestinations ? { retryDestinations } : {}),
      sourceSnapshot,
      valueCorrection: this.conversionAuditValueCorrection(event),
      metaRequest: storedRequest
        ? {
            mode: "stored",
            label: "Payload exato armazenado no envio",
            payload: storedRequest,
          }
        : reconstructedRequest
          ? {
              mode: "reconstructed",
              label: "Payload reconstruído a partir do evento histórico",
              payload: reconstructedRequest,
            }
          : {
              mode: "unavailable",
              label: "Payload de envio indisponível",
              payload: null,
            },
      metaResponse: response
        ? {
            mode: "stored",
            label: "Resposta armazenada da Meta",
            payload: response,
          }
        : {
            mode: "unavailable",
            label: "Nenhuma resposta da Meta armazenada",
            payload: null,
          },
    };
  }

  async saveWhatsappClassificationOverride(input: {
    workspaceId: string;
    actorUserId: string | null;
    level: WhatsappOverrideLevel;
    id: string;
    override: WhatsappManualOverride | null;
  }): Promise<{
    ok: true;
    whatsappClassification: WhatsappClassification;
  }> {
    const data = input.override
      ? {
          classificationOverride: input.override,
          whatsappClassification: input.override,
          classificationSource: "manual",
        }
      : await this.resetWhatsappClassificationData(input);
    let result: { count: number };

    if (input.level === "campaign") {
      result = await this.prisma.metaCampaign.updateMany({
        where: { workspaceId: input.workspaceId, campaignId: input.id },
        data,
      });
    } else if (input.level === "adset") {
      result = await this.prisma.metaAdSet.updateMany({
        where: { workspaceId: input.workspaceId, adSetId: input.id },
        data,
      });
    } else {
      result = await this.prisma.metaAd.updateMany({
        where: { workspaceId: input.workspaceId, adId: input.id },
        data,
      });
    }

    if (result.count === 0) {
      throw new NotFoundException("Classificação Meta não encontrada");
    }

    await this.prisma.auditLog.create({
      data: {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        actorType: input.actorUserId ? "user" : "system",
        action: "meta.whatsapp_classification.override_updated",
        targetType: input.level,
        targetId: input.id,
        reason: null,
        sourceIp: null,
        resultStatus: "success",
        beforeSummary: undefined,
        afterSummary: {
          override: input.override,
        } as Prisma.InputJsonValue,
      },
    });

    return {
      ok: true,
      whatsappClassification: data.whatsappClassification,
    };
  }

  async updateMetaEntityStatus(
    input: MetaEntityStatusUpdateInputDto & {
      workspaceId: string;
      actorUserId: string | null;
    },
  ): Promise<MetaEntityMutationResultDto> {
    let entity: {
      adAccountId: string | null;
      status: string | null;
    } | null;

    if (input.level === "campaign") {
      entity = await this.prisma.metaCampaign.findFirst({
        where: { workspaceId: input.workspaceId, campaignId: input.id },
        select: { adAccountId: true, status: true },
      });
    } else if (input.level === "adset") {
      entity = await this.prisma.metaAdSet.findFirst({
        where: { workspaceId: input.workspaceId, adSetId: input.id },
        select: { adAccountId: true, status: true },
      });
    } else {
      entity = await this.prisma.metaAd.findFirst({
        where: { workspaceId: input.workspaceId, adId: input.id },
        select: { adAccountId: true, status: true },
      });
    }

    if (!entity) {
      throw new NotFoundException("Item Meta não encontrado");
    }

    const currentStatus = this.mutableMetaStatus(entity.status);

    if (!currentStatus) {
      throw new BadRequestException(
        "Este item não pode ser ativado ou pausado no estado atual",
      );
    }

    if (currentStatus !== input.expectedStatus) {
      throw new ConflictException(
        "O status mudou desde a última atualização. Sincronize e tente novamente",
      );
    }

    if (currentStatus === input.targetStatus) {
      return { ok: true, level: input.level, id: input.id };
    }

    const accessToken = await this.metaMutationAccessToken(
      input.workspaceId,
      entity.adAccountId,
    );

    try {
      await this.metaAdapter.updateEntityStatus({
        accessToken,
        id: input.id,
        status: input.targetStatus,
      });
    } catch (error) {
      await this.recordMetaEntityMutationFailure({
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        action: "meta.entity.status_updated",
        level: input.level,
        id: input.id,
        before: { status: currentStatus },
        after: { status: input.targetStatus },
        error,
      });
      throw new BadRequestException(
        "A Meta não confirmou a alteração de status. Sincronize e tente novamente",
      );
    }

    try {
      if (input.level === "campaign") {
        await this.prisma.metaCampaign.updateMany({
          where: { workspaceId: input.workspaceId, campaignId: input.id },
          data: { status: input.targetStatus },
        });
      } else if (input.level === "adset") {
        await this.prisma.metaAdSet.updateMany({
          where: { workspaceId: input.workspaceId, adSetId: input.id },
          data: { status: input.targetStatus },
        });
      } else {
        await this.prisma.metaAd.updateMany({
          where: { workspaceId: input.workspaceId, adId: input.id },
          data: { status: input.targetStatus },
        });
      }
    } catch (error) {
      this.logger.error(
        `Status alterado na Meta sem atualizar snapshot local: ${this.errorMessage(error)}`,
      );
      throw new ConflictException(
        "A Meta confirmou a alteração, mas o painel precisa ser sincronizado",
      );
    }

    await this.recordMetaEntityMutationSuccess({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      action: "meta.entity.status_updated",
      level: input.level,
      id: input.id,
      before: { status: currentStatus },
      after: { status: input.targetStatus },
    });

    return { ok: true, level: input.level, id: input.id };
  }

  async updateMetaEntityBudget(
    input: MetaBudgetUpdateInputDto & {
      workspaceId: string;
      actorUserId: string | null;
    },
  ): Promise<MetaEntityMutationResultDto> {
    let adAccountId: string | null = null;
    let currentBudgetCents: number | null = null;

    if (input.level === "campaign") {
      const campaign = await this.prisma.metaCampaign.findFirst({
        where: { workspaceId: input.workspaceId, campaignId: input.id },
        select: {
          adAccountId: true,
          dailyBudgetCents: true,
          lifetimeBudgetCents: true,
        },
      });

      if (!campaign) {
        throw new NotFoundException("Campanha Meta não encontrada");
      }

      adAccountId = campaign.adAccountId;
      currentBudgetCents =
        input.budgetType === "daily"
          ? campaign.dailyBudgetCents
          : campaign.lifetimeBudgetCents;
    } else {
      const adSet = await this.prisma.metaAdSet.findFirst({
        where: { workspaceId: input.workspaceId, adSetId: input.id },
        select: {
          adAccountId: true,
          campaignId: true,
          dailyBudgetCents: true,
          lifetimeBudgetCents: true,
        },
      });

      if (!adSet) {
        throw new NotFoundException("Conjunto Meta não encontrado");
      }

      const parentCampaign = await this.prisma.metaCampaign.findFirst({
        where: {
          workspaceId: input.workspaceId,
          campaignId: adSet.campaignId,
        },
        select: { dailyBudgetCents: true, lifetimeBudgetCents: true },
      });

      if (
        parentCampaign &&
        (parentCampaign.dailyBudgetCents !== null ||
          parentCampaign.lifetimeBudgetCents !== null)
      ) {
        throw new BadRequestException(
          "O orçamento deste conjunto é controlado pela campanha",
        );
      }

      adAccountId = adSet.adAccountId;
      currentBudgetCents =
        input.budgetType === "daily"
          ? adSet.dailyBudgetCents
          : adSet.lifetimeBudgetCents;
    }

    if (currentBudgetCents === null) {
      throw new BadRequestException(
        "Nenhum orçamento editável foi encontrado neste nível",
      );
    }

    if (currentBudgetCents !== input.expectedBudgetCents) {
      throw new ConflictException(
        "O orçamento mudou desde a última atualização. Sincronize e tente novamente",
      );
    }

    if (currentBudgetCents === input.budgetCents) {
      return { ok: true, level: input.level, id: input.id };
    }

    const accessToken = await this.metaMutationAccessToken(
      input.workspaceId,
      adAccountId,
    );

    try {
      await this.metaAdapter.updateEntityBudget({
        accessToken,
        id: input.id,
        budgetType: input.budgetType,
        budgetCents: input.budgetCents,
      });
    } catch (error) {
      await this.recordMetaEntityMutationFailure({
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        action: "meta.entity.budget_updated",
        level: input.level,
        id: input.id,
        before: {
          budgetType: input.budgetType,
          budgetCents: currentBudgetCents,
        },
        after: {
          budgetType: input.budgetType,
          budgetCents: input.budgetCents,
        },
        error,
      });
      throw new BadRequestException(
        "A Meta não confirmou a alteração de orçamento. Sincronize e tente novamente",
      );
    }

    const data =
      input.budgetType === "daily"
        ? { dailyBudgetCents: input.budgetCents }
        : { lifetimeBudgetCents: input.budgetCents };

    try {
      if (input.level === "campaign") {
        await this.prisma.metaCampaign.updateMany({
          where: { workspaceId: input.workspaceId, campaignId: input.id },
          data,
        });
      } else {
        await this.prisma.metaAdSet.updateMany({
          where: { workspaceId: input.workspaceId, adSetId: input.id },
          data,
        });
      }
    } catch (error) {
      this.logger.error(
        `Orcamento alterado na Meta sem atualizar snapshot local: ${this.errorMessage(error)}`,
      );
      throw new ConflictException(
        "A Meta confirmou a alteração, mas o painel precisa ser sincronizado",
      );
    }

    await this.recordMetaEntityMutationSuccess({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      action: "meta.entity.budget_updated",
      level: input.level,
      id: input.id,
      before: {
        budgetType: input.budgetType,
        budgetCents: currentBudgetCents,
      },
      after: {
        budgetType: input.budgetType,
        budgetCents: input.budgetCents,
      },
    });

    return { ok: true, level: input.level, id: input.id };
  }

  private async resetWhatsappClassificationData(input: {
    workspaceId: string;
    level: WhatsappOverrideLevel;
    id: string;
  }): Promise<WhatsappOverrideUpdateData> {
    if (input.level === "campaign") {
      return this.resetCampaignWhatsappClassification(
        input.workspaceId,
        input.id,
      );
    }

    if (input.level === "adset") {
      return this.resetAdSetWhatsappClassification(input.workspaceId, input.id);
    }

    return this.resetAdWhatsappClassification(input.workspaceId, input.id);
  }

  private async resetCampaignWhatsappClassification(
    workspaceId: string,
    campaignId: string,
  ): Promise<WhatsappOverrideUpdateData> {
    const campaign = await this.prisma.metaCampaign.findFirst({
      where: { workspaceId, campaignId },
      select: { campaignId: true },
    });

    if (!campaign) {
      throw new NotFoundException("Classificação Meta não encontrada");
    }

    const [adSets, ads] = (await Promise.all([
      this.prisma.metaAdSet.findMany({
        where: { workspaceId, campaignId },
        select: { whatsappClassification: true },
      }),
      this.prisma.metaAd.findMany({
        where: { workspaceId, campaignId },
        select: { whatsappClassification: true },
      }),
    ])) as [
      Array<{ whatsappClassification: WhatsappClassification }>,
      Array<{ whatsappClassification: WhatsappClassification }>,
    ];
    const whatsappClassification = this.campaignClassificationFromChildren([
      ...adSets,
      ...ads,
    ]);
    const source =
      whatsappClassification === "not_whatsapp"
        ? "children:no_signal"
        : "children";

    return {
      classificationOverride: null,
      whatsappClassification,
      classificationSource: `auto_reset:${source}`,
    };
  }

  private async resetAdSetWhatsappClassification(
    workspaceId: string,
    adSetId: string,
  ): Promise<WhatsappOverrideUpdateData> {
    const adSet = (await this.prisma.metaAdSet.findFirst({
      where: { workspaceId, adSetId },
      select: { destinationType: true },
    })) as Pick<MetaAdSetRecord, "destinationType"> | null;

    if (!adSet) {
      throw new NotFoundException("Classificação Meta não encontrada");
    }

    const result = this.whatsappClassifier.classify({
      destinationType: adSet.destinationType ?? null,
      callToActionType: null,
      hasLeadEvidence: await this.hasLeadEvidence({ workspaceId, adSetId }),
      override: null,
    });

    return {
      classificationOverride: null,
      whatsappClassification: result.classification,
      classificationSource: `auto_reset:${result.source}`,
    };
  }

  private async resetAdWhatsappClassification(
    workspaceId: string,
    adId: string,
  ): Promise<WhatsappOverrideUpdateData> {
    const ad = (await this.prisma.metaAd.findFirst({
      where: { workspaceId, adId },
      select: {
        adSetId: true,
        destinationType: true,
        callToActionType: true,
      },
    })) as Pick<
      MetaAdRecord,
      "adSetId" | "destinationType" | "callToActionType"
    > | null;

    if (!ad) {
      throw new NotFoundException("Classificação Meta não encontrada");
    }

    const parentAdSet = ad.destinationType
      ? null
      : ((await this.prisma.metaAdSet.findFirst({
          where: { workspaceId, adSetId: ad.adSetId },
          select: { destinationType: true },
        })) as Pick<MetaAdSetRecord, "destinationType"> | null);
    const result = this.whatsappClassifier.classify({
      destinationType:
        ad.destinationType ?? parentAdSet?.destinationType ?? null,
      callToActionType: ad.callToActionType ?? null,
      hasLeadEvidence: await this.hasLeadEvidence({ workspaceId, adId }),
      override: null,
    });

    return {
      classificationOverride: null,
      whatsappClassification: result.classification,
      classificationSource: `auto_reset:${result.source}`,
    };
  }

  async getCampaignReportCsv(
    input: {
      workspaceId: string;
      rangeLabel: string;
      since?: string;
      until?: string;
    } & ReportFilterInput,
  ): Promise<ReportCsvResult> {
    const report = await this.getCampaignReportOverview({
      ...input,
      includeDaily: Boolean(input.since && input.until),
    });
    const rows = [
      [
        "Campanha",
        "Status",
        "Investimento",
        "Conversas Meta",
        "Leads novos",
        "Leads que voltaram",
        "Leads organicos",
        "Total recebido",
        "Taxa de rastreio",
        "QualifiedLead",
        "Compras",
        "Primeiras compras",
        "Recompras",
        "Receita total",
        "ROAS aquisicao",
        "ROAS com recompra",
        // Last column, so spreadsheets built on the old layout keep working.
        "Moeda",
        // "BRL 100.00; USD 5.00": sales out of the revenue for lack of a rate.
        "Receita sem cotacao",
      ],
      ...report.campaigns.map((campaign) => [
        campaign.name,
        campaign.status,
        this.centsToDecimal(campaign.spendCents),
        String(campaign.metaConversationsStarted),
        String(campaign.realConversations),
        String(campaign.returningLeads ?? 0),
        String(campaign.organicLeads),
        String(campaign.totalReceived),
        campaign.trackingRate === null ? "" : String(campaign.trackingRate),
        String(campaign.qualifiedLead),
        String(campaign.purchases),
        String(campaign.firstPurchases),
        String(campaign.repurchases),
        this.centsToDecimal(campaign.totalRevenueCents),
        campaign.roasAcquisition === null
          ? ""
          : String(campaign.roasAcquisition),
        campaign.roasWithRepurchase === null
          ? ""
          : String(campaign.roasWithRepurchase),
        campaign.currency ?? report.currency ?? DEFAULT_CURRENCY_CODE,
        (campaign.unconvertedRevenue ?? [])
          .map(
            (item) => `${item.currency} ${this.centsToDecimal(item.valueCents)}`,
          )
          .join("; "),
      ]),
    ];

    return {
      filename: this.csvFilename(input),
      content: `${rows.map((row) => row.map(this.csvCell).join(",")).join("\n")}\n`,
    };
  }

  async getAdSetReportOverview(
    input: {
      workspaceId: string;
      rangeLabel: string;
      since?: string;
      until?: string;
    } & ReportFilterInput,
  ): Promise<AdSetReportOverviewDto> {
    const startedAt = Date.now();
    const hierarchyScope = await this.metaHierarchyScope(input);
    const hierarchyWhere = hierarchyScope.where;
    const snapshotWhere = this.metaSnapshotWhereFromHierarchy(
      hierarchyWhere,
      input,
    );
    const adSetWhere = {
      ...snapshotWhere,
      ...(input.adSetId ? { adSetId: input.adSetId } : {}),
    };
    const shouldLoadAdsForNameFilter = this.reportNameScope(input) === "ad";
    const [campaigns, adSets, adsForNameFilter, funnelStages, deliveredIds] =
      await Promise.all([
        this.prisma.metaCampaign.findMany({
          where: hierarchyWhere,
          orderBy: { name: "asc" },
        }) as Promise<MetaCampaignRecord[]>,
        this.prisma.metaAdSet.findMany({
          where: adSetWhere,
          orderBy: { name: "asc" },
        }) as Promise<MetaAdSetRecord[]>,
        shouldLoadAdsForNameFilter
          ? (this.prisma.metaAd.findMany({
              where: adSetWhere,
              orderBy: { name: "asc" },
            }) as Promise<MetaAdRecord[]>)
          : Promise.resolve([]),
        this.getFunnelStages(input.workspaceId),
        this.deliveredEntityIds("adset", input),
      ]);
    const campaignById = new Map(
      campaigns.map((campaign) => [campaign.campaignId, campaign]),
    );
    const campaignNames = new Map(
      campaigns.map((campaign) => [campaign.campaignId, campaign.name]),
    );
    const filteredAdSets = this.filterAdSetRecords(
      adSets,
      input,
      campaignNames,
      adsForNameFilter,
      deliveredIds,
    );
    const adSetIds = filteredAdSets.map((adSet) => adSet.adSetId);
    const [leads, dailyInsights, returningEvents] = await Promise.all([
      this.getLeads(input, { adSetIds }),
      input.since && input.until && adSetIds.length
        ? (this.prisma.metaAdSetDailyInsight.findMany({
            where: {
              workspaceId: input.workspaceId,
              adSetId: { in: adSetIds },
              localDate: { gte: input.since, lte: input.until },
            },
            select: {
              adSetId: true,
              localDate: true,
              spendCents: true,
              metaConversationsStarted: true,
            },
          }) as Promise<MetaAdSetDailyInsightRecord[]>)
        : Promise.resolve([] as MetaAdSetDailyInsightRecord[]),
      this.getReturningLeadEvents(input, { adSetIds }),
    ]);
    // Revenue attributed to an ad set is converted to its account currency.
    const adSetCurrencyContext = this.reportCurrencyContext({
      accountCurrencies: hierarchyScope.accountCurrencies,
      campaigns,
      adSets,
    });
    const [conversionLogs] = await this.convertReportEvents(
      adSetCurrencyContext,
      [
        await this.getMetricConversionEvents(
          input,
          { adSetIds },
          this.metricEventLeadIds(leads),
        ),
      ],
    );
    const adSetCurrency = (adSet: MetaAdSetRecord) =>
      adSetCurrencyContext.attributionCurrency({
        campaignId: adSet.campaignId,
        adSetId: adSet.adSetId,
        adId: null,
      }) ?? DEFAULT_CURRENCY_CODE;
    const conversionLogsByAdSet = this.groupByOptionalKey(
      conversionLogs,
      "adSetId",
    );
    const leadsByAdSet = this.groupByOptionalKey(leads, "adSetId");
    const returningEventsByAdSet = this.groupByOptionalKey(
      returningEvents,
      "adSetId",
    );
    const dailyMetricByAdSet = this.periodDailyEntityMetrics({
      entityIds: adSetIds,
      entityId: (insight) => insight.adSetId,
      insights: dailyInsights,
      since: input.since,
      until: input.until,
    });
    const paginated = this.paginateReportRows(
      filteredAdSets,
      input,
      (adSet) => ({
        ...this.toAdSetReportRow({
          adSet,
          campaignName:
            campaignNames.get(adSet.campaignId) ?? "Campanha não resolvida",
          parentCampaign: campaignById.get(adSet.campaignId),
          conversionLogs: conversionLogsByAdSet.get(adSet.adSetId) ?? [],
          funnelStages,
          leads: leadsByAdSet.get(adSet.adSetId) ?? [],
          returningEvents: returningEventsByAdSet.get(adSet.adSetId) ?? [],
          metricOverride: dailyMetricByAdSet?.get(adSet.adSetId),
        }),
        currency: adSetCurrency(adSet),
        ...rowExchangeRateFields(
          conversionLogsByAdSet.get(adSet.adSetId) ?? [],
        ),
      }),
    );
    const rows = paginated.items;
    const totalsMeta = filteredAdSets.reduce(
      (totals, adSet) => ({
        spendCents:
          totals.spendCents +
          (dailyMetricByAdSet?.get(adSet.adSetId)?.spendCents ??
            adSet.spendCents),
        metaConversationsStarted:
          totals.metaConversationsStarted +
          (dailyMetricByAdSet?.get(adSet.adSetId)?.metaConversationsStarted ??
            adSet.metaConversationsStarted),
      }),
      { spendCents: 0, metaConversationsStarted: 0 },
    );
    const totals = this.calculateMetrics({
      funnelStages,
      spendCents: totalsMeta.spendCents,
      metaConversationsStarted: totalsMeta.metaConversationsStarted,
      events: conversionLogs,
      leads,
      returningEvents,
      scope: {},
    });
    const adSetTotalsCurrency = await this.currencyBreakdown({
      workspaceId: input.workspaceId,
      context: adSetCurrencyContext,
      funnelStages,
      entities: filteredAdSets.map((adSet) => ({
        currency: adSetCurrency(adSet),
        adAccountId:
          adSet.adAccountId ??
          campaignById.get(adSet.campaignId)?.adAccountId ??
          null,
        spendCents:
          dailyMetricByAdSet?.get(adSet.adSetId)?.spendCents ??
          adSet.spendCents,
        metaConversationsStarted:
          dailyMetricByAdSet?.get(adSet.adSetId)?.metaConversationsStarted ??
          adSet.metaConversationsStarted,
      })),
      events: conversionLogs,
      leads,
      returningEvents,
    });
    const metaSyncCoverage = await this.getMetaSyncCoverage(
      input.workspaceId,
      input.since,
    );

    this.logReportRead("adsets", startedAt, {
      returned: rows.length,
      total: filteredAdSets.length,
    });

    return {
      workspaceId: input.workspaceId,
      rangeLabel: input.rangeLabel,
      since: input.since ?? null,
      until: input.until ?? null,
      adSets: rows,
      ...(metaSyncCoverage ? { metaSyncCoverage } : {}),
      totals,
      ...this.currencyFields(adSetTotalsCurrency),
      ...(paginated.pagination ? { pagination: paginated.pagination } : {}),
    };
  }

  async getAdReportOverview(
    input: {
      workspaceId: string;
      rangeLabel: string;
      since?: string;
      until?: string;
    } & ReportFilterInput,
  ): Promise<AdReportOverviewDto> {
    const startedAt = Date.now();
    const hierarchyScope = await this.metaHierarchyScope(input);
    const hierarchyWhere = hierarchyScope.where;
    const snapshotWhere = this.metaSnapshotWhereFromHierarchy(
      hierarchyWhere,
      input,
    );
    const adSetWhere = {
      ...snapshotWhere,
      ...(input.adSetId ? { adSetId: input.adSetId } : {}),
    };
    const adWhere = {
      ...adSetWhere,
      ...(input.adId ? { adId: input.adId } : {}),
    };
    const [campaigns, adSets, ads, funnelStages, deliveredIds] =
      await Promise.all([
        this.prisma.metaCampaign.findMany({
          where: hierarchyWhere,
          orderBy: { name: "asc" },
        }) as Promise<MetaCampaignRecord[]>,
        this.prisma.metaAdSet.findMany({
          where: adSetWhere,
          orderBy: { name: "asc" },
        }) as Promise<MetaAdSetRecord[]>,
        this.prisma.metaAd.findMany({
          where: adWhere,
          orderBy: { name: "asc" },
        }) as Promise<MetaAdRecord[]>,
        this.getFunnelStages(input.workspaceId),
        this.deliveredEntityIds("ad", input),
      ]);
    const campaignNames = new Map(
      campaigns.map((campaign) => [campaign.campaignId, campaign.name]),
    );
    const adSetNames = new Map(
      adSets.map((adSet) => [adSet.adSetId, adSet.name]),
    );
    const filteredAds = this.filterAdRecords(
      ads,
      input,
      campaignNames,
      adSetNames,
      deliveredIds,
    );
    const adIds = filteredAds.map((ad) => ad.adId);
    const [leads, dailyInsights, returningEvents] = await Promise.all([
      this.getLeads(input, { adIds }),
      input.since && input.until && adIds.length
        ? (this.prisma.metaAdDailyInsight.findMany({
            where: {
              workspaceId: input.workspaceId,
              adId: { in: adIds },
              localDate: { gte: input.since, lte: input.until },
            },
            select: {
              adId: true,
              localDate: true,
              spendCents: true,
              metaConversationsStarted: true,
            },
          }) as Promise<MetaAdDailyInsightRecord[]>)
        : Promise.resolve([] as MetaAdDailyInsightRecord[]),
      this.getReturningLeadEvents(input, { adIds }),
    ]);
    // Revenue attributed to an ad is converted to its account currency.
    const adCurrencyContext = this.reportCurrencyContext({
      accountCurrencies: hierarchyScope.accountCurrencies,
      campaigns,
      adSets,
      ads,
    });
    const [conversionLogs] = await this.convertReportEvents(
      adCurrencyContext,
      [
        await this.getMetricConversionEvents(
          input,
          { adIds },
          this.metricEventLeadIds(leads),
        ),
      ],
    );
    const adCurrency = (ad: MetaAdRecord) =>
      adCurrencyContext.attributionCurrency({
        campaignId: ad.campaignId,
        adSetId: ad.adSetId,
        adId: ad.adId,
      }) ?? DEFAULT_CURRENCY_CODE;
    const conversionLogsByAd = this.groupByOptionalKey(conversionLogs, "adId");
    const leadsByAd = this.groupByOptionalKey(leads, "adId");
    const returningEventsByAd = this.groupByOptionalKey(
      returningEvents,
      "adId",
    );
    const dailyMetricByAd = this.periodDailyEntityMetrics({
      entityIds: adIds,
      entityId: (insight) => insight.adId,
      insights: dailyInsights,
      since: input.since,
      until: input.until,
    });
    const paginated = this.paginateReportRows(filteredAds, input, (ad) => ({
      ...this.toAdReportRow({
        ad,
        campaignName:
          campaignNames.get(ad.campaignId) ?? "Campanha não resolvida",
        adSetName: adSetNames.get(ad.adSetId) ?? "Conjunto não resolvido",
        conversionLogs: conversionLogsByAd.get(ad.adId) ?? [],
        funnelStages,
        leads: leadsByAd.get(ad.adId) ?? [],
        returningEvents: returningEventsByAd.get(ad.adId) ?? [],
        metricOverride: dailyMetricByAd?.get(ad.adId),
      }),
      currency: adCurrency(ad),
      ...rowExchangeRateFields(conversionLogsByAd.get(ad.adId) ?? []),
    }));
    const rows = await this.attachStoredThumbnailVersions(
      input.workspaceId,
      paginated.items,
      filteredAds,
    );
    const totalsMeta = filteredAds.reduce(
      (totals, ad) => ({
        spendCents:
          totals.spendCents +
          (dailyMetricByAd?.get(ad.adId)?.spendCents ?? ad.spendCents),
        metaConversationsStarted:
          totals.metaConversationsStarted +
          (dailyMetricByAd?.get(ad.adId)?.metaConversationsStarted ??
            ad.metaConversationsStarted),
      }),
      { spendCents: 0, metaConversationsStarted: 0 },
    );
    const totals = this.calculateMetrics({
      funnelStages,
      spendCents: totalsMeta.spendCents,
      metaConversationsStarted: totalsMeta.metaConversationsStarted,
      events: conversionLogs,
      leads,
      returningEvents,
      scope: {},
    });
    const adTotalsCurrency = await this.currencyBreakdown({
      workspaceId: input.workspaceId,
      context: adCurrencyContext,
      funnelStages,
      entities: filteredAds.map((ad) => ({
        currency: adCurrency(ad),
        adAccountId: ad.adAccountId ?? null,
        spendCents: dailyMetricByAd?.get(ad.adId)?.spendCents ?? ad.spendCents,
        metaConversationsStarted:
          dailyMetricByAd?.get(ad.adId)?.metaConversationsStarted ??
          ad.metaConversationsStarted,
      })),
      events: conversionLogs,
      leads,
      returningEvents,
    });
    const metaSyncCoverage = await this.getMetaSyncCoverage(
      input.workspaceId,
      input.since,
    );

    this.logReportRead("ads", startedAt, {
      returned: rows.length,
      total: filteredAds.length,
    });

    return {
      workspaceId: input.workspaceId,
      rangeLabel: input.rangeLabel,
      since: input.since ?? null,
      until: input.until ?? null,
      ads: rows,
      ...(metaSyncCoverage ? { metaSyncCoverage } : {}),
      totals,
      ...this.currencyFields(adTotalsCurrency),
      ...(paginated.pagination ? { pagination: paginated.pagination } : {}),
    };
  }

  private filterCampaignRecords(
    campaigns: MetaCampaignRecord[],
    input: ReportFilterInput,
    adSets: MetaAdSetRecord[],
    ads: MetaAdRecord[],
    deliveredIds: Set<string> | null,
  ): MetaCampaignRecord[] {
    const statusRows = this.filterRecordsByStatus(
      this.filterRecordsByEntityScope(
        campaigns,
        input,
        (campaign) => campaign.campaignId,
        deliveredIds,
      ),
      input,
    );
    const nameContains = this.normalizedReportName(input.nameContains);

    if (!nameContains) {
      return statusRows;
    }

    const scope = this.reportNameScope(input);

    if (scope === "campaign") {
      return statusRows.filter((campaign) =>
        this.normalizedReportName(campaign.name)?.includes(nameContains),
      );
    }

    if (scope === "adset") {
      const campaignIds = new Set(
        adSets
          .filter((adSet) =>
            this.normalizedReportName(adSet.name)?.includes(nameContains),
          )
          .map((adSet) => adSet.campaignId),
      );

      return statusRows.filter((campaign) =>
        campaignIds.has(campaign.campaignId),
      );
    }

    const campaignIds = new Set(
      ads
        .filter((ad) =>
          this.normalizedReportName(ad.name)?.includes(nameContains),
        )
        .map((ad) => ad.campaignId),
    );

    return statusRows.filter((campaign) =>
      campaignIds.has(campaign.campaignId),
    );
  }

  private filterAdSetRecords(
    adSets: MetaAdSetRecord[],
    input: ReportFilterInput,
    campaignNames: Map<string, string>,
    ads: MetaAdRecord[],
    deliveredIds: Set<string> | null,
  ): MetaAdSetRecord[] {
    const statusRows = this.filterRecordsByStatus(
      this.filterRecordsByEntityScope(
        adSets,
        input,
        (adSet) => adSet.adSetId,
        deliveredIds,
      ),
      input,
    );
    const nameContains = this.normalizedReportName(input.nameContains);

    if (!nameContains) {
      return statusRows;
    }

    const scope = this.reportNameScope(input);

    if (scope === "campaign") {
      return statusRows.filter((adSet) =>
        this.normalizedReportName(
          campaignNames.get(adSet.campaignId),
        )?.includes(nameContains),
      );
    }

    if (scope === "adset") {
      return statusRows.filter((adSet) =>
        this.normalizedReportName(adSet.name)?.includes(nameContains),
      );
    }

    const adSetIds = new Set(
      ads
        .filter((ad) =>
          this.normalizedReportName(ad.name)?.includes(nameContains),
        )
        .map((ad) => ad.adSetId),
    );

    return statusRows.filter((adSet) => adSetIds.has(adSet.adSetId));
  }

  private filterAdRecords(
    ads: MetaAdRecord[],
    input: ReportFilterInput,
    campaignNames: Map<string, string>,
    adSetNames: Map<string, string>,
    deliveredIds: Set<string> | null,
  ): MetaAdRecord[] {
    const statusRows = this.filterRecordsByStatus(
      this.filterRecordsByEntityScope(
        ads,
        input,
        (ad) => ad.adId,
        deliveredIds,
      ),
      input,
    );
    const nameContains = this.normalizedReportName(input.nameContains);

    if (!nameContains) {
      return statusRows;
    }

    const scope = this.reportNameScope(input);

    if (scope === "campaign") {
      return statusRows.filter((ad) =>
        this.normalizedReportName(campaignNames.get(ad.campaignId))?.includes(
          nameContains,
        ),
      );
    }

    if (scope === "adset") {
      return statusRows.filter((ad) =>
        this.normalizedReportName(adSetNames.get(ad.adSetId))?.includes(
          nameContains,
        ),
      );
    }

    return statusRows.filter((ad) =>
      this.normalizedReportName(ad.name)?.includes(nameContains),
    );
  }

  private filterRecordsByStatus<T extends { status: string | null }>(
    rows: T[],
    input: ReportFilterInput,
  ): T[] {
    if (!input.status || input.status === "all") {
      return rows;
    }

    return rows.filter(
      (row) => this.toReportStatus(row.status) === input.status,
    );
  }

  private filterRecordsByEntityScope<T>(
    rows: T[],
    input: ReportFilterInput,
    id: (row: T) => string,
    deliveredIds: Set<string> | null,
  ): T[] {
    const selectedIds = input.selectedEntityIds?.length
      ? new Set(input.selectedEntityIds)
      : null;

    return rows.filter((row) => {
      const entityId = id(row);

      return (
        (!selectedIds || selectedIds.has(entityId)) &&
        (!deliveredIds || deliveredIds.has(entityId))
      );
    });
  }

  private async deliveredEntityIds(
    level: "campaign" | "adset" | "ad",
    input: {
      workspaceId: string;
      since?: string;
      until?: string;
      delivery?: ReportDeliveryFilter;
    },
  ): Promise<Set<string> | null> {
    if (input.delivery !== "had_delivery") {
      return null;
    }

    if (!input.since || !input.until) {
      return new Set();
    }

    const where = {
      workspaceId: input.workspaceId,
      localDate: { gte: input.since, lte: input.until },
      impressions: { gt: 0 },
    };

    if (level === "campaign") {
      const rows = await this.prisma.metaCampaignDailyInsight.findMany({
        where,
        select: { campaignId: true },
        distinct: ["campaignId"],
      });

      return new Set(rows.map((row) => row.campaignId));
    }

    if (level === "adset") {
      const rows = await this.prisma.metaAdSetDailyInsight.findMany({
        where,
        select: { adSetId: true },
        distinct: ["adSetId"],
      });

      return new Set(rows.map((row) => row.adSetId));
    }

    const rows = await this.prisma.metaAdDailyInsight.findMany({
      where,
      select: { adId: true },
      distinct: ["adId"],
    });

    return new Set(rows.map((row) => row.adId));
  }

  private paginateRecords<T>(
    records: T[],
    input: Pick<ReportFilterInput, "page" | "pageSize">,
  ): PaginatedRecords<T> {
    if (!input.page && !input.pageSize) {
      return { items: records };
    }

    const page = input.page ?? 1;
    const pageSize = input.pageSize ?? 10;
    const totalItems = records.length;
    const totalPages = totalItems > 0 ? Math.ceil(totalItems / pageSize) : 0;
    const offset = (page - 1) * pageSize;

    return {
      items: records.slice(offset, offset + pageSize),
      pagination: { page, pageSize, totalItems, totalPages },
    };
  }

  private paginateReportRows<
    TRecord,
    TRow extends SortableReportRow & { currency?: string | null },
  >(
    records: TRecord[],
    input: Pick<ReportFilterInput, "page" | "pageSize" | "sort">,
    toRow: (record: TRecord) => TRow,
  ): PaginatedRecords<TRow> {
    if (!input.sort) {
      const paginated = this.paginateRecords(records, input);

      return { ...paginated, items: paginated.items.map(toRow) };
    }

    // A metric sort needs every filtered row before slicing the page. The
    // entities, events and leads behind those rows are already loaded for
    // the totals, so this adds row construction but no queries.
    return this.paginateRecords(
      sortReportRowsByCurrency(records.map(toRow), input.sort),
      input,
    );
  }

  private groupByOptionalKey<
    T extends Record<K, string | null>,
    K extends keyof T,
  >(rows: T[], key: K): Map<string, T[]> {
    const grouped = new Map<string, T[]>();

    for (const row of rows) {
      const value = row[key];

      if (!value) {
        continue;
      }

      const group = grouped.get(value) ?? [];
      group.push(row);
      grouped.set(value, group);
    }

    return grouped;
  }

  private logReportRead(
    level: "campaigns" | "adsets" | "ads",
    startedAt: number,
    counts: { returned: number; total: number },
  ): void {
    const durationMs = Date.now() - startedAt;
    const thresholdMs = Number(
      process.env.WPPTRACK_API_SLOW_REPORT_QUERY_MS ?? 750,
    );

    if (!Number.isFinite(thresholdMs) || durationMs < thresholdMs) {
      return;
    }

    this.logger.warn(
      JSON.stringify({
        event: "report.read.slow",
        level,
        durationMs,
        ...counts,
      }),
    );
  }

  private needsCampaignChildNameFilter(input: ReportFilterInput): boolean {
    return Boolean(
      this.normalizedReportName(input.nameContains) &&
      this.reportNameScope(input) !== "campaign",
    );
  }

  private normalizedReportName(value?: string | null): string | null {
    const trimmed = value?.trim();

    return trimmed
      ? trimmed
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
      : null;
  }

  private reportNameScope(input: ReportFilterInput): ReportNameScope {
    return input.nameScope ?? "campaign";
  }

  async getMetaStructureReport(
    workspaceId: string,
  ): Promise<MetaStructureReportDto> {
    const where = await this.metaHierarchyWhere({ workspaceId });
    const [campaigns, adSets, ads] = (await Promise.all([
      this.prisma.metaCampaign.findMany({
        where,
        orderBy: { name: "asc" },
      }),
      this.prisma.metaAdSet.findMany({
        where,
        orderBy: { name: "asc" },
      }),
      this.prisma.metaAd.findMany({
        where,
        orderBy: { name: "asc" },
      }),
    ])) as [MetaCampaignRecord[], MetaAdSetRecord[], MetaAdRecord[]];

    return {
      workspaceId,
      campaigns: campaigns.map((campaign) => ({
        id: campaign.campaignId,
        name: campaign.name,
        status: campaign.status,
        effectiveStatus: campaign.effectiveStatus ?? null,
        objective: campaign.objective ?? null,
        adSets: adSets
          .filter((adSet) => adSet.campaignId === campaign.campaignId)
          .map((adSet) => ({
            id: adSet.adSetId,
            name: adSet.name,
            status: adSet.status,
            effectiveStatus: adSet.effectiveStatus,
            ads: ads
              .filter((ad) => ad.adSetId === adSet.adSetId)
              .map((ad) => ({
                id: ad.adId,
                name: ad.name,
                status: ad.status,
                effectiveStatus: ad.effectiveStatus,
              })),
          })),
      })),
    };
  }

  private mutableMetaStatus(status: string | null): "ACTIVE" | "PAUSED" | null {
    const normalized = status?.trim().toUpperCase();

    return normalized === "ACTIVE" || normalized === "PAUSED"
      ? normalized
      : null;
  }

  private async metaMutationAccessToken(
    workspaceId: string,
    adAccountId: string | null,
  ): Promise<string> {
    if (!adAccountId) {
      throw new BadRequestException(
        "A conta de anúncios deste item não foi identificada",
      );
    }

    const activeAccount = await this.prisma.metaReportingAccount.findFirst({
      where: { workspaceId, adAccountId, active: true },
      select: { id: true },
    });

    if (!activeAccount) {
      throw new BadRequestException(
        "A conta de anúncios precisa estar ativa antes desta alteração",
      );
    }

    const connection = await this.getConnection(workspaceId);

    return this.encryption.decrypt({
      encryptedAccessToken: connection.encryptedAccessToken,
      tokenIv: connection.tokenIv,
      tokenTag: connection.tokenTag,
    });
  }

  private async recordMetaEntityMutationAudit(input: {
    workspaceId: string;
    actorUserId: string | null;
    action: string;
    level: "campaign" | "adset" | "ad";
    id: string;
    resultStatus: "success" | "failed";
    before: Record<string, string | number | null>;
    after: Record<string, string | number | null>;
    reason?: string | null;
  }): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        actorType: input.actorUserId ? "user" : "system",
        action: input.action,
        targetType: input.level,
        targetId: input.id,
        reason: input.reason ?? null,
        sourceIp: null,
        resultStatus: input.resultStatus,
        beforeSummary: input.before as Prisma.InputJsonValue,
        afterSummary: input.after as Prisma.InputJsonValue,
      },
    });
  }

  private async recordMetaEntityMutationFailure(input: {
    workspaceId: string;
    actorUserId: string | null;
    action: string;
    level: "campaign" | "adset" | "ad";
    id: string;
    before: Record<string, string | number | null>;
    after: Record<string, string | number | null>;
    error: unknown;
  }): Promise<void> {
    try {
      await this.recordMetaEntityMutationAudit({
        ...input,
        resultStatus: "failed",
        reason: this.errorMessage(input.error).slice(0, 500),
      });
    } catch (auditError) {
      this.logger.warn(
        `Falha ao auditar mutacao Meta: ${this.errorMessage(auditError)}`,
      );
    }
  }

  private async recordMetaEntityMutationSuccess(input: {
    workspaceId: string;
    actorUserId: string | null;
    action: string;
    level: "campaign" | "adset" | "ad";
    id: string;
    before: Record<string, string | number | null>;
    after: Record<string, string | number | null>;
  }): Promise<void> {
    try {
      await this.recordMetaEntityMutationAudit({
        ...input,
        resultStatus: "success",
      });
    } catch (auditError) {
      this.logger.warn(
        `Mutacao Meta concluida sem registro de auditoria: ${this.errorMessage(auditError)}`,
      );
    }
  }

  private credentialFailureMessage(scope: MetaCredentialFatalScope): string {
    return scope === "account"
      ? META_PERMISSION_MESSAGE
      : META_RECONNECT_MESSAGE;
  }

  /**
   * Reporting-only circuit breaker. Writes ONLY MetaReportingAccount
   * reportingSyncBlockedAt/Reason (+ syncStatus/syncError for the UI): never
   * credential/connection/integration status, validationError or
   * lastValidatedAt, which CAPI/CTWA routing read. Revalidation, reconnect
   * and "Testar" flows clear the block.
   */
  private async blockReportingSync(input: {
    workspaceId: string;
    normalizedJob: boolean;
    credentialId: string | null;
    deadToken: boolean;
    blockedAccounts: Array<{
      id: string;
      error: unknown;
      scope: MetaCredentialFatalScope;
    }>;
  }): Promise<void> {
    const now = new Date();

    try {
      for (const account of input.blockedAccounts) {
        const detail = metaGraphErrorDetail(account.error, { now });

        await blockMetaReportingSync(
          this.prisma,
          { id: account.id, workspaceId: input.workspaceId },
          {
            reason: sanitizedMetaGraphReason(account.error),
            message: metaGraphFailureText(
              detail,
              this.credentialFailureMessage(account.scope),
            ),
            now,
            detail,
          },
        );
      }

      if (input.deadToken) {
        // Every reporting account that uses this token, and only those.
        const sharingToken = input.normalizedJob
          ? input.credentialId
            ? {
                workspaceId: input.workspaceId,
                businessConnection: {
                  is: { credentialId: input.credentialId },
                },
              }
            : null
          : { workspaceId: input.workspaceId, active: true };

        if (sharingToken) {
          // Subcode-aware text (expired, password changed, app removed...).
          const detail = metaGraphErrorDetail(
            input.blockedAccounts[0]?.error,
            { now, kind: "credential" },
          );

          await blockMetaReportingSync(this.prisma, sharingToken, {
            reason: `token_confirmed_dead ${sanitizedMetaGraphReason(
              input.blockedAccounts[0]?.error,
            )}`,
            message: metaGraphFailureText(detail, META_RECONNECT_MESSAGE),
            now,
            detail,
          });
        }
      }
    } catch {
      this.logger.warn("META_REPORTING_SYNC_BLOCK_FAILED");
    }
  }

  /** Cached GET /me: true only when Meta confirms the token itself is dead. */
  private async isAccessTokenConfirmedDead(
    accessToken: string,
  ): Promise<boolean> {
    const key = this.encryption.fingerprint(accessToken);
    const cached = this.tokenProbeCache.get(key);
    const now = Date.now();

    if (cached && cached.expiresAt > now) {
      return cached.dead;
    }

    let dead = false;

    try {
      await this.metaAdapter.probeAccessToken({ accessToken });
    } catch (error) {
      dead = metaCredentialFatalScope(error) === "credential";
    }

    this.tokenProbeCache.set(key, {
      dead,
      expiresAt: now + TOKEN_PROBE_CACHE_TTL_MS,
    });

    if (this.tokenProbeCache.size > 1_000) {
      this.tokenProbeCache.delete(this.tokenProbeCache.keys().next().value!);
    }

    return dead;
  }

  private async getConnection(
    workspaceId: string,
  ): Promise<MetaIntegrationRecord> {
    const connection = (await this.prisma.metaIntegration.findUnique({
      where: { workspaceId },
    })) as MetaIntegrationRecord | null;

    if (!connection) {
      throw new NotFoundException("Meta não conectada");
    }

    return connection;
  }

  private upsertCampaign(input: {
    workspaceId: string;
    account: MetaReportingAccountRecord;
    campaign: MetaCampaignAsset;
    insight?: MetaCampaignInsight;
    classification: WhatsappClassification;
    classificationSource: string;
    syncedAt: Date;
  }) {
    const data = {
      businessId: input.account.businessId,
      adAccountId: input.account.adAccountId,
      name: input.campaign.name,
      status: input.campaign.status,
      effectiveStatus: input.campaign.effectiveStatus,
      objective: input.campaign.objective,
      dailyBudgetCents: input.campaign.dailyBudgetCents ?? null,
      lifetimeBudgetCents: input.campaign.lifetimeBudgetCents ?? null,
      whatsappClassification: input.classification,
      classificationSource: input.classificationSource,
      spendCents: input.insight?.spendCents ?? 0,
      impressions: input.insight?.impressions ?? 0,
      clicks: input.insight?.clicks ?? 0,
      metaConversationsStarted: input.insight?.metaConversationsStarted ?? 0,
      lastSyncedAt: input.syncedAt,
    };

    return this.prisma.metaCampaign.upsert({
      where: {
        workspaceId_campaignId: {
          workspaceId: input.workspaceId,
          campaignId: input.campaign.id,
        },
      },
      create: {
        workspaceId: input.workspaceId,
        campaignId: input.campaign.id,
        ...data,
      },
      update: data,
    });
  }

  private upsertAdSet(input: {
    workspaceId: string;
    account: MetaReportingAccountRecord;
    adSet: MetaAdSetAsset;
    insight?: MetaAdSetInsight;
    classification: WhatsappClassification;
    classificationSource: string;
    syncedAt: Date;
  }) {
    const data = {
      businessId: input.account.businessId,
      adAccountId: input.account.adAccountId,
      campaignId: input.adSet.campaignId,
      name: input.adSet.name,
      status: input.adSet.status,
      effectiveStatus: input.adSet.effectiveStatus,
      destinationType: input.adSet.destinationType,
      dailyBudgetCents: input.adSet.dailyBudgetCents ?? null,
      lifetimeBudgetCents: input.adSet.lifetimeBudgetCents ?? null,
      whatsappClassification: input.classification,
      classificationSource: input.classificationSource,
      spendCents: input.insight?.spendCents ?? 0,
      impressions: input.insight?.impressions ?? 0,
      clicks: input.insight?.clicks ?? 0,
      metaConversationsStarted: input.insight?.metaConversationsStarted ?? 0,
      lastSyncedAt: input.syncedAt,
    };

    return this.prisma.metaAdSet.upsert({
      where: {
        workspaceId_adSetId: {
          workspaceId: input.workspaceId,
          adSetId: input.adSet.id,
        },
      },
      create: {
        workspaceId: input.workspaceId,
        adSetId: input.adSet.id,
        ...data,
      },
      update: data,
    });
  }

  private upsertAd(input: {
    workspaceId: string;
    account: MetaReportingAccountRecord;
    ad: MetaAdAsset;
    media: {
      previewUrl: string | null;
      thumbnailUrl: string | null;
      previewMissUntil: Date | null;
    };
    destinationType: string | null;
    insight?: MetaAdInsight;
    classification: WhatsappClassification;
    classificationSource: string;
    syncedAt: Date;
  }) {
    const data = {
      businessId: input.account.businessId,
      adAccountId: input.account.adAccountId,
      campaignId: input.ad.campaignId,
      adSetId: input.ad.adSetId,
      name: input.ad.name,
      status: input.ad.status,
      effectiveStatus: input.ad.effectiveStatus,
      destinationType: input.destinationType,
      creativeId: input.ad.creativeId,
      thumbnailUrl: input.media.thumbnailUrl,
      previewUrl: input.media.previewUrl,
      previewMissUntil: input.media.previewMissUntil,
      callToActionType: input.ad.callToActionType,
      detectedPixelIds: input.ad.detectedPixelIds,
      detectedPageIds: input.ad.detectedPageIds,
      whatsappClassification: input.classification,
      classificationSource: input.classificationSource,
      spendCents: input.insight?.spendCents ?? 0,
      impressions: input.insight?.impressions ?? 0,
      clicks: input.insight?.clicks ?? 0,
      metaConversationsStarted: input.insight?.metaConversationsStarted ?? 0,
      lastSyncedAt: input.syncedAt,
    };

    return this.prisma.metaAd.upsert({
      where: {
        workspaceId_adId: {
          workspaceId: input.workspaceId,
          adId: input.ad.id,
        },
      },
      create: {
        workspaceId: input.workspaceId,
        adId: input.ad.id,
        ...data,
      },
      update: data,
    });
  }

  private manualOverride(
    record?: ExistingClassificationRecord,
  ): WhatsappClassification | null {
    const override =
      record?.classificationOverride ?? record?.whatsappClassification ?? null;

    return override === "manual_include" || override === "manual_exclude"
      ? override
      : null;
  }

  private campaignClassificationFromChildren(
    children: Array<{ whatsappClassification: string }>,
  ): WhatsappClassification {
    const order: WhatsappClassification[] = [
      "manual_include",
      "auto_whatsapp",
      "creative_whatsapp",
      "detected_by_leads",
      "needs_review",
      "not_whatsapp",
      "manual_exclude",
    ];

    return (
      order.find((value) =>
        children.some((child) => child.whatsappClassification === value),
      ) ?? "not_whatsapp"
    );
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error
      ? error.message
      : "Erro desconhecido ao sincronizar relatórios Meta";
  }

  private toReportRow(
    campaign: MetaCampaignRecord,
    conversionLogs: ConversionEventRecord[],
    leads: LeadRecord[],
    funnelStages: FunnelStageConfigurationDto[],
    metricOverride?: CampaignMetricOverride,
    returningEvents: ConversionEventRecord[] = [],
    leadIdsByPhoneHash?: ReadonlyMap<string, readonly string[]>,
  ): CampaignReportRowDto {
    const restrictToAdIds = metricOverride?.adIds.size
      ? metricOverride.adIds
      : null;
    const restrictToAdSets = metricOverride?.adSetIds.size
      ? metricOverride.adSetIds
      : null;
    const belongsToMetricScope = (item: ConversionEventRecord | LeadRecord) => {
      if (restrictToAdIds) {
        return Boolean(item.adId && restrictToAdIds.has(item.adId));
      }

      if (restrictToAdSets) {
        return Boolean(item.adSetId && restrictToAdSets.has(item.adSetId));
      }

      return true;
    };
    const campaignEvents = conversionLogs.filter(
      (item) =>
        item.campaignId === campaign.campaignId && belongsToMetricScope(item),
    );
    const campaignLeads = leads.filter(
      (item) =>
        item.campaignId === campaign.campaignId && belongsToMetricScope(item),
    );
    const metrics = this.calculateMetrics({
      funnelStages,
      spendCents: metricOverride?.spendCents ?? campaign.spendCents,
      metaConversationsStarted:
        metricOverride?.metaConversationsStarted ??
        campaign.metaConversationsStarted,
      events: campaignEvents,
      leads: campaignLeads,
      returningEvents: returningEvents.filter(
        (item) =>
          item.campaignId === campaign.campaignId && belongsToMetricScope(item),
      ),
      leadIdsByPhoneHash,
      scope: { campaignId: campaign.campaignId },
    });

    return {
      id: campaign.campaignId,
      name: campaign.name,
      status: this.toReportStatus(campaign.status),
      configuredStatus: campaign.status,
      effectiveStatus: campaign.effectiveStatus ?? null,
      budget: this.reportBudget(campaign, "campaign", true),
      businessId: campaign.businessId,
      adAccountId: campaign.adAccountId,
      whatsappClassification: campaign.whatsappClassification,
      ...metrics,
    };
  }

  private toAdSetReportRow(input: {
    adSet: MetaAdSetRecord;
    campaignName: string;
    parentCampaign?: MetaCampaignRecord;
    conversionLogs: ConversionEventRecord[];
    funnelStages: FunnelStageConfigurationDto[];
    leads: LeadRecord[];
    returningEvents?: ConversionEventRecord[];
    metricOverride?: EntityMetricOverride;
  }): AdSetReportRowDto {
    const metrics = this.calculateMetrics({
      funnelStages: input.funnelStages,
      spendCents: input.metricOverride?.spendCents ?? input.adSet.spendCents,
      metaConversationsStarted:
        input.metricOverride?.metaConversationsStarted ??
        input.adSet.metaConversationsStarted,
      events: input.conversionLogs,
      leads: input.leads,
      returningEvents: input.returningEvents,
      scope: { adSetId: input.adSet.adSetId },
    });

    return {
      id: input.adSet.adSetId,
      campaignId: input.adSet.campaignId,
      campaignName: input.campaignName,
      name: input.adSet.name,
      status: this.toReportStatus(input.adSet.status),
      configuredStatus: input.adSet.status,
      effectiveStatus: input.adSet.effectiveStatus,
      budget:
        this.reportBudget(input.parentCampaign, "campaign", false) ??
        this.reportBudget(input.adSet, "adset", true),
      businessId: input.adSet.businessId,
      adAccountId: input.adSet.adAccountId,
      whatsappClassification: input.adSet.whatsappClassification,
      ...metrics,
    };
  }

  /** Adds the persisted-thumbnail version (cache key) to ad report rows. */
  private async attachStoredThumbnailVersions<
    T extends { id: string; thumbnailVersion?: string | null },
  >(workspaceId: string, rows: T[], ads: MetaAdRecord[]): Promise<T[]> {
    const creativeByAd = new Map(
      ads
        .filter((ad) => ad.creativeId)
        .map((ad) => [ad.adId, ad.creativeId as string]),
    );
    const creativeIds = [
      ...new Set(
        rows
          .map((row) => creativeByAd.get(row.id))
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    if (creativeIds.length === 0 || !this.prisma.metaCreativeThumbnail) {
      return rows;
    }

    try {
      const stored = (await this.prisma.metaCreativeThumbnail.findMany({
        where: {
          workspaceId,
          creativeId: { in: creativeIds },
          status: "ready",
        },
        select: { creativeId: true, version: true },
      })) as Array<{ creativeId: string; version: string | null }>;
      const versionByCreative = new Map(
        stored
          .filter((row) => row.version)
          .map((row) => [row.creativeId, row.version as string]),
      );

      return rows.map((row) => {
        const creativeId = creativeByAd.get(row.id);
        const version = creativeId ? versionByCreative.get(creativeId) : null;

        return version ? { ...row, thumbnailVersion: version } : row;
      });
    } catch (error) {
      this.logger.warn(
        `Stored creative thumbnails unavailable: ${this.errorMessage(error)}`,
      );
      return rows;
    }
  }

  private toAdReportRow(input: {
    ad: MetaAdRecord;
    campaignName: string;
    adSetName: string;
    conversionLogs: ConversionEventRecord[];
    funnelStages: FunnelStageConfigurationDto[];
    leads: LeadRecord[];
    returningEvents?: ConversionEventRecord[];
    metricOverride?: EntityMetricOverride;
  }): AdReportRowDto {
    const metrics = this.calculateMetrics({
      funnelStages: input.funnelStages,
      spendCents: input.metricOverride?.spendCents ?? input.ad.spendCents,
      metaConversationsStarted:
        input.metricOverride?.metaConversationsStarted ??
        input.ad.metaConversationsStarted,
      events: input.conversionLogs,
      leads: input.leads,
      returningEvents: input.returningEvents,
      scope: { adId: input.ad.adId },
    });

    return {
      id: input.ad.adId,
      campaignId: input.ad.campaignId,
      campaignName: input.campaignName,
      adSetId: input.ad.adSetId,
      adSetName: input.adSetName,
      name: input.ad.name,
      status: this.toReportStatus(input.ad.status),
      configuredStatus: input.ad.status,
      effectiveStatus: input.ad.effectiveStatus,
      // Signed Meta CDN URLs whose oe= expiry passed are dropped so the UI
      // falls back to the persisted thumbnail instead of a broken image.
      thumbnailUrl: liveHttpUrl(input.ad.thumbnailUrl),
      previewUrl: liveHttpUrl(input.ad.previewUrl),
      thumbnailVersion: null,
      businessId: input.ad.businessId,
      adAccountId: input.ad.adAccountId,
      whatsappClassification: input.ad.whatsappClassification,
      ...metrics,
    };
  }

  private reportBudget(
    record:
      | Pick<
          MetaCampaignRecord | MetaAdSetRecord,
          "dailyBudgetCents" | "lifetimeBudgetCents"
        >
      | undefined,
    owner: "campaign" | "adset",
    editable: boolean,
  ): NonNullable<CampaignReportRowDto["budget"]> | null {
    if (
      record?.dailyBudgetCents !== null &&
      record?.dailyBudgetCents !== undefined
    ) {
      return {
        owner,
        type: "daily",
        amountCents: record.dailyBudgetCents,
        editable,
      };
    }

    if (
      record?.lifetimeBudgetCents !== null &&
      record?.lifetimeBudgetCents !== undefined
    ) {
      return {
        owner,
        type: "lifetime",
        amountCents: record.lifetimeBudgetCents,
        editable,
      };
    }

    return null;
  }

  private calculateMetrics(input: {
    funnelStages: FunnelStageConfigurationDto[];
    spendCents: number;
    metaConversationsStarted: number;
    events: ConversionEventRecord[];
    leads: LeadRecord[];
    returningEvents?: ConversionEventRecord[];
    leadIdsByPhoneHash?: ReadonlyMap<string, readonly string[]>;
    scope: ReportingMetricScope;
  }): ReportRowMetrics {
    return this.metricsEngine.calculate({
      funnelStages: input.funnelStages,
      events: input.events,
      insight: {
        spendCents: input.spendCents,
        metaConversationsStarted: input.metaConversationsStarted,
      },
      leads: input.leads,
      returningEvents: input.returningEvents ?? [],
      ...(input.leadIdsByPhoneHash
        ? { leadIdsByPhoneHash: input.leadIdsByPhoneHash }
        : {}),
      scope: input.scope,
    }) as ReportRowMetrics;
  }

  private async getMetricConversionEvents(
    input: {
      workspaceId: string;
      since?: string;
      until?: string;
      whatsappInstanceId?: string;
    },
    scope: ReportMetricScopeFilter = {},
    leadIds?: string[],
  ): Promise<ConversionEventRecord[]> {
    if (this.isEmptyMetricScope(scope)) {
      return Promise.resolve([]);
    }

    // Tarefa 20: the origin is read only in the rule override mode, where a
    // rule-sent LeadSubmitted is not a conversation (engine + filters).
    const ruleOverride = await this.ruleOverrideMode(input);
    const events = await this.prisma.conversionEventLog.findMany({
      where: {
        workspaceId: input.workspaceId,
        status: { not: "skipped" },
        ...this.metricScopeWhere(scope),
        ...this.eventPeriodWhere(input),
        ...(input.whatsappInstanceId ? { leadId: { in: leadIds ?? [] } } : {}),
      },
      select: {
        id: true,
        // Always read (tarefa 21: manual logs); exposed to the engine only in
        // the rule override mode or for a manual log (see the map below).
        sourceTrigger: true,
        metaConversionDestinationId: true,
        leadId: true,
        phoneHash: true,
        customerIdentityKey: true,
        businessSource: true,
        campaignId: true,
        adSetId: true,
        adId: true,
        ctwaClid: true,
        eventName: true,
        eventOccurredAt: true,
        status: true,
        valueCents: true,
        valueSource: true,
        currency: true,
        purchaseKind: true,
        purchaseValueAdjustments: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { effectiveValueCents: true },
        },
      },
    });

    // Tarefa 21: a local-only manual once-per-lead event and the automation
    // one of the same lead/pixel count once (dedupeLocalManualLifetimeEvents).
    return dedupeLocalManualLifetimeEvents(events).map(
      ({ purchaseValueAdjustments, metaConversionDestinationId, ...event }) => {
        void metaConversionDestinationId;
        return {
          ...event,
          // Today's semantics: the origin only matters in the rule override
          // mode, except a manual LeadSubmitted, never a conversation.
          sourceTrigger:
            ruleOverride || event.sourceTrigger === "manual_conversion"
              ? event.sourceTrigger
              : undefined,
          valueCents:
            purchaseValueAdjustments?.[0]?.effectiveValueCents ??
            event.valueCents,
        };
      },
    ) as ConversionEventRecord[];
  }

  /**
   * Leads novos of the period (first contact inside it), each carrying the
   * attribution of that FIRST contact: a lead that later came back through
   * another ad stays with the ad that brought it in (Lead rows keep the latest
   * ad, so the first paid LeadSubmitted event decides). With a scope, a lead
   * belongs to it when its first-contact attribution matches.
   */
  private async getLeads(
    input: {
      workspaceId: string;
      since?: string;
      until?: string;
      whatsappInstanceId?: string;
    },
    scope: ReportMetricScopeFilter = {},
  ): Promise<LeadRecord[]> {
    if (this.isEmptyMetricScope(scope)) {
      return [];
    }

    const scopeWhere = this.metricScopeWhere(scope);
    const scoped = Object.keys(scopeWhere).length > 0;
    // A lead whose row now points at another ad still belongs to the scope
    // when its first conversation in the period came from it.
    const firstContactLeadIds = scoped
      ? await this.leadIdsWithLeadSubmittedInScope(input, scope)
      : [];
    const periodWhere = this.leadPeriodWhere(input);
    const leads = (await this.prisma.lead.findMany({
      where: {
        workspaceId: input.workspaceId,
        ...(input.whatsappInstanceId
          ? { whatsappInstanceId: input.whatsappInstanceId }
          : {}),
        ...(scoped
          ? {
              AND: [
                periodWhere,
                firstContactLeadIds.length
                  ? {
                      OR: [scopeWhere, { id: { in: firstContactLeadIds } }],
                    }
                  : scopeWhere,
              ],
            }
          : periodWhere),
      },
      select: {
        id: true,
        phoneHash: true,
        campaignId: true,
        adSetId: true,
        adId: true,
        ctwaClid: true,
        firstMessageAt: true,
        createdAt: true,
      },
    })) as LeadRecord[];
    // Tarefa 20 (override mode only): a lead whose entry LeadSubmitted was
    // deferred to a provider rule is a lead novo when the rule sends it
    // (shared helper, same rule as the Leads page).
    const range = this.leadPeriodRange(input);
    const ruleOverride = await this.ruleOverrideMode(input);
    const periodLeads = range && ruleOverride
      ? await applyDeferredLeadNovoTiming(
          this.prisma,
          input.workspaceId,
          leads,
          range,
          async (ids) =>
            (await this.prisma.lead.findMany({
              where: {
                workspaceId: input.workspaceId,
                id: { in: ids },
                ...(input.whatsappInstanceId
                  ? { whatsappInstanceId: input.whatsappInstanceId }
                  : {}),
              },
              select: {
                id: true,
                phoneHash: true,
                campaignId: true,
                adSetId: true,
                adId: true,
                ctwaClid: true,
                firstMessageAt: true,
                createdAt: true,
              },
            })) as LeadRecord[],
        )
      : leads;
    // Same first-contact rule as the Leads page filters (shared helper).
    const resolved = await withFirstContactAttribution(
      this.prisma,
      input.workspaceId,
      periodLeads,
      { ruleOverride },
    );
    const result = scoped
      ? resolved.filter((lead) => this.matchesMetricScopeFilter(lead, scope))
      : resolved;

    // With a WhatsApp number filter the period's events are read by lead id
    // (getMetricConversionEvents). Deferred leads whose first contact is in the
    // period but whose rule has not sent the Lead in it left "leads novos"
    // above; their entry receipts are still conversations (same definition as
    // without the filter), so their ids are kept for the events only.
    if (ruleOverride && input.whatsappInstanceId && periodLeads !== leads) {
      const keptIds = new Set(periodLeads.map((lead) => lead.id));
      const deferredOut = leads.filter((lead) => !keptIds.has(lead.id));

      if (deferredOut.length > 0) {
        const deferredResolved = await withFirstContactAttribution(
          this.prisma,
          input.workspaceId,
          deferredOut,
          { ruleOverride },
        );
        const eventOnlyIds = (
          scoped
            ? deferredResolved.filter((lead) =>
                this.matchesMetricScopeFilter(lead, scope),
              )
            : deferredResolved
        ).map((lead) => lead.id);

        if (eventOnlyIds.length > 0) {
          this.eventOnlyLeadIds.set(result, eventOnlyIds);
        }
      }
    }

    return result;
  }

  /**
   * Leads (by array returned from getLeads) whose period events still count
   * although they are not leads novos: deferred entries (override mode only).
   */
  private readonly eventOnlyLeadIds = new WeakMap<LeadRecord[], string[]>();

  /**
   * Lead ids whose events are read under a WhatsApp number filter: the leads
   * novos plus, in the rule override mode, the deferred leads that entered in
   * the period (their entry receipts are conversations). Override off: just
   * the leads novos, exactly as before.
   */
  private metricEventLeadIds(leads: LeadRecord[]): string[] {
    const ids = leads.map((lead) => lead.id);
    const extra = this.eventOnlyLeadIds.get(leads);

    return extra ? [...new Set([...ids, ...extra])] : ids;
  }

  private async leadIdsWithLeadSubmittedInScope(
    input: { workspaceId: string; since?: string; until?: string },
    scope: ReportMetricScopeFilter,
  ): Promise<string[]> {
    const events = (await this.prisma.conversionEventLog.findMany({
      where: {
        workspaceId: input.workspaceId,
        ...paidLeadSubmittedWhereFor(await this.ruleOverrideMode(input)),
        leadId: { not: null },
        ...this.metricScopeWhere(scope),
        ...this.eventPeriodWhere(input),
      },
      select: { leadId: true },
    })) as Array<{ leadId: string | null }>;

    return this.uniqueStrings(events.map((event) => event.leadId));
  }

  private matchesMetricScopeFilter(
    item: {
      campaignId: string | null;
      adSetId: string | null;
      adId: string | null;
    },
    scope: ReportMetricScopeFilter,
  ): boolean {
    if (scope.adIds) {
      return Boolean(item.adId && scope.adIds.includes(item.adId));
    }

    if (scope.adSetIds) {
      return Boolean(item.adSetId && scope.adSetIds.includes(item.adSetId));
    }

    if (scope.campaignIds) {
      return Boolean(
        item.campaignId && scope.campaignIds.includes(item.campaignId),
      );
    }

    return true;
  }

  /**
   * Leads que voltaram por anuncio: paid LeadSubmitted events in the period
   * (attributed to the ad that brought them back) from people whose first
   * contact was before the period. Needs a period start; events without a
   * lead id are matched to the lead by phone hash.
   */
  private async getReturningLeadEvents(
    input: {
      workspaceId: string;
      since?: string;
      until?: string;
      whatsappInstanceId?: string;
    },
    scope: ReportMetricScopeFilter = {},
  ): Promise<ConversionEventRecord[]> {
    if (!input.since || !input.until || this.isEmptyMetricScope(scope)) {
      return [];
    }

    const events = (await this.prisma.conversionEventLog.findMany({
      where: {
        workspaceId: input.workspaceId,
        ...paidLeadSubmittedWhereFor(await this.ruleOverrideMode(input)),
        ...this.metricScopeWhere(scope),
        ...this.eventPeriodWhere(input),
      },
      select: {
        id: true,
        leadId: true,
        phoneHash: true,
        customerIdentityKey: true,
        businessSource: true,
        campaignId: true,
        adSetId: true,
        adId: true,
        ctwaClid: true,
        eventName: true,
        eventOccurredAt: true,
        status: true,
        valueCents: true,
        valueSource: true,
        currency: true,
        purchaseKind: true,
      },
    })) as ConversionEventRecord[];

    if (events.length === 0) {
      return [];
    }

    const periodStart = this.eventPeriodWhere(input).eventOccurredAt?.gte;

    if (!periodStart) {
      return [];
    }

    const leadIds = this.uniqueStrings(
      events.map((event) => event.leadId ?? null),
    );
    const phoneHashes = this.uniqueStrings(
      events.map((event) => (event.leadId ? null : event.phoneHash)),
    );
    const returningLeads: Array<{ id: string; phoneHash: string }> = [];
    const leadIdChunks = chunked(leadIds);
    const phoneHashChunks = chunked(phoneHashes);

    for (
      let index = 0;
      index < Math.max(leadIdChunks.length, phoneHashChunks.length);
      index += 1
    ) {
      const ids = leadIdChunks[index] ?? [];
      const hashes = phoneHashChunks[index] ?? [];
      const rows = (await this.prisma.lead.findMany({
        where: {
          workspaceId: input.workspaceId,
          ...(input.whatsappInstanceId
            ? { whatsappInstanceId: input.whatsappInstanceId }
            : {}),
          AND: [
            {
              OR: [
                ...(ids.length ? [{ id: { in: ids } }] : []),
                ...(hashes.length ? [{ phoneHash: { in: hashes } }] : []),
              ],
            },
            leadFirstContactBeforeWhere(periodStart),
          ],
        },
        select: { id: true, phoneHash: true },
      })) as Array<{ id: string; phoneHash: string }>;

      returningLeads.push(...rows);
    }

    const returningIds = new Set(returningLeads.map((lead) => lead.id));
    const leadIdByPhoneHash = new Map(
      returningLeads.map((lead) => [lead.phoneHash, lead.id]),
    );

    return events.flatMap((event) => {
      const leadId =
        event.leadId ??
        (event.phoneHash ? leadIdByPhoneHash.get(event.phoneHash) : undefined);

      return leadId && returningIds.has(leadId) ? [{ ...event, leadId }] : [];
    });
  }

  private async resolveWhatsappInstance(input: {
    workspaceId: string;
    whatsappInstanceId?: string;
  }): Promise<WhatsappInstanceRecord | null> {
    if (!input.whatsappInstanceId) {
      return null;
    }

    const instance = (await this.prisma.whatsappInstance.findFirst({
      where: {
        id: input.whatsappInstanceId,
        workspaceId: input.workspaceId,
      },
      select: { id: true, name: true },
    })) as WhatsappInstanceRecord | null;

    if (!instance) {
      throw new NotFoundException("Número WhatsApp não encontrado");
    }

    return instance;
  }

  private requestedCampaignIds(input: {
    campaignId?: string;
    campaignIds?: string[];
  }): string[] {
    return [
      ...new Set(
        [input.campaignId, ...(input.campaignIds ?? [])].filter(
          (campaignId): campaignId is string => Boolean(campaignId),
        ),
      ),
    ];
  }

  private async resolveCampaigns(input: {
    workspaceId: string;
    campaignId?: string;
    campaignIds?: string[];
    businessId?: string;
    adAccountId?: string;
    adAccountIds?: string[];
  }): Promise<MetaCampaignRecord[]> {
    const campaignIds = this.requestedCampaignIds(input);

    if (!campaignIds.length) {
      return [];
    }

    if (campaignIds.length > 10) {
      throw new BadRequestException(
        "No máximo 10 campanhas podem ser selecionadas",
      );
    }

    const requestedAccountIds = [
      ...new Set(
        [input.adAccountId, ...(input.adAccountIds ?? [])].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ];
    const activeAccounts = await this.prisma.metaReportingAccount.findMany({
      where: {
        workspaceId: input.workspaceId,
        active: true,
        ...(input.businessId ? { businessId: input.businessId } : {}),
        // Mesmo recorte de contas do metaHierarchyScope (adAccountId + adAccountIds).
        ...(requestedAccountIds.length
          ? { adAccountId: { in: requestedAccountIds } }
          : {}),
      },
      select: { adAccountId: true },
    });
    const campaigns = (await this.prisma.metaCampaign.findMany({
      where: {
        workspaceId: input.workspaceId,
        campaignId: { in: campaignIds },
        ...(input.businessId ? { businessId: input.businessId } : {}),
        adAccountId: {
          in: activeAccounts.map((account) => account.adAccountId),
        },
      },
      select: {
        campaignId: true,
        name: true,
        status: true,
        effectiveStatus: true,
        objective: true,
        dailyBudgetCents: true,
        lifetimeBudgetCents: true,
        businessId: true,
        adAccountId: true,
        whatsappClassification: true,
        spendCents: true,
        metaConversationsStarted: true,
      },
    })) as MetaCampaignRecord[];

    if (campaigns.length !== campaignIds.length) {
      throw new NotFoundException("Campanha não encontrada");
    }

    const byCampaignId = new Map(
      campaigns.map((campaign) => [campaign.campaignId, campaign]),
    );

    return campaignIds.map((campaignId) => byCampaignId.get(campaignId)!);
  }

  private async getCampaignInstanceLeads(input: {
    workspaceId: string;
    campaignIds: string[];
    since?: string;
    until?: string;
  }): Promise<CampaignInstanceLeadsResult> {
    const rawGroups = await this.prisma.lead.groupBy({
      by: ["whatsappInstanceId"],
      where: {
        workspaceId: input.workspaceId,
        campaignId: { in: input.campaignIds },
        ...this.leadPeriodWhere(input),
      },
      _count: { _all: true },
    });
    const groups = rawGroups as CampaignInstanceLeadGroup[];
    const instanceIds = groups.flatMap((group) =>
      group.whatsappInstanceId ? [group.whatsappInstanceId] : [],
    );

    if (!instanceIds.length) {
      return {
        leads: [],
        instanceIdsWithLeads: new Set(
          groups.map((group) => group.whatsappInstanceId),
        ),
      };
    }

    const instances = await this.prisma.whatsappInstance.findMany({
      where: {
        workspaceId: input.workspaceId,
        status: "active",
        id: { in: instanceIds },
      },
      select: { id: true, name: true },
    });
    const instancesById = new Map(
      instances.map((instance) => [instance.id, instance.name]),
    );

    return {
      instanceIdsWithLeads: new Set(
        groups.map((group) => group.whatsappInstanceId),
      ),
      leads: groups.flatMap((group) => {
        const instanceName = group.whatsappInstanceId
          ? instancesById.get(group.whatsappInstanceId)
          : undefined;

        return group.whatsappInstanceId && instanceName
          ? [
              {
                instanceId: group.whatsappInstanceId,
                instanceName,
                leads: group._count._all,
              },
            ]
          : [];
      }),
    };
  }

  private campaignMetaMetricsScope(input: {
    whatsappInstanceId?: string;
    instanceIdsWithLeads: Set<string | null>;
    hasInsightRows: boolean;
  }): "campaign" | "campaign_shared" | "campaign_unsynced" {
    if (!input.hasInsightRows) {
      return "campaign_unsynced";
    }

    if (!input.whatsappInstanceId) {
      return "campaign";
    }

    const leadsOnOtherInstances = [...input.instanceIdsWithLeads].some(
      (instanceId) => instanceId !== input.whatsappInstanceId,
    );

    return leadsOnOtherInstances ? "campaign_shared" : "campaign";
  }

  private toCampaignOptionStatus(
    status: string | null,
  ): "active" | "paused" | "unknown" {
    const normalized = (status ?? "").toUpperCase();

    if (normalized === "ACTIVE") {
      return "active";
    }

    if (normalized === "PAUSED") {
      return "paused";
    }

    return "unknown";
  }

  private metricScopeWhere(scope: ReportMetricScopeFilter) {
    if (scope.adIds) {
      return { adId: { in: scope.adIds } };
    }

    if (scope.adSetIds) {
      return { adSetId: { in: scope.adSetIds } };
    }

    if (scope.campaignIds) {
      return { campaignId: { in: scope.campaignIds } };
    }

    return {};
  }

  private isEmptyMetricScope(scope: ReportMetricScopeFilter): boolean {
    return (
      (scope.adIds !== undefined && scope.adIds.length === 0) ||
      (scope.adSetIds !== undefined && scope.adSetIds.length === 0) ||
      (scope.campaignIds !== undefined && scope.campaignIds.length === 0)
    );
  }

  private async getFunnelStages(
    workspaceId: string,
  ): Promise<FunnelStageConfigurationDto[]> {
    const configuration =
      await this.funnelConfiguration.getConfiguration(workspaceId);

    return configuration.stages;
  }

  private async hasLeadEvidence(input: {
    workspaceId: string;
    campaignId?: string;
    adSetId?: string;
    adId?: string;
  }): Promise<boolean> {
    const leads = await this.prisma.lead.findMany({
      where: {
        workspaceId: input.workspaceId,
        ...(input.campaignId ? { campaignId: input.campaignId } : {}),
        ...(input.adSetId ? { adSetId: input.adSetId } : {}),
        ...(input.adId ? { adId: input.adId } : {}),
      },
      select: { id: true },
      take: 1,
    });

    return leads.length > 0;
  }

  private async loadLeadEvidence(input: {
    workspaceId: string;
    campaignIds: string[];
    adSetIds: string[];
    adIds: string[];
  }): Promise<LeadEvidenceMaps> {
    const evidence: LeadEvidenceMaps = {
      campaigns: new Set(),
      adSets: new Set(),
      ads: new Set(),
    };

    if (
      input.campaignIds.length === 0 &&
      input.adSetIds.length === 0 &&
      input.adIds.length === 0
    ) {
      return evidence;
    }

    const leads = (await this.prisma.lead.findMany({
      where: {
        workspaceId: input.workspaceId,
        OR: [
          ...(input.campaignIds.length
            ? [{ campaignId: { in: input.campaignIds } }]
            : []),
          ...(input.adSetIds.length
            ? [{ adSetId: { in: input.adSetIds } }]
            : []),
          ...(input.adIds.length ? [{ adId: { in: input.adIds } }] : []),
        ],
      },
      select: {
        campaignId: true,
        adSetId: true,
        adId: true,
      },
    })) as LeadRecord[];

    const adSetIds = new Set(input.adSetIds);
    const adIds = new Set(input.adIds);

    for (const lead of leads) {
      if (lead.campaignId) {
        evidence.campaigns.add(lead.campaignId);
      }

      if (lead.adSetId && adSetIds.has(lead.adSetId)) {
        evidence.adSets.add(lead.adSetId);
      }

      if (lead.adId && adIds.has(lead.adId)) {
        evidence.ads.add(lead.adId);
      }
    }

    return evidence;
  }

  private campaignMetricOverrides(
    adSets: MetaAdSetRecord[],
    ads: MetaAdRecord[],
  ): Map<string, CampaignMetricOverride> {
    const metrics = new Map<string, CampaignMetricOverride>();

    for (const adSet of adSets) {
      const current =
        metrics.get(adSet.campaignId) ??
        ({
          spendCents: 0,
          metaConversationsStarted: 0,
          adSetIds: new Set<string>(),
          adIds: new Set<string>(),
        } satisfies CampaignMetricOverride);

      current.spendCents += adSet.spendCents;
      current.metaConversationsStarted += adSet.metaConversationsStarted;
      current.adSetIds.add(adSet.adSetId);
      metrics.set(adSet.campaignId, current);
    }

    for (const ad of ads) {
      if (metrics.has(ad.campaignId)) {
        continue;
      }

      const current =
        metrics.get(ad.campaignId) ??
        ({
          spendCents: 0,
          metaConversationsStarted: 0,
          adSetIds: new Set<string>(),
          adIds: new Set<string>(),
        } satisfies CampaignMetricOverride);

      current.spendCents += ad.spendCents;
      current.metaConversationsStarted += ad.metaConversationsStarted;
      current.adIds.add(ad.adId);
      metrics.set(ad.campaignId, current);
    }

    return metrics;
  }

  private dailyCampaignMetrics(
    insights: MetaCampaignDailyInsightRecord[],
  ): Map<string, CampaignMetricOverride> {
    const metrics = new Map<string, CampaignMetricOverride>();

    for (const insight of insights) {
      const current =
        metrics.get(insight.campaignId) ??
        ({
          spendCents: 0,
          metaConversationsStarted: 0,
          adSetIds: new Set<string>(),
          adIds: new Set<string>(),
        } satisfies CampaignMetricOverride);

      current.spendCents += insight.spendCents;
      current.metaConversationsStarted += insight.metaConversationsStarted;
      metrics.set(insight.campaignId, current);
    }

    return metrics;
  }

  /**
   * Ad set/ad records whose Meta columns are replaced by the sums of their
   * stored daily rows in [since, until] (zero without rows).
   */
  private async withPeriodChildMetrics(input: {
    workspaceId: string;
    since: string;
    until: string;
    adSets: MetaAdSetRecord[];
    ads: MetaAdRecord[];
  }): Promise<readonly [MetaAdSetRecord[], MetaAdRecord[]]> {
    const localDate = { gte: input.since, lte: input.until };
    const select = {
      localDate: true,
      spendCents: true,
      metaConversationsStarted: true,
    };
    const [adSetRows, adRows] = (await Promise.all([
      input.adSets.length
        ? this.prisma.metaAdSetDailyInsight.findMany({
            where: {
              workspaceId: input.workspaceId,
              adSetId: { in: input.adSets.map((adSet) => adSet.adSetId) },
              localDate,
            },
            select: { adSetId: true, ...select },
          })
        : Promise.resolve([]),
      input.ads.length
        ? this.prisma.metaAdDailyInsight.findMany({
            where: {
              workspaceId: input.workspaceId,
              adId: { in: input.ads.map((ad) => ad.adId) },
              localDate,
            },
            select: { adId: true, ...select },
          })
        : Promise.resolve([]),
    ])) as [MetaAdSetDailyInsightRecord[], MetaAdDailyInsightRecord[]];
    const byAdSet = this.periodDailyEntityMetrics({
      entityIds: input.adSets.map((adSet) => adSet.adSetId),
      entityId: (row: MetaAdSetDailyInsightRecord) => row.adSetId,
      insights: adSetRows,
      since: input.since,
      until: input.until,
    });
    const byAd = this.periodDailyEntityMetrics({
      entityIds: input.ads.map((ad) => ad.adId),
      entityId: (row: MetaAdDailyInsightRecord) => row.adId,
      insights: adRows,
      since: input.since,
      until: input.until,
    });

    return [
      input.adSets.map((adSet) => ({
        ...adSet,
        spendCents: byAdSet?.get(adSet.adSetId)?.spendCents ?? 0,
        metaConversationsStarted:
          byAdSet?.get(adSet.adSetId)?.metaConversationsStarted ?? 0,
      })),
      input.ads.map((ad) => ({
        ...ad,
        spendCents: byAd?.get(ad.adId)?.spendCents ?? 0,
        metaConversationsStarted:
          byAd?.get(ad.adId)?.metaConversationsStarted ?? 0,
      })),
    ] as const;
  }

  /** Period metrics for every entity: missing daily rows count as zero. */
  private periodMetricsWithZeros(
    entityIds: string[],
    metrics: Map<string, CampaignMetricOverride>,
  ): Map<string, CampaignMetricOverride> {
    const result = new Map(metrics);

    for (const entityId of entityIds) {
      if (!result.has(entityId)) {
        result.set(entityId, {
          spendCents: 0,
          metaConversationsStarted: 0,
          adSetIds: new Set<string>(),
          adIds: new Set<string>(),
        });
      }
    }

    return result;
  }

  /**
   * Meta metrics of the requested period from the stored daily rows; an
   * entity without rows in the period counts as zero. `null` (entity
   * snapshot) only without a period: the snapshot holds the totals of the
   * last sync window, never of an arbitrary period.
   */
  private periodDailyEntityMetrics<
    T extends {
      localDate: string;
      spendCents: number;
      metaConversationsStarted: number;
    },
  >(input: {
    entityIds: string[];
    entityId: (insight: T) => string;
    insights: T[];
    since?: string;
    until?: string;
  }): Map<string, EntityMetricOverride> | null {
    if (!input.since || !input.until) {
      return null;
    }

    const metrics = new Map<string, EntityMetricOverride>(
      input.entityIds.map((entityId) => [
        entityId,
        { spendCents: 0, metaConversationsStarted: 0 },
      ]),
    );

    for (const insight of input.insights) {
      const entityId = input.entityId(insight);
      const current = metrics.get(entityId) ?? {
        spendCents: 0,
        metaConversationsStarted: 0,
      };

      current.spendCents += insight.spendCents;
      current.metaConversationsStarted += insight.metaConversationsStarted;
      metrics.set(entityId, current);
    }

    return metrics;
  }

  private summaryMetricScope(
    input: ReportFilterInput,
    campaignIds: string[],
  ): ReportMetricScopeFilter {
    // nod (achado da revisão da 6.3b; o SaaS também não tinha): várias
    // campanhas (campaignIds) também recortam o resumo, senão os leads do
    // resumo seriam do workspace inteiro e o investimento só das campanhas.
    return input.businessId ||
      input.adAccountId ||
      input.adAccountIds?.length ||
      input.campaignId ||
      input.campaignIds?.length ||
      input.adSetId ||
      input.adId
      ? { campaignIds }
      : {};
  }

  private dailyComparison(input: {
    dailyInsights: MetaCampaignDailyInsightRecord[];
    events: ConversionEventRecord[];
    leads: LeadRecord[];
    returningEvents: ConversionEventRecord[];
    since: string;
    until: string;
  }): ReportDailyComparisonPointDto[] {
    const timezone = this.reportTimezone();
    const metaByDate = new Map<string, number>();
    const spendByDate = new Map<string, number>();

    for (const insight of input.dailyInsights) {
      metaByDate.set(
        insight.localDate,
        (metaByDate.get(insight.localDate) ?? 0) +
          insight.metaConversationsStarted,
      );
      spendByDate.set(
        insight.localDate,
        (spendByDate.get(insight.localDate) ?? 0) + insight.spendCents,
      );
    }

    const dateKey = (date: Date) => dateInTimezone(date, timezone);
    // Like for like with Meta: conversations started (same events and rule
    // as "Conversas por anuncio"), apart from the Lead event (leads novos).
    const adConversationsByDate =
      this.metricsEngine.dailyAdConversationCounts(
        { events: input.events, returningEvents: input.returningEvents },
        dateKey,
      );
    const realByDate = this.metricsEngine.dailyRealConversationCounts(
      { leads: input.leads },
      dateKey,
    );
    const returningByDate = this.metricsEngine.dailyReturningLeadCounts(
      { returningEvents: input.returningEvents },
      dateKey,
    );
    const trafficRevenueByDate = this.metricsEngine.dailyTrafficRevenueCents(
      { events: input.events },
      dateKey,
    );

    return this.reportDateRange(input.since, input.until).map((date) => ({
      date,
      metaConversationsStarted: metaByDate.get(date) ?? 0,
      adConversationsStarted: adConversationsByDate.get(date) ?? 0,
      realConversations: realByDate.get(date) ?? 0,
      returningLeads: returningByDate.get(date) ?? 0,
      spendCents: spendByDate.get(date) ?? 0,
      trafficRevenueCents: trafficRevenueByDate.get(date) ?? 0,
    }));
  }

  private reportDateRange(since: string, until: string): string[] {
    const current = new Date(`${since}T12:00:00.000Z`);
    const last = new Date(`${until}T12:00:00.000Z`);
    const dates: string[] = [];

    while (current <= last) {
      dates.push(current.toISOString().slice(0, 10));
      current.setUTCDate(current.getUTCDate() + 1);
    }

    return dates;
  }

  private eventPeriodWhere(input: { since?: string; until?: string }) {
    if (!input.since || !input.until) {
      return {};
    }

    return {
      eventOccurredAt: dateRangeInTimezone(
        input.since,
        input.until,
        this.reportTimezone(),
      ),
    };
  }

  private leadPeriodWhere(input: { since?: string; until?: string }) {
    const range = this.leadPeriodRange(input);

    return range ? leadFirstContactInRangeWhere(range) : {};
  }

  /**
   * Tarefa 20 report mode, memoized for a few seconds per workspace+period
   * (one report asks it several times). Flag off: false without any query.
   */
  private readonly ruleOverrideModes = new Map<
    string,
    { at: number; value: Promise<boolean> }
  >();

  private ruleOverrideMode(input: {
    workspaceId: string;
    since?: string;
    until?: string;
  }): Promise<boolean> {
    const env = this.env ?? process.env;
    // Same parser as the rules: on by default (produção direta).
    if (!leadSubmittedRuleOverrideEnabled(env)) return Promise.resolve(false);
    const key = `${input.workspaceId}|${input.since ?? ""}|${input.until ?? ""}`;
    const now = Date.now();
    const cached = this.ruleOverrideModes.get(key);
    if (cached && now - cached.at < 30_000) return cached.value;
    if (this.ruleOverrideModes.size > 500) this.ruleOverrideModes.clear();
    const value = resolveRuleOverrideReportMode(
      this.prisma,
      input.workspaceId,
      this.leadPeriodRange(input),
      env,
    ).catch(() => false);
    this.ruleOverrideModes.set(key, { at: now, value });
    return value;
  }

  private leadPeriodRange(input: {
    since?: string;
    until?: string;
  }): LeadPeriodRange | null {
    if (!input.since || !input.until) {
      return null;
    }

    return dateRangeInTimezone(input.since, input.until, this.reportTimezone());
  }

  private conversionAuditEventDto(
    event: ConversionAuditEventRecord,
    eventLabels: Map<string, string>,
    context: ConversionAuditContext,
  ): ConversionAuditEventDto {
    const lead =
      (event.leadId ? context.leadsById.get(event.leadId) : undefined) ??
      (event.phoneHash
        ? context.leadsByPhoneHash.get(event.phoneHash)
        : undefined);
    const deliveryState = this.conversionAuditDeliveryState(event.status);
    const source = this.conversionAuditSource(event.sourceTrigger);
    const inferredErrorCode =
      event.errorCode ??
      this.conversionAuditInferredReasonCode(
        event,
        this.conversionAuditMissingFields(event),
      );

    return {
      id: event.id,
      eventName: event.eventName,
      eventLabel:
        eventLabels.get(event.eventName) ??
        this.conversionEventLabel(event.eventName),
      deliveryState,
      // Tarefa 20: entry receipt deferred to the provider rule (never queued).
      ...(event.status === "not_eligible" &&
      event.errorCode === "lead_submitted_deferred_to_rule"
        ? {
            statusLabel: "Adiado para a regra",
            statusDetail:
              "Entrada registrada; o Lead recebido vai para a Meta quando a regra for acionada",
          }
        : {
            statusLabel: this.conversionAuditStatusLabel(event.status),
            statusDetail: this.conversionAuditStatusDetail(event.status, event),
          }),
      source,
      sourceLabel: this.conversionAuditSourceLabel(source, event.sourcePayload),
      leadId: lead?.id ?? null,
      leadName: lead?.name ?? null,
      phoneDisplay: lead?.phoneDisplay ?? null,
      campaignId: event.campaignId,
      campaignName: event.campaignId
        ? (context.campaigns.get(event.campaignId)?.name ?? null)
        : null,
      adSetId: event.adSetId,
      adSetName: event.adSetId
        ? (context.adSets.get(event.adSetId)?.name ?? null)
        : null,
      adId: event.adId,
      adName: event.adId ? (context.ads.get(event.adId)?.name ?? null) : null,
      pixelId: event.pixelId,
      pageId: event.pageId,
      occurredAt: event.eventOccurredAt.toISOString(),
      sentAt: event.sentAt?.toISOString() ?? null,
      status: event.status,
      canRetry: canRetryConversionEvent(event),
      canRetryRejected: canRetryFixableMetaRejectionConversionEvent(event),
      providerResponseSummary:
        event.status === "sent" && event.providerResponseSummary != null
          ? "Meta confirmou o recebimento"
          : null,
      errorCode: inferredErrorCode,
      errorMessage: inferredErrorCode
        ? this.conversionAuditEventError(event, inferredErrorCode)
        : null,
      valueSource: event.valueSource ?? null,
    };
  }

  /** Value corrected after the record (sourcePayload.valueCorrection). */
  private conversionAuditValueCorrection(
    event: ConversionAuditEventDetailRecord,
  ): ConversionAuditEventDetailDto["valueCorrection"] {
    const correction = this.conversionAuditObject(
      this.conversionAuditObject(event.sourcePayload)?.valueCorrection,
    );
    const previousValueCents = correction?.previousValueCents;
    if (
      typeof previousValueCents !== "number" ||
      !Number.isSafeInteger(previousValueCents) ||
      previousValueCents <= 0 ||
      !event.valueCents ||
      previousValueCents === event.valueCents
    )
      return null;
    return {
      previousValueCents,
      valueCents: event.valueCents,
      currency: event.currency,
    };
  }

  private conversionAuditSourceSnapshot(
    event: ConversionAuditEventDetailRecord,
    ingestionSummary: unknown,
  ): ConversionAuditEventDetailDto["sourceSnapshot"] {
    const stored = this.conversionAuditObject(event.sourcePayload);
    if (stored) {
      return {
        mode: "stored_normalized",
        label: "Entrada normalizada armazenada",
        payload: stored,
      };
    }

    const summary = this.conversionAuditObject(ingestionSummary);
    const nestedSource = summary
      ? this.conversionAuditObject(summary.sourcePayload)
      : null;
    if (nestedSource) {
      return {
        mode: "stored_normalized",
        label: "Entrada normalizada armazenada na ingestão",
        payload: nestedSource,
      };
    }

    if (summary) {
      return {
        mode: "historical_summary",
        label: "Resumo histórico com contexto interno reconstruído",
        payload: {
          ...summary,
          reconstructedEventContext:
            this.conversionAuditReconstructedSource(event),
        },
      };
    }

    return {
      mode: "reconstructed",
      label: "Registro interno reconstruído; entrada original indisponível",
      payload: this.conversionAuditReconstructedSource(event),
    };
  }

  private conversionAuditReconstructedSource(
    event: ConversionAuditEventDetailRecord,
  ): Record<string, unknown> {
    return {
      sourceTrigger: event.sourceTrigger,
      sourceEventId: event.sourceEventId,
      eventId: event.eventId,
      eventName: event.eventName,
      eventOccurredAt: event.eventOccurredAt.toISOString(),
      phoneHash: event.phoneHash,
      campaignId: event.campaignId,
      adSetId: event.adSetId,
      adId: event.adId,
      ctwaClid: event.ctwaClid,
      valueCents: event.valueCents,
      currency: event.currency,
      contentName: event.contentName,
    };
  }

  private reconstructMetaCapiRequest(
    event: ConversionAuditEventDetailRecord,
  ): Record<string, unknown> | null {
    const eventId = event.eventId ?? event.dedupeKey;
    if (
      !isSupportedConversionEventName(event.eventName) ||
      !eventId ||
      !event.phoneHash ||
      !event.ctwaClid ||
      !event.pageId ||
      !event.adId
    ) {
      return null;
    }

    const customData = this.conversionAuditObject(
      event.customData,
    ) as ConversionEventCustomDataDto | null;

    return buildMetaCapiPayload({
      eventName: event.eventName,
      eventTime: event.eventOccurredAt,
      eventId,
      phoneHash: event.phoneHash,
      ctwaClid: event.ctwaClid,
      pageId: event.pageId,
      adId: event.adId,
      valueCents: event.valueCents,
      currency: event.currency,
      contentName: event.contentName,
      customData,
    }) as unknown as Record<string, unknown>;
  }

  private conversionAuditObject(
    value: unknown,
  ): Record<string, unknown> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }

    return this.conversionAuditSanitizeValue(value) as Record<string, unknown>;
  }

  private conversionAuditSanitizeValue(value: unknown, key = ""): unknown {
    if (
      key &&
      /(access[_-]?token|authorization|password|secret|encrypted|tokenIv|tokenTag)/i.test(
        key,
      )
    ) {
      return "[redacted]";
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.conversionAuditSanitizeValue(item));
    }

    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([entryKey, entryValue]) => [
          entryKey,
          this.conversionAuditSanitizeValue(entryValue, entryKey),
        ]),
      );
    }

    return value;
  }

  private conversionAuditMissingFields(
    event: Pick<
      ConversionAuditEventDetailRecord,
      | "eventName"
      | "status"
      | "phoneHash"
      | "adId"
      | "ctwaClid"
      | "pixelId"
      | "pageId"
      | "valueCents"
    >,
  ): string[] {
    const missing: string[] = [];

    if (!event.phoneHash) {
      missing.push("phone_hash");
    }
    if (!event.adId) {
      missing.push("ad_id");
    }
    if (!event.ctwaClid) {
      missing.push("ctwa_clid");
    }
    if (event.eventName === "Purchase" && event.valueCents == null) {
      missing.push("value");
    }
    if (event.status === "not_configured") {
      if (!event.pixelId) {
        missing.push("pixel_id");
      }
      if (!event.pageId) {
        missing.push("page_id");
      }
    }

    return missing;
  }

  private conversionAuditInferredReasonCode(
    event: Pick<ConversionAuditEventRecord, "status">,
    missingFields: string[],
  ): string | null {
    if (
      ![
        "not_eligible",
        "pending_meta_context",
        "pending_value",
        "not_configured",
      ].includes(event.status)
    ) {
      return null;
    }

    if (missingFields.includes("phone_hash")) {
      return "MissingPhoneHash";
    }
    if (missingFields.includes("ad_id")) {
      return "MissingAdId";
    }
    if (missingFields.includes("ctwa_clid")) {
      return "MissingCtwaClid";
    }
    if (missingFields.includes("value")) {
      return "EventValueMissing";
    }
    if (
      missingFields.includes("pixel_id") ||
      missingFields.includes("page_id")
    ) {
      return "MissingMetaDestination";
    }

    return null;
  }

  private conversionAuditMissingFieldsReason(missingFields: string[]): string {
    const labels: Record<string, string> = {
      phone_hash: "telefone identificável",
      ad_id: "anúncio de origem",
      ctwa_clid: "identificador de clique",
      value: "valor da conversão",
      pixel_id: "pixel Meta",
      page_id: "página Facebook",
    };
    const readable = missingFields.map((field) => labels[field] ?? field);

    return `Campos obrigatórios ausentes: ${readable.join(", ")}`;
  }

  private async conversionAuditContext(
    workspaceId: string,
    events: ConversionAuditEventRecord[],
  ): Promise<ConversionAuditContext> {
    const leadIds = this.uniqueStrings(events.map((event) => event.leadId));
    const phoneHashes = this.uniqueStrings(
      events.map((event) => event.phoneHash),
    );
    const campaignIds = this.uniqueStrings(
      events.map((event) => event.campaignId),
    );
    const adSetIds = this.uniqueStrings(events.map((event) => event.adSetId));
    const adIds = this.uniqueStrings(events.map((event) => event.adId));
    const [leads, campaigns, adSets, ads] = await Promise.all([
      leadIds.length || phoneHashes.length
        ? (this.prisma.lead.findMany({
            where: {
              workspaceId,
              OR: [
                ...(leadIds.length ? [{ id: { in: leadIds } }] : []),
                ...(phoneHashes.length
                  ? [{ phoneHash: { in: phoneHashes } }]
                  : []),
              ],
            },
            select: {
              id: true,
              name: true,
              phoneDisplay: true,
              phoneHash: true,
            },
          }) as Promise<ConversionAuditLeadRecord[]>)
        : Promise.resolve([] as ConversionAuditLeadRecord[]),
      campaignIds.length
        ? (this.prisma.metaCampaign.findMany({
            where: { workspaceId, campaignId: { in: campaignIds } },
            select: { campaignId: true, name: true },
          }) as Promise<ConversionAuditCampaignRecord[]>)
        : Promise.resolve([] as ConversionAuditCampaignRecord[]),
      adSetIds.length
        ? (this.prisma.metaAdSet.findMany({
            where: { workspaceId, adSetId: { in: adSetIds } },
            select: { adSetId: true, name: true },
          }) as Promise<ConversionAuditAdSetRecord[]>)
        : Promise.resolve([] as ConversionAuditAdSetRecord[]),
      adIds.length
        ? (this.prisma.metaAd.findMany({
            where: { workspaceId, adId: { in: adIds } },
            select: { adId: true, name: true },
          }) as Promise<ConversionAuditAdRecord[]>)
        : Promise.resolve([] as ConversionAuditAdRecord[]),
    ]);

    return {
      leadsById: new Map(leads.map((lead) => [lead.id, lead])),
      leadsByPhoneHash: new Map(leads.map((lead) => [lead.phoneHash, lead])),
      campaigns: new Map(
        campaigns.map((campaign) => [campaign.campaignId, campaign]),
      ),
      adSets: new Map(adSets.map((adSet) => [adSet.adSetId, adSet])),
      ads: new Map(ads.map((ad) => [ad.adId, ad])),
    };
  }

  private conversionAuditPeriodWhere(input: {
    since?: string;
    until?: string;
  }) {
    if (!input.since || !input.until) {
      return {};
    }

    return {
      eventOccurredAt: dateRangeInTimezone(
        input.since,
        input.until,
        this.reportTimezone(),
      ),
    };
  }

  private reportTimezone(): string {
    return process.env.WPPTRACK_REPORT_TIMEZONE ?? "America/Sao_Paulo";
  }

  private uniqueStrings(values: Array<string | null>): string[] {
    return [
      ...new Set(values.filter((value): value is string => Boolean(value))),
    ];
  }

  private conversionAuditWhere(
    input: ConversionAuditFilters,
  ): Prisma.ConversionEventLogWhereInput {
    return {
      workspaceId: input.workspaceId,
      ...this.conversionAuditPeriodWhere(input),
      ...(input.eventName ? { eventName: input.eventName } : {}),
      ...(input.deliveryState
        ? { status: { in: this.conversionAuditStatuses(input.deliveryState) } }
        : {}),
      AND: [
        this.conversionAuditSourceWhere(input.source),
        { NOT: { sourceTrigger: "auto_lead", ctwaClid: null } },
      ],
    };
  }

  private conversionAuditSourceWhere(
    source?: ConversionAuditSourceDto,
  ): Prisma.ConversionEventLogWhereInput {
    if (!source) {
      return {};
    }

    if (source === "external_integration") {
      return { sourceTrigger: { startsWith: "external_mysql:" } };
    }

    if (source === "whatsapp_automation") {
      return {
        OR: [
          { sourceTrigger: { in: ["keyword", "whatsapp_label"] } },
          { sourceTrigger: { startsWith: "inbound_webhook:" } },
        ],
      };
    }

    if (source === "system") {
      return { sourceTrigger: "auto_lead" };
    }

    if (source === "manual_test") {
      return { sourceTrigger: "manual_test" };
    }

    if (source === "manual") {
      return { sourceTrigger: "manual_conversion" };
    }

    return {
      NOT: {
        OR: [
          { sourceTrigger: { startsWith: "external_mysql:" } },
          {
            sourceTrigger: {
              in: [
                "keyword",
                "whatsapp_label",
                "auto_lead",
                "manual_test",
                "manual_conversion",
              ],
            },
          },
        ],
      },
    };
  }

  private conversionAuditStatuses(
    state: ConversionAuditDeliveryStateDto,
  ): ConversionEventLogStatusDto[] {
    const statuses: Record<
      ConversionAuditDeliveryStateDto,
      ConversionEventLogStatusDto[]
    > = {
      sent: ["sent"],
      queued: ["ready_to_send", "queued", "dispatching" as ConversionEventLogStatusDto],
      blocked: ["pending_meta_context", "pending_value", "not_configured"],
      failed: ["error", "delivery_unknown" as ConversionEventLogStatusDto],
      not_eligible: ["not_eligible"],
      shadow: ["shadow_observed"],
      historical: ["imported"],
      discarded: ["skipped"],
    };

    return statuses[state];
  }

  private conversionAuditDeliveryState(
    status: ConversionEventLogStatusDto,
  ): ConversionAuditDeliveryStateDto {
    const states: ConversionAuditDeliveryStateDto[] = [
      "sent",
      "queued",
      "blocked",
      "failed",
      "not_eligible",
      "shadow",
      "historical",
      "discarded",
    ];

    return (
      states.find((state) =>
        this.conversionAuditStatuses(state).includes(status),
      ) ?? "blocked"
    );
  }

  private conversionAuditStateCount(
    counts: Map<string, number>,
    state: ConversionAuditDeliveryStateDto,
  ): number {
    return this.conversionAuditStatuses(state).reduce(
      (total, status) => total + (counts.get(status) ?? 0),
      0,
    );
  }

  private conversionAuditStatusLabel(
    status: ConversionEventLogStatusDto,
  ): string {
    const labels: Record<ConversionEventLogStatusDto, string> = {
      pending_meta_context: "Bloqueado",
      pending_value: "Bloqueado",
      ready_to_send: "Pronto para envio",
      queued: "Na fila",
      sent: "Enviado",
      error: "Falhou",
      imported: "Histórico",
      not_eligible: "Não elegível",
      shadow_observed: "Observado em sombra",
      not_configured: "Bloqueado",
      skipped: "Descartado",
    };

    return labels[status] ?? SENDER_STATUS_TEXT[status]?.label ?? "Status desconhecido";
  }

  private conversionAuditStatusDetail(
    status: ConversionEventLogStatusDto,
    event?: ConversionAuditEventRecord,
  ): string {
    const details: Record<ConversionEventLogStatusDto, string> = {
      pending_meta_context: "Aguardando identificação de anúncio e conversa",
      pending_value: "Aguardando valor do evento",
      ready_to_send: "Pronto para entrar na fila de envio",
      queued: "Aguardando processamento da fila Meta",
      sent: "Recebido pela Meta",
      error: "O envio não foi concluído",
      imported: "Marco histórico, sem reenvio para a Meta",
      not_eligible: event
        ? this.conversionAuditNotEligibleDetail(event)
        : "Sem dados obrigatórios, sem envio para a Meta",
      shadow_observed: "Coletado antes do corte, sem envio pelo WppTrack",
      not_configured: "Destino Meta ainda não configurado",
      skipped: "Descartado pelas regras de validação",
    };

    return details[status] ?? SENDER_STATUS_TEXT[status]?.detail ?? "Status sem descrição";
  }

  private conversionAuditNotEligibleDetail(
    event: ConversionAuditEventRecord,
  ): string {
    const missingFields = this.conversionAuditMissingFields(event);

    return missingFields.length
      ? this.conversionAuditMissingFieldsReason(missingFields)
      : "Sem dados obrigatórios, sem envio para a Meta";
  }

  private conversionAuditSource(
    sourceTrigger?: string | null,
  ): ConversionAuditSourceDto {
    if ((sourceTrigger ?? "").startsWith("external_mysql:")) {
      return "external_integration";
    }

    if (["keyword", "whatsapp_label"].includes(sourceTrigger ?? "")) {
      return "whatsapp_automation";
    }

    if (sourceTrigger === "auto_lead") {
      return "system";
    }

    if (sourceTrigger === "manual_test") {
      return "manual_test";
    }

    if (sourceTrigger === "manual_conversion") {
      return "manual";
    }

    return "other";
  }

  private conversionAuditSourceLabel(
    source: ConversionAuditSourceDto,
    sourcePayload?: unknown,
  ): string {
    if (source === "manual") {
      const payload = readManualSourcePayload(sourcePayload);
      const title = payload?.origin === "kanban" ? "Manual (Kanban)" : "Manual";
      return payload?.createdByName
        ? `${title} por ${payload.createdByName}`
        : title;
    }
    const labels: Record<ConversionAuditSourceDto, string> = {
      external_integration: "Integração externa",
      whatsapp_automation: "Automação do WhatsApp",
      system: "Regra automática",
      manual_test: "Teste manual",
      manual: "Manual",
      other: "Outra origem",
    };

    return labels[source];
  }

  /**
   * errorCode stays MetaCapiRejected (filters and reports rely on it); only
   * the text tells a Meta login failure (code 190/102) apart and, for other
   * refusals, explains the stored Graph code/subcode (never Meta's free text).
   * MissingMetaDestination shows the resolver reason when it is a known one.
   */
  private conversionAuditEventError(
    event: {
      status: string;
      errorCode: string | null;
      errorMessage?: string | null;
      sourceTrigger?: string | null;
      providerResponseSummary?: unknown;
    },
    errorCode: string,
  ): string {
    const label = this.conversionAuditSafeError(errorCode);
    if (event.errorCode !== errorCode) return label;
    if (errorCode === "MetaCapiRejected")
      return conversionEventRejectionText(event) ?? label;
    if (errorCode === "MissingMetaDestination") {
      const reason = safeMetaDestinationReason(event.errorMessage);
      return reason ? `${label}: ${reason}` : label;
    }
    return label;
  }

  private conversionAuditSafeError(errorCode: string): string {
    const errors: Record<string, string> = {
      MissingMetaDestination: "Destino Meta não configurado",
      MissingAccessToken: "A conexão Meta precisa ser refeita",
      MissingPhoneHash: "Telefone do lead indisponível",
      MissingCtwaClid: "Identificador da conversa de anúncio ausente",
      MissingAdId: "Anúncio de origem não identificado",
      EventValueMissing: "Valor do evento não configurado",
      MetaCapiRejected: "A Meta recusou o evento",
      MetaCapiNetworkError: "Falha de comunicação com a Meta",
      ManualConversionDispatchInterrupted:
        "Envio da conversão manual interrompido: confira no Gerenciador de Eventos (não é reenviada sozinha)",
      // Porte do SaaS #155: entry receipt whose LeadSubmitted the rule sends.
      lead_submitted_deferred_to_rule:
        "Lead recebido adiado: será enviado pela regra",
      // Porte do SaaS #158: manual lead conversion.
      ManualConversionCanceled: "Conversão manual cancelada antes do envio",
      ManualConversionLocalOnly:
        "Conversão manual registrada só no painel (não enviada à Meta)",
      ManualConversionOutsideMetaWindow:
        "Conversão manual com mais de 7 dias: registrada só no painel",
      ManualConversionNoDestination:
        "Conversão manual sem pixel resolvido: registrada só no painel",
      ManualConversionConnectionInactive:
        "Conversão manual de número com a conexão WhatsApp desativada: registrada só no painel",
    };

    return errors[errorCode] ?? "Falha no processamento do evento";
  }

  private conversionEventLabel(eventName: string): string {
    if (eventName === "LeadSubmitted") {
      return "Conversas reais iniciadas";
    }

    if (eventName === "QualifiedLead") {
      return "Lead qualificado";
    }

    if (eventName === "Purchase") {
      return "Compras";
    }

    return eventName;
  }

  private metaSnapshotWhereFromHierarchy(
    hierarchyWhere: Omit<MetaSnapshotWhere, "whatsappClassification">,
    input: ReportFilterInput,
  ): MetaSnapshotWhere {
    const where: MetaSnapshotWhere = { ...hierarchyWhere };

    const classification = input.whatsappClassification ?? "whatsapp";

    if (classification === "whatsapp") {
      where.whatsappClassification = {
        in: [
          "auto_whatsapp",
          "creative_whatsapp",
          "detected_by_leads",
          "manual_include",
        ],
      };
    } else if (classification === "needs_review") {
      where.whatsappClassification = "needs_review";
    } else if (classification === "excluded") {
      where.whatsappClassification = "manual_exclude";
    }

    return where;
  }

  private async metaHierarchyWhere(
    input: {
      workspaceId: string;
    } & ReportFilterInput,
  ): Promise<Omit<MetaSnapshotWhere, "whatsappClassification">> {
    return (await this.metaHierarchyScope(input)).where;
  }

  /**
   * Hierarchy filter of the active reporting accounts (business / one ad
   * account / several ad accounts / campaign) plus the effective spend
   * currency of each of those accounts, read by the same query.
   */
  private async metaHierarchyScope(
    input: {
      workspaceId: string;
    } & ReportFilterInput,
  ): Promise<MetaHierarchyScope> {
    const where: Omit<MetaSnapshotWhere, "whatsappClassification"> = {
      workspaceId: input.workspaceId,
    };
    const requestedAccountIds = [
      ...new Set(
        [input.adAccountId, ...(input.adAccountIds ?? [])].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ];
    const singleAccount =
      input.adAccountId && !input.adAccountIds?.length
        ? input.adAccountId
        : null;
    const allActiveAccounts = (await this.prisma.metaReportingAccount.findMany(
      {
        where: {
          workspaceId: input.workspaceId,
          active: true,
          ...(input.businessId ? { businessId: input.businessId } : {}),
          ...(singleAccount ? { adAccountId: singleAccount } : {}),
        },
        select: {
          businessId: true,
          adAccountId: true,
          currency: true,
          currencyOverride: true,
        },
      },
    )) as Array<{
      businessId: string;
      adAccountId: string;
      currency?: string | null;
      currencyOverride?: string | null;
    }>;
    const activeAccounts = requestedAccountIds.length
      ? allActiveAccounts.filter((account) =>
          requestedAccountIds.includes(account.adAccountId),
        )
      : allActiveAccounts;
    const accountCurrencies = new Map(
      activeAccounts.map((account) => [
        account.adAccountId,
        effectiveAccountCurrency(account),
      ]),
    );
    const scope = (): MetaHierarchyScope => ({ where, accountCurrencies });

    if (input.businessId) {
      where.businessId = input.businessId;
    }

    const campaignIds = this.requestedCampaignIds(input);

    if (campaignIds.length > 0) {
      where.campaignId = { in: campaignIds };
    }

    if (singleAccount) {
      where.adAccountId = activeAccounts.some(
        (account) => account.adAccountId === singleAccount,
      )
        ? singleAccount
        : { in: [] };
      return scope();
    }

    where.adAccountId = {
      in: [...new Set(activeAccounts.map((account) => account.adAccountId))],
    };

    if (!input.businessId && activeAccounts.length > 0) {
      where.businessId = {
        in: [...new Set(activeAccounts.map((account) => account.businessId))],
      };
    }

    return scope();
  }

  /**
   * Currency of every campaign / ad set / ad of the report: the effective
   * currency of its ad account. Revenue attributed to them is converted to it.
   */
  private reportCurrencyContext(input: {
    accountCurrencies: Map<string, CurrencyCode>;
    campaigns: Array<{ campaignId: string; adAccountId?: string | null }>;
    adSets?: Array<{
      adSetId: string;
      campaignId: string;
      adAccountId?: string | null;
    }>;
    ads?: Array<{
      adId: string;
      adSetId: string;
      campaignId: string;
      adAccountId?: string | null;
    }>;
  }): ReportCurrencyContext {
    const accountCurrency = (adAccountId: string | null | undefined) =>
      (adAccountId ? input.accountCurrencies.get(adAccountId) : undefined) ??
      DEFAULT_CURRENCY_CODE;
    const campaignCurrency = new Map(
      input.campaigns.map((campaign) => [
        campaign.campaignId,
        accountCurrency(campaign.adAccountId),
      ]),
    );
    const adSetCurrency = new Map(
      (input.adSets ?? []).map((adSet) => [
        adSet.adSetId,
        adSet.adAccountId
          ? accountCurrency(adSet.adAccountId)
          : (campaignCurrency.get(adSet.campaignId) ?? DEFAULT_CURRENCY_CODE),
      ]),
    );
    const adCurrency = new Map(
      (input.ads ?? []).map((ad) => [
        ad.adId,
        ad.adAccountId
          ? accountCurrency(ad.adAccountId)
          : (campaignCurrency.get(ad.campaignId) ??
            adSetCurrency.get(ad.adSetId) ??
            DEFAULT_CURRENCY_CODE),
      ]),
    );

    return {
      accountCurrency,
      attributionCurrency: (item) =>
        (item.adId ? adCurrency.get(item.adId) : undefined) ??
        (item.adSetId ? adSetCurrency.get(item.adSetId) : undefined) ??
        (item.campaignId ? campaignCurrency.get(item.campaignId) : undefined) ??
        null,
      scopeCurrencies: [...new Set(input.accountCurrencies.values())],
    };
  }

  /** Revenue of each event in the currency of the account of its ad (PTAX). */
  private async convertReportEvents<E extends ReportingMetricEvent>(
    context: ReportCurrencyContext,
    eventLists: E[][],
  ): Promise<Array<Array<E & CurrencyConvertedEvent>>> {
    const requests = exchangeRateRequests(
      eventLists.flat(),
      context.attributionCurrency,
    );
    // BRL-only workspaces never get here with requests: no lookup at all.
    const table = requests.length
      ? await this.loadExchangeRates(requests)
      : null;

    return eventLists.map((events) =>
      convertEventValues(events, context.attributionCurrency, table),
    );
  }

  private async loadExchangeRates(
    requests: ExchangeRateRequest[],
  ): Promise<ExchangeRateTable> {
    if (!this.exchangeRates) return new ExchangeRateTable();

    try {
      return await this.exchangeRates.loadRateTable(requests);
    } catch {
      return new ExchangeRateTable();
    }
  }

  /**
   * `currency` (single) or `byCurrency` (mixed) for a report scope. Only
   * currencies with spend or revenue in the period count: one -> single
   * report in it; none -> the currency of the filtered accounts (when they
   * agree) or the workspace conversion currency.
   */
  private async currencyBreakdown<
    E extends CurrencyConvertedEvent,
    L extends LeadRecord,
  >(input: {
    workspaceId: string;
    context: ReportCurrencyContext;
    funnelStages: FunnelStageConfigurationDto[];
    entities: CurrencyEntity[];
    events: E[];
    leads: L[];
    returningEvents: E[];
    leadIdsByPhoneHash?: ReadonlyMap<string, readonly string[]>;
  }): Promise<CurrencyBreakdown> {
    const currencies = reportCurrencies(input);
    const fallbackCurrency =
      currencies.length === 1
        ? currencies[0]!
        : currencies.length === 0 && input.context.scopeCurrencies.length === 1
          ? input.context.scopeCurrencies[0]!
          : await loadWorkspaceConversionCurrency(
              this.prisma,
              input.workspaceId,
            );

    return buildCurrencyBreakdown({
      entities: input.entities,
      events: input.events,
      leads: input.leads,
      returningEvents: input.returningEvents,
      attributionCurrency: input.context.attributionCurrency,
      fallbackCurrency,
      calculate: (group) =>
        this.calculateMetrics({
          funnelStages: input.funnelStages,
          spendCents: group.spendCents,
          metaConversationsStarted: group.metaConversationsStarted,
          events: group.events,
          leads: group.leads,
          returningEvents: group.returningEvents,
          ...(input.leadIdsByPhoneHash
            ? { leadIdsByPhoneHash: input.leadIdsByPhoneHash }
            : {}),
          scope: {},
        }) as ReportTotalsDto,
    });
  }

  private currencyFields(breakdown: CurrencyBreakdown): {
    currency: CurrencyCode | null;
    byCurrency?: ReportCurrencyGroupDto[];
    exchangeRateMissing?: boolean;
    unconvertedRevenue?: UnconvertedRevenueDto[];
  } {
    return {
      currency: breakdown.currency,
      ...(breakdown.byCurrency ? { byCurrency: breakdown.byCurrency } : {}),
      ...(breakdown.exchangeRateMissing
        ? {
            exchangeRateMissing: true,
            unconvertedRevenue: breakdown.unconvertedRevenue,
          }
        : {}),
    };
  }

  private centsToDecimal(cents: number): string {
    return (cents / 100).toFixed(2);
  }

  private csvCell(value: string): string {
    return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  }

  private csvFilename(input: { since?: string; until?: string }): string {
    return input.since && input.until
      ? `wpptrack-campanhas-${input.since}-${input.until}.csv`
      : "wpptrack-campanhas.csv";
  }

  private toReportStatus(
    status: string | null,
  ): CampaignReportRowDto["status"] {
    if (status === "ACTIVE") {
      return "active";
    }

    if (status === "PAUSED") {
      return "paused";
    }

    if (status === "DELETED" || status === "ARCHIVED") {
      return "deleted";
    }

    return "unknown";
  }
}
