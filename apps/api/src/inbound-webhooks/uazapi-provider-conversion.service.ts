import { inboundParserProductionEligible } from "./inbound-webhook-parser-eligibility";
import { createHash } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type {
  ProviderConversionDecisionDto,
  ProviderConversionCatalogDto,
  ProviderConversionDecisionCatalogSnapshotDto,
  ProviderConversionDecisionRuleSnapshotDto,
  ProviderConversionPaidLeadResolutionDto,
} from "@wpptrack/shared";
import {
  conversionEventNameSchema,
  readMessagePhraseConfig,
  type ConversionEventNameDto,
} from "@wpptrack/shared";
import { hashPhoneIdentity } from "../common/phone/phone-identity";
import { PrismaService } from "../common/prisma/prisma.service";
import { RUNTIME_ENV, type RuntimeEnv } from "../common/runtime/runtime.module";
import {
  INBOUND_WEBHOOK_RAW_RETENTION_DAYS,
  parseInboundWebhooksConfig,
} from "../config/deployment-config";
import { ProviderConversionDecisionEngine } from "../conversion-rules/provider-conversion-decision.engine";
import type { ProviderConversionDecisionInput } from "../conversion-rules/provider-conversion-decision.types";
import {
  ProviderConversionDecisionPersistenceError,
  ProviderConversionDecisionRepository,
  type PersistedProviderConversionDecision,
} from "../conversion-rules/provider-conversion-decision.repository";
import {
  ProviderConversionOrchestrator,
  type ProviderConversionOrchestrationResult,
  type ProviderConversionTechnicalDisposition,
} from "../conversion-rules/provider-conversion-orchestrator.service";
import { ProviderConversionPaidLeadResolver } from "../conversion-rules/provider-conversion-paid-lead-resolver.service";
import {
  providerRuleCandidateWhere,
  providerRuleScope,
  resolveApplicableProviderRules,
  type ProviderRuleApplicability,
} from "../conversion-rules/provider-rule-scope";
import { resolveObservationLead } from "./observation-entry-lead";
import { InboundWebhookProductionQueueService } from "./inbound-webhook-production-queue.service";
import {
  UazapiConversionBridgeService,
  type UazapiBridgeInstance,
} from "./uazapi-conversion-bridge.service";
import {
  BRIDGE_PARSER_VERSION,
  isBridgedWhatsappProvider,
  type BridgedWhatsappProvider,
} from "./bridged-whatsapp-providers";
import { WhatsappProviderRegistry } from "../integrations/whatsapp-providers/whatsapp-provider.registry";
import { MetaTokenEncryptionService } from "../integrations/meta/meta-token-encryption.service";

const PARSER_VERSION = "v1";

/** Provider of a channel whose occurrences run this evaluation pipeline. */
export type ChannelOccurrenceProvider = BridgedWhatsappProvider | "stevo";

const CHANNEL_PARSER_VERSION: Record<ChannelOccurrenceProvider, string> = {
  ...BRIDGE_PARSER_VERSION,
  stevo: "v1",
};

/** Ids that locate a label evaluation in the logs (never a phone). */
type LabelSkipBase =
  | { workspaceId: string; whatsappInstanceId: string }
  | { workspaceId: string; connectionId: string };

const ruleInclude = {
  conversionRule: true,
  connection: {
    include: {
      parserRelease: true,
    },
  },
  parserRelease: true,
  catalog: {
    include: {
      attributes: { orderBy: { position: "asc" } },
      variants: { orderBy: { createdAt: "asc" } },
    },
  },
} satisfies Prisma.ProviderConversionRuleConfigInclude;

type Rule = Prisma.ProviderConversionRuleConfigGetPayload<{
  include: typeof ruleInclude;
}>;

/** Connection whose live state gates production (the rule's, or the bridge's). */
type GateConnection = {
  status: string;
  removedAt: Date | null;
  parserReleaseId: string;
  parserRelease: { provider: string; version: string; status: string };
};

type GatedChannel = {
  status: string;
  productionActivatedAt: Date | null;
  /** Connection of the bridged channel: gates rules spanning connections. */
  connection?: GateConnection | null;
};

const gatedChannelSelect = {
  status: true,
  productionActivatedAt: true,
  connection: {
    select: {
      status: true,
      removedAt: true,
      parserReleaseId: true,
      parserRelease: {
        select: { provider: true, version: true, status: true },
      },
    },
  },
} satisfies Prisma.InboundWebhookChannelSelect;

export type UazapiTeamMessageInput = {
  workspaceId: string;
  /**
   * Provider of the WhatsApp connection that sent the team message: "uazapi"
   * (default, uazapi_byo) or "waha" (GoWS `message.any` with fromMe). Both
   * run the very same bridge, frozen decision, orchestration and send.
   */
  provider?: BridgedWhatsappProvider;
  instance: UazapiBridgeInstance;
  phone: string;
  messageText: string;
  externalMessageId?: string | null;
  occurredAt?: Date;
  /**
   * Who wrote the message. Default organization_member (fromMe=true, team/bot).
   * contact = the lead wrote it (fromMe=false); only message_phrase rules apply.
   */
  authorType?: "organization_member" | "contact";
};

export type UazapiTeamMessageResult = {
  /** True once at least one active message_phrase rule matched the event. */
  evaluated: boolean;
  eligibleExecutionId: string | null;
};

export type UazapiDecisionRecoveryResult = {
  mode: "dry-run" | "execute";
  decisionId: string;
  workspaceId: string;
  providerRuleId: string;
  occurrenceKey: string;
  decisionCode: string;
  reasonCode: string;
  ruleMode: string;
  eventName: string;
  valueCents: number | null;
  leadId: string | null;
  disposition: ProviderConversionTechnicalDisposition;
  executionId: string | null;
  eligibleExecutionId: string | null;
  reviewId: string | null;
  enqueued: boolean;
};

export type UazapiLabelInput = {
  workspaceId: string;
  instance: UazapiBridgeInstance;
  phone: string;
  labelIds: string[];
  waChatId?: string;
  externalEventId?: string | null;
  occurredAt?: Date;
};

/**
 * U2c: evaluates message_phrase conversion rules for `fromMe=true` (team)
 * messages on a UAZAPI/NOD WhatsApp instance, reusing the same decision
 * engine + orchestrator + production pipeline as the Umbler provider
 * conversion flow (see ProviderConversionObservationService). Paid-lead-only,
 * fail-closed: no resolved lead (adId + ctwaClid) means no CAPI, ever.
 */
@Injectable()
export class UazapiProviderConversionService {
  private readonly logger = new Logger(UazapiProviderConversionService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
    @Inject(UazapiConversionBridgeService)
    private readonly bridge: UazapiConversionBridgeService,
    @Inject(ProviderConversionDecisionEngine)
    private readonly decisionEngine: ProviderConversionDecisionEngine,
    @Inject(ProviderConversionDecisionRepository)
    private readonly decisions: ProviderConversionDecisionRepository,
    @Inject(ProviderConversionOrchestrator)
    private readonly orchestrator: ProviderConversionOrchestrator,
    @Inject(ProviderConversionPaidLeadResolver)
    private readonly paidLeads: ProviderConversionPaidLeadResolver,
    @Inject(InboundWebhookProductionQueueService)
    private readonly productionQueue: InboundWebhookProductionQueueService,
    @Inject(WhatsappProviderRegistry)
    private readonly whatsappProviders: WhatsappProviderRegistry,
    @Inject(MetaTokenEncryptionService)
    private readonly tokenEncryption: MetaTokenEncryptionService,
  ) {}

  async evaluateTeamMessage(
    input: UazapiTeamMessageInput,
  ): Promise<UazapiTeamMessageResult> {
    const config = parseInboundWebhooksConfig(this.env);
    if (!config.enabled || !config.conversionRulesEnabled) {
      return { evaluated: false, eligibleExecutionId: null };
    }

    const phone = input.phone.trim();
    const messageText = input.messageText.trim();
    if (!phone || !messageText) {
      return { evaluated: false, eligibleExecutionId: null };
    }

    const provider: BridgedWhatsappProvider = input.provider ?? "uazapi";

    // Organic lead messages: skip bridge and paid-lead lookups unless the
    // workspace has an enabled phrase rule that accepts contact authors.
    if (
      input.authorType === "contact" &&
      !(await this.hasContactPhraseRules(input.workspaceId))
    ) {
      return { evaluated: false, eligibleExecutionId: null };
    }

    const bridged = await this.bridge.ensureBridge(input.instance, provider);
    const occurredAt = input.occurredAt ?? new Date();
    return this.evaluateMessageRules({
      config,
      provider,
      workspaceId: input.workspaceId,
      bridged,
      phone,
      messageText,
      externalEventId: this.externalEventId(input, occurredAt),
      occurredAt,
      authorType: input.authorType ?? "organization_member",
    });
  }

  /**
   * Message rules (phrase/catalog) on a channel that already exists (Stevo):
   * same engine, orchestrator and paid-lead gate as the Uazapi/WAHA message,
   * without the WhatsApp-instance bridge.
   */
  async evaluateChannelMessage(input: {
    workspaceId: string;
    provider: "stevo";
    connectionId: string;
    channelId: string;
    phone: string;
    messageText: string;
    externalMessageId: string;
    occurredAt: Date;
    authorType: "organization_member" | "contact";
  }): Promise<UazapiTeamMessageResult> {
    const config = parseInboundWebhooksConfig(this.env);
    const phone = input.phone.trim();
    const messageText = input.messageText.trim();
    const externalEventId = input.externalMessageId.trim();
    if (
      !config.enabled ||
      !config.conversionRulesEnabled ||
      !phone ||
      !messageText ||
      !externalEventId ||
      (input.authorType === "contact" &&
        !(await this.hasContactPhraseRules(input.workspaceId)))
    ) {
      return { evaluated: false, eligibleExecutionId: null };
    }
    return this.evaluateMessageRules({
      config,
      provider: input.provider,
      workspaceId: input.workspaceId,
      bridged: {
        connectionId: input.connectionId,
        channelId: input.channelId,
      },
      phone,
      messageText,
      externalEventId,
      occurredAt: input.occurredAt,
      authorType: input.authorType,
    });
  }

  private async hasContactPhraseRules(workspaceId: string): Promise<boolean> {
    const contactRules = await this.prisma.providerConversionRuleConfig.count({
      where: {
        workspaceId,
        removedAt: null,
        messageAuthorScope: { in: ["contact", "both"] },
        conversionRule: { active: true, triggerType: "message_phrase" },
      },
    });
    return contactRules > 0;
  }

  /**
   * Paid lead of the phone. Stevo: the lead that entered in observation, or
   * before the Meta was connected, is flagged `observationOnly` and carries no
   * ad id (nothing may send for it), so its observed entry supplies the ad and
   * the rule shows on the card. `notSent` forces an `observed` execution.
   */
  private async resolveLead(input: {
    workspaceId: string;
    provider: ChannelOccurrenceProvider;
    connectionId: string;
    phone: string;
  }): Promise<{
    leadResolution: ProviderConversionPaidLeadResolutionDto;
    notSent: boolean;
  }> {
    const resolution = await this.paidLeads.resolve({
      workspaceId: input.workspaceId,
      phone: input.phone,
    });
    if (input.provider !== "stevo" || resolution.status !== "not_found")
      return { leadResolution: resolution, notSent: false };
    const observed = await resolveObservationLead(this.prisma, input);
    return observed
      ? { leadResolution: observed, notSent: true }
      : { leadResolution: resolution, notSent: false };
  }

  private async evaluateMessageRules(input: {
    config: ReturnType<typeof parseInboundWebhooksConfig>;
    provider: ChannelOccurrenceProvider;
    workspaceId: string;
    bridged: { connectionId: string; channelId: string };
    phone: string;
    messageText: string;
    externalEventId: string;
    occurredAt: Date;
    authorType: "organization_member" | "contact";
  }): Promise<UazapiTeamMessageResult> {
    const {
      config,
      provider,
      bridged,
      phone,
      messageText,
      externalEventId,
      occurredAt,
      authorType,
    } = input;
    const rules = await this.loadRules(
      input.workspaceId,
      bridged.connectionId,
      bridged.channelId,
      "team_message",
      provider,
    );
    if (rules.length === 0) {
      return { evaluated: false, eligibleExecutionId: null };
    }

    const channel = await this.prisma.inboundWebhookChannel.findFirst({
      where: { id: bridged.channelId, workspaceId: input.workspaceId },
      select: gatedChannelSelect,
    });
    if (!channel) {
      return { evaluated: false, eligibleExecutionId: null };
    }

    const { leadResolution, notSent } = await this.resolveLead({
      workspaceId: input.workspaceId,
      provider,
      connectionId: bridged.connectionId,
      phone,
    });
    // One occurrence per (channel, provider message id): a re-delivered
    // webhook, or the same message seen again, hits the frozen decision of
    // the first evaluation instead of creating a second execution.
    const occurrenceKey = `${provider}:${bridged.channelId}:${externalEventId}`;

    let evaluated = false;
    let eligibleExecutionId: string | null = null;

    for (const rule of rules) {
      // Lead (contact) messages only ever match phrase rules, never catalog.
      if (
        authorType === "contact" &&
        rule.conversionRule.triggerType !== "message_phrase"
      ) {
        continue;
      }
      const ruleSnapshot = this.ruleSnapshot(
        rule,
        this.teamMessageTriggerType(rule),
      );
      const decisionInput: ProviderConversionDecisionInput = {
        parserVersion: CHANNEL_PARSER_VERSION[provider],
        rule: ruleSnapshot,
        catalog: this.catalogSnapshot(rule),
        leadResolution,
        contactIdentityHash: hashPhoneIdentity(phone) ?? null,
        occurrence: {
          source: "message",
          provider,
          workspaceId: input.workspaceId,
          connectionId: bridged.connectionId,
          channelId: bridged.channelId,
          externalDeliveryId: null,
          externalEventId,
          externalMessageId: externalEventId,
          occurrenceKey,
          eventName: ruleSnapshot.eventName,
          occurredAt: occurredAt.toISOString(),
          // fromMe=true is the workspace's team/bot; fromMe=false is the lead.
          // The rule's authorScope (decision engine) decides who may fire it.
          authorType,
          messageText,
        },
      };

      const decision = this.decisionEngine.evaluate(decisionInput);
      if (!decision) continue;
      evaluated = true;

      const deliveryId = await this.ensureDelivery({
        workspaceId: input.workspaceId,
        connectionId: bridged.connectionId,
        ingressKey: occurrenceKey,
        provider,
      });
      const persistedDecision = await this.resolveDecision({
        decision,
        workspaceId: input.workspaceId,
        providerRuleId: rule.id,
        occurrenceKey,
        sourceDeliveryId: deliveryId,
      });
      const orchestration = await this.orchestrate({
        persistedDecision,
        config,
        rule,
        channel,
        occurredAt,
        notSent,
      });

      if (orchestration.eligibleExecutionId) {
        eligibleExecutionId = orchestration.eligibleExecutionId;
        await this.productionQueue.enqueueProviderConversion({
          providerConversionExecutionId: orchestration.eligibleExecutionId,
          workspaceId: input.workspaceId,
        });
      }
    }

    return { evaluated, eligibleExecutionId };
  }

  /**
   * Re-runs the orchestrator for an already frozen decision, without ever
   * evaluating the message again. This recovers occurrences that were audited
   * but left without a linked execution (the pre-fix observation path), and it
   * is the only safe way to do so: re-evaluating would try to freeze a second
   * `initial` decision and fail with `evaluation_key_conflict` as soon as the
   * rule snapshot or the lead resolution drifted. Nothing here talks to
   * WhatsApp; the contact is never messaged again.
   */
  async recoverDecision(input: {
    decisionId: string;
    workspaceId?: string;
    execute?: boolean;
  }): Promise<UazapiDecisionRecoveryResult> {
    const config = parseInboundWebhooksConfig(this.env);
    if (!config.enabled || !config.conversionRulesEnabled) {
      throw new Error(
        "Inbound webhooks / conversion rules are disabled: nothing to recover",
      );
    }

    const decisionId = input.decisionId.trim();
    const audit = await this.prisma.providerConversionDecisionAudit.findFirst({
      where: {
        id: decisionId,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      },
      select: { id: true, workspaceId: true, providerRuleId: true },
    });
    if (!audit) {
      throw new Error(`Provider conversion decision not found: ${decisionId}`);
    }

    const persistedDecision = await this.decisions.findById({
      workspaceId: audit.workspaceId,
      decisionId: audit.id,
    });
    if (!persistedDecision) {
      throw new Error(`Provider conversion decision not found: ${decisionId}`);
    }
    if (!isBridgedWhatsappProvider(persistedDecision.decision.occurrence.provider)) {
      throw new Error(
        `Decision ${decisionId} belongs to provider ${persistedDecision.decision.occurrence.provider}, not a bridged WhatsApp connection (uazapi/waha)`,
      );
    }

    const rule = await this.prisma.providerConversionRuleConfig.findFirst({
      where: {
        id: persistedDecision.providerRuleId,
        workspaceId: persistedDecision.workspaceId,
      },
      include: ruleInclude,
    });
    if (!rule) {
      throw new Error(
        `Provider conversion rule not found: ${persistedDecision.providerRuleId}`,
      );
    }

    const channel = persistedDecision.channelId
      ? await this.prisma.inboundWebhookChannel.findFirst({
          where: {
            id: persistedDecision.channelId,
            workspaceId: persistedDecision.workspaceId,
          },
          select: gatedChannelSelect,
        })
      : null;

    const decision = persistedDecision.decision;
    const plan = this.dispositionPlan({
      persistedDecision,
      config,
      rule,
      channel,
      occurredAt: persistedDecision.occurredAt,
      manualRecovery: true,
    });
    const summary = {
      decisionId: persistedDecision.id,
      workspaceId: persistedDecision.workspaceId,
      providerRuleId: persistedDecision.providerRuleId,
      occurrenceKey: persistedDecision.occurrenceKey,
      decisionCode: persistedDecision.decisionCode,
      reasonCode: persistedDecision.reasonCode,
      ruleMode: decision.rule.mode,
      eventName: persistedDecision.eventName,
      valueCents: decision.conversion.valueCents ?? null,
      leadId: persistedDecision.leadId,
      disposition: plan.disposition,
    };

    if (input.execute !== true) {
      return {
        ...summary,
        mode: "dry-run",
        executionId: null,
        eligibleExecutionId: null,
        reviewId: null,
        enqueued: false,
      };
    }

    const orchestration = await this.orchestrator.orchestrate({
      persistedDecision,
      disposition: plan.disposition,
      recordIgnoredObservation: plan.recordIgnoredObservation,
    });

    let enqueued = false;
    if (orchestration.eligibleExecutionId) {
      await this.productionQueue.enqueueProviderConversion({
        providerConversionExecutionId: orchestration.eligibleExecutionId,
        workspaceId: persistedDecision.workspaceId,
      });
      enqueued = true;
    }
    this.logger.log(
      JSON.stringify({
        event: "uazapi_provider_conversion_decision_recovered",
        ...summary,
        disposition: plan.disposition.state,
        executionId: orchestration.executionId,
        eligibleExecutionId: orchestration.eligibleExecutionId,
        enqueued,
      }),
    );

    return {
      ...summary,
      mode: "execute",
      executionId: orchestration.executionId,
      eligibleExecutionId: orchestration.eligibleExecutionId,
      reviewId: orchestration.reviewId,
      enqueued,
    };
  }

  /**
   * A webhook can arrive twice (provider retry, manual reprocess) for the same
   * occurrenceKey. The decision for an occurrence is frozen once and only an
   * explicit reevaluation may replace it, so a second `recordInitial` throws.
   * Reuse the frozen decision instead — same contract as the Umbler
   * observation path's `reuse` evaluation mode.
   */
  private async resolveDecision(input: {
    decision: ProviderConversionDecisionDto;
    workspaceId: string;
    providerRuleId: string;
    occurrenceKey: string;
    sourceDeliveryId: string;
  }): Promise<PersistedProviderConversionDecision> {
    const existing = await this.decisions.findLatestByOccurrence({
      workspaceId: input.workspaceId,
      providerRuleId: input.providerRuleId,
      occurrenceKey: input.occurrenceKey,
    });
    if (existing) return existing;

    try {
      return await this.decisions.recordInitial({
        decision: input.decision,
        sourceDeliveryId: input.sourceDeliveryId,
      });
    } catch (error) {
      // Concurrent delivery of the same occurrence won the advisory lock.
      if (!this.isFrozenDecisionConflict(error)) throw error;

      const raced = await this.decisions.findLatestByOccurrence({
        workspaceId: input.workspaceId,
        providerRuleId: input.providerRuleId,
        occurrenceKey: input.occurrenceKey,
      });
      if (raced) return raced;
      throw error;
    }
  }

  private isFrozenDecisionConflict(error: unknown): boolean {
    return (
      error instanceof ProviderConversionDecisionPersistenceError &&
      (error.code === "evaluation_key_conflict" ||
        error.code === "implicit_reevaluation_not_allowed")
    );
  }

  /**
   * Evaluates only newly-added UAZAPI chat labels. Production remains
   * paid-lead-only; observation records a matched unpaid label as a blocked
   * execution so Settings can show the validation result.
   */
  async evaluateLabels(
    input: UazapiLabelInput,
  ): Promise<UazapiTeamMessageResult> {
    const config = parseInboundWebhooksConfig(this.env);
    const phone = input.phone.trim();
    const labelIds = [
      ...new Set(input.labelIds.map((label) => label.trim()).filter(Boolean)),
    ];
    if (!config.enabled || !config.conversionRulesEnabled || !phone) {
      return { evaluated: false, eligibleExecutionId: null };
    }
    const contactKey = input.waChatId?.trim() || hashPhoneIdentity(phone);
    if (!contactKey) return { evaluated: false, eligibleExecutionId: null };
    const previous = await this.prisma.uazapiChatLabelState.findUnique({
      where: {
        workspaceId_whatsappInstanceId_contactKey: {
          workspaceId: input.workspaceId,
          whatsappInstanceId: input.instance.id,
          contactKey,
        },
      },
      select: { labelIds: true },
    });
    const previousIds = new Set(previous?.labelIds ?? []);
    const newIds = labelIds.filter((id) => !previousIds.has(id));
    await this.prisma.uazapiChatLabelState.upsert({
      where: {
        workspaceId_whatsappInstanceId_contactKey: {
          workspaceId: input.workspaceId,
          whatsappInstanceId: input.instance.id,
          contactKey,
        },
      },
      create: {
        workspaceId: input.workspaceId,
        whatsappInstanceId: input.instance.id,
        contactKey,
        labelIds,
      },
      update: { labelIds },
    });
    const skipBase: LabelSkipBase = {
      workspaceId: input.workspaceId,
      whatsappInstanceId: input.instance.id,
    };
    if (newIds.length === 0) {
      // Every chat_labels webhook carries the whole label set; most of them
      // add nothing new, so this stays at debug level.
      this.logLabelSkip("debug", { ...skipBase, reason: "no_new_label" });
      return { evaluated: false, eligibleExecutionId: null };
    }

    const bridged = await this.bridge.ensureBridge(input.instance);
    const occurredAt = input.occurredAt ?? new Date();
    return this.evaluateLabelRules({
      config,
      provider: "uazapi",
      workspaceId: input.workspaceId,
      bridged,
      skipBase,
      phone,
      contactKey,
      newIds,
      occurredAt,
      externalEventId:
        input.externalEventId?.trim() ||
        this.labelEventId(phone, labelIds, occurredAt),
      loadCatalog: () => this.listLabelCatalog(input.instance),
    });
  }

  /**
   * Label rules for labels newly applied on a channel that already exists
   * (Stevo): the caller keeps the label state and passes only the new ids and
   * the instance catalog (id -> name). Same matching as the Uazapi labels.
   */
  async evaluateChannelLabels(input: {
    workspaceId: string;
    provider: "stevo";
    connectionId: string;
    channelId: string;
    phone: string;
    contactKey: string;
    newLabelIds: string[];
    externalEventId: string;
    occurredAt: Date;
    loadCatalog: () => Promise<Array<{ id: string; name: string }>>;
  }): Promise<UazapiTeamMessageResult> {
    const config = parseInboundWebhooksConfig(this.env);
    const phone = input.phone.trim();
    const newIds = [
      ...new Set(input.newLabelIds.map((id) => id.trim()).filter(Boolean)),
    ];
    if (
      !config.enabled ||
      !config.conversionRulesEnabled ||
      !phone ||
      newIds.length === 0
    ) {
      return { evaluated: false, eligibleExecutionId: null };
    }
    return this.evaluateLabelRules({
      config,
      provider: input.provider,
      workspaceId: input.workspaceId,
      bridged: {
        connectionId: input.connectionId,
        channelId: input.channelId,
      },
      skipBase: {
        workspaceId: input.workspaceId,
        connectionId: input.connectionId,
      },
      phone,
      contactKey: input.contactKey,
      newIds,
      occurredAt: input.occurredAt,
      externalEventId: input.externalEventId,
      loadCatalog: async () =>
        (await input.loadCatalog()).map((label) => ({
          name: label.name.trim(),
          keys: this.labelKeys(label.id),
        })),
    });
  }

  private async evaluateLabelRules(input: {
    config: ReturnType<typeof parseInboundWebhooksConfig>;
    provider: ChannelOccurrenceProvider;
    workspaceId: string;
    bridged: { connectionId: string; channelId: string };
    skipBase: LabelSkipBase;
    phone: string;
    contactKey: string;
    newIds: string[];
    occurredAt: Date;
    externalEventId: string;
    loadCatalog: () => Promise<Array<{ name: string; keys: string[] }>>;
  }): Promise<UazapiTeamMessageResult> {
    const {
      config,
      provider,
      bridged,
      skipBase,
      phone,
      contactKey,
      newIds,
      occurredAt,
      externalEventId,
    } = input;
    const scoped = await this.loadRuleApplicability(
      input.workspaceId,
      bridged.connectionId,
      bridged.channelId,
      "provider_automation",
      provider,
    );
    for (const { rule, bySpecificRuleIds } of scoped.overridden) {
      this.logLabelSkip("log", {
        ...skipBase,
        reason: "rule_overridden_by_specific",
        channelId: bridged.channelId,
        providerRuleId: rule.id,
        bySpecificRuleIds,
      });
    }
    for (const { rule, canonicalChannelId } of scoped.duplicatePhone) {
      this.logLabelSkip("log", {
        ...skipBase,
        reason: "rule_runs_on_other_channel",
        channelId: bridged.channelId,
        providerRuleId: rule.id,
        canonicalChannelId,
      });
    }
    const rules = scoped.applicable;
    if (rules.length === 0) {
      this.logLabelSkip("debug", {
        ...skipBase,
        reason: "no_rules",
        channelId: bridged.channelId,
        newLabelIds: newIds,
      });
      return { evaluated: false, eligibleExecutionId: null };
    }

    const channel = await this.prisma.inboundWebhookChannel.findFirst({
      where: { id: bridged.channelId, workspaceId: input.workspaceId },
      select: gatedChannelSelect,
    });
    if (!channel) {
      this.logLabelSkip("warn", {
        ...skipBase,
        reason: "no_channel",
        channelId: bridged.channelId,
      });
      return { evaluated: false, eligibleExecutionId: null };
    }

    const { leadResolution, notSent } = await this.resolveLead({
      workspaceId: input.workspaceId,
      provider,
      connectionId: bridged.connectionId,
      phone,
    });
    const catalog = await input.loadCatalog();
    let evaluated = false;
    let eligibleExecutionId: string | null = null;

    for (const rule of rules) {
      const ruleSnapshot = this.ruleSnapshot(rule, "provider_automation");
      const matched = this.matchLabels(rule, newIds, catalog);
      if (!matched) {
        this.logLabelSkip("log", {
          ...skipBase,
          reason: "label_not_matched",
          channelId: bridged.channelId,
          providerRuleId: rule.id,
          newLabelIds: newIds,
          // 0 configured labels on a bound rule means it was saved without
          // the label list (it only compares names): reload and save it.
          configuredLabelCount: this.storedLabels(
            rule.conversionRule.defaultItems,
          ).length,
          catalogSize: catalog.length,
        });
        continue;
      }

      const occurrenceKey = `${provider}:label:${bridged.channelId}:${rule.id}:${contactKey}:${matched.id}:${externalEventId}`;
      const decision = this.decisionEngine.evaluate({
        parserVersion: CHANNEL_PARSER_VERSION[provider],
        rule: ruleSnapshot,
        catalog: null,
        leadResolution,
        contactIdentityHash: hashPhoneIdentity(phone) ?? null,
        occurrence: {
          source: "automation",
          provider,
          workspaceId: input.workspaceId,
          connectionId: bridged.connectionId,
          channelId: bridged.channelId,
          externalDeliveryId: null,
          externalEventId,
          externalMessageId: null,
          occurrenceKey,
          eventName: ruleSnapshot.eventName,
          occurredAt: occurredAt.toISOString(),
          authorType: null,
          automation: "label",
          labels: matched.matchKeys,
          matchedLabel: matched.name,
        },
      });
      if (!decision) {
        this.logLabelSkip("log", {
          ...skipBase,
          reason: "engine_not_applicable",
          channelId: bridged.channelId,
          providerRuleId: rule.id,
          matchedLabelId: matched.id,
        });
        continue;
      }
      evaluated = true;
      const deliveryId = await this.ensureDelivery({
        workspaceId: input.workspaceId,
        connectionId: bridged.connectionId,
        ingressKey: occurrenceKey,
        provider,
      });
      const persistedDecision = await this.resolveDecision({
        decision,
        workspaceId: input.workspaceId,
        providerRuleId: rule.id,
        occurrenceKey,
        sourceDeliveryId: deliveryId,
      });
      const orchestration = await this.orchestrate({
        persistedDecision,
        config,
        rule,
        channel,
        occurredAt,
        notSent,
      });
      if (orchestration.eligibleExecutionId) {
        eligibleExecutionId = orchestration.eligibleExecutionId;
        await this.productionQueue.enqueueProviderConversion({
          providerConversionExecutionId: eligibleExecutionId,
          workspaceId: input.workspaceId,
        });
      }
    }
    return { evaluated, eligibleExecutionId };
  }

  private async orchestrate(input: {
    persistedDecision: PersistedProviderConversionDecision;
    config: ReturnType<typeof parseInboundWebhooksConfig>;
    rule: Rule;
    channel: GatedChannel | null;
    occurredAt: Date;
    notSent: boolean;
  }): Promise<ProviderConversionOrchestrationResult> {
    const plan = this.dispositionPlan(input);

    return this.orchestrator.orchestrate({
      persistedDecision: input.persistedDecision,
      disposition: plan.disposition,
      recordIgnoredObservation: plan.recordIgnoredObservation,
    });
  }

  /**
   * A match that only fails the paid-lead gate is the operator's proof that
   * the trigger works. In observation mode we keep it visible as a blocked
   * execution (Settings reads the rule's last execution) instead of dropping
   * it as audit-only; production stays fail-closed and never materializes it.
   */
  private dispositionPlan(input: {
    persistedDecision: PersistedProviderConversionDecision;
    config: ReturnType<typeof parseInboundWebhooksConfig>;
    rule: Rule;
    channel: GatedChannel | null;
    occurredAt: Date;
    manualRecovery?: boolean;
    notSent?: boolean;
  }): {
    disposition: ProviderConversionTechnicalDisposition;
    recordIgnoredObservation: boolean;
  } {
    const decision = input.persistedDecision.decision;
    const recordIgnoredObservation =
      decision.decisionCode === "ignored_untracked_lead" &&
      decision.rule.mode === "observation";

    return {
      recordIgnoredObservation,
      disposition: recordIgnoredObservation
        ? { state: "blocked", reasonCode: decision.reasonCode }
        : this.disposition({
            config: input.config,
            // A recovery reuses the frozen decision for its event payload and
            // paid-lead result, but its technical disposition must follow the
            // mode the operator has enabled now. Otherwise an observation
            // execution can never be promoted after Envio ativo is enabled.
            decisionMode: input.manualRecovery
              ? input.rule.mode
              : decision.rule.mode,
            reasonCode: decision.reasonCode,
            rule: input.rule,
            channel: input.channel,
            occurredAt: input.occurredAt,
            manualRecovery: input.manualRecovery === true,
            notSent: input.notSent === true,
          }),
    };
  }

  /**
   * Rules bound to the bridge connection (every rule created before the
   * workspace scope, loaded as before) or unbound; scoped to this channel or
   * "all numbers". Precedence: a specific rule of the same origin/event
   * replaces every global rule on this channel (and on every channel of the
   * same phone), and a global rule runs once per phone.
   */
  /**
   * Structured reason for every label evaluation that stops without a
   * decision. Ids and label codes only: never a phone, contact or token.
   */
  private logLabelSkip(
    level: "debug" | "log" | "warn",
    details: LabelSkipBase & {
      reason:
        | "no_new_label"
        | "no_rules"
        | "no_channel"
        | "label_not_matched"
        | "rule_overridden_by_specific"
        | "rule_runs_on_other_channel"
        | "engine_not_applicable";
      [key: string]: unknown;
    },
  ): void {
    this.logger[level](
      JSON.stringify({ event: "uazapi_label_evaluation_skipped", ...details }),
    );
  }

  private async loadRules(
    workspaceId: string,
    connectionId: string,
    channelId: string,
    triggerType: "team_message" | "provider_automation" = "team_message",
    provider: ChannelOccurrenceProvider = "uazapi",
  ): Promise<Rule[]> {
    return (
      await this.loadRuleApplicability(
        workspaceId,
        connectionId,
        channelId,
        triggerType,
        provider,
      )
    ).applicable;
  }

  private async loadRuleApplicability(
    workspaceId: string,
    connectionId: string,
    channelId: string,
    triggerType: "team_message" | "provider_automation" = "team_message",
    provider: ChannelOccurrenceProvider = "uazapi",
  ): Promise<ProviderRuleApplicability<Rule>> {
    const candidates = (await this.prisma.providerConversionRuleConfig.findMany(
      {
        where: {
          workspaceId,
          removedAt: null,
          conversionRule: {
            active: true,
            // Team messages run phrase AND structured catalog rules (same as
            // the Umbler observation and the SaaS).
            triggerType:
              triggerType === "team_message"
                ? { in: ["structured_catalog", "message_phrase"] }
                : { equals: triggerType },
          },
          ...providerRuleCandidateWhere({
            connectionId,
            channelIds: [channelId],
          }),
        },
        include: ruleInclude,
        orderBy: { createdAt: "asc" },
      },
    )) as Rule[];
    // The query already proved that every specific candidate is scoped to
    // this channel (`channels: { some: { channelId } }`).
    return (
      await resolveApplicableProviderRules(this.prisma, {
        workspaceId,
        rules: candidates.map((rule) => ({
          ...rule,
          channels:
            providerRuleScope(rule) === "specific_numbers"
              ? [{ channelId }]
              : [],
        })),
        channel: { id: channelId, connectionId, provider },
      })
    );
  }

  private async ensureDelivery(input: {
    workspaceId: string;
    connectionId: string;
    ingressKey: string;
    provider?: ChannelOccurrenceProvider;
  }): Promise<string> {
    const existing = await this.prisma.inboundWebhookDelivery.findUnique({
      where: {
        connectionId_ingressKey: {
          connectionId: input.connectionId,
          ingressKey: input.ingressKey,
        },
      },
      select: { id: true },
    });
    if (existing) return existing.id;

    const receivedAt = new Date();
    try {
      const created = await this.prisma.inboundWebhookDelivery.create({
        data: {
          workspaceId: input.workspaceId,
          connectionId: input.connectionId,
          provider: input.provider ?? "uazapi",
          ingressKey: input.ingressKey,
          parserVersion: CHANNEL_PARSER_VERSION[input.provider ?? "uazapi"],
          status: "processed",
          firstReceivedAt: receivedAt,
          lastReceivedAt: receivedAt,
          processedAt: receivedAt,
          payloadExpiresAt: new Date(
            receivedAt.getTime() +
              INBOUND_WEBHOOK_RAW_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
          ),
        },
        select: { id: true },
      });
      return created.id;
    } catch (error) {
      if (this.isUniqueConstraintError(error)) {
        const raced = await this.prisma.inboundWebhookDelivery.findUnique({
          where: {
            connectionId_ingressKey: {
              connectionId: input.connectionId,
              ingressKey: input.ingressKey,
            },
          },
          select: { id: true },
        });
        if (raced) return raced.id;
      }
      throw error;
    }
  }

  /**
   * Mirrors ProviderConversionObservationService's disposition() for the
   * message-source case: observation config off / rule in observation mode
   * -> observed; parser/connection/channel not production-ready -> blocked;
   * production not yet activated for the rule or channel at occurredAt ->
   * observed; otherwise eligible (CAPI queued by the caller).
   *
   * `observed` is not a no-op: the orchestrator persists it as an `observed`
   * execution, which the audit UI lists and the production pipeline ignores.
   *
   * Every blocking branch reports which live gate failed. Activating a rule
   * ("Envio ativo") only sets the rule's own mode/productionActivatedAt — it
   * never promotes the connection or the channel — so the single opaque
   * `production_context_invalid` left the operator guessing what to fix.
   */
  private disposition(input: {
    config: ReturnType<typeof parseInboundWebhooksConfig>;
    decisionMode: "observation" | "production";
    reasonCode: string;
    rule: Rule;
    channel: GatedChannel | null;
    occurredAt: Date;
    manualRecovery: boolean;
    notSent: boolean;
  }): ProviderConversionTechnicalDisposition {
    if (
      !input.config.conversionProductionEnabled ||
      input.decisionMode !== "production"
    ) {
      return {
        state: "observed",
        reasonCode: `${input.reasonCode}_observation`,
      };
    }
    // Stevo still in observation: a normal state (the owner has not turned the
    // sending on yet), shown as "Em observação", not as a blocked conversion.
    const gate = input.channel?.connection;
    if (
      gate?.parserRelease.provider === "stevo" &&
      gate.status === "observation" &&
      gate.removedAt === null
    ) {
      return { state: "observed", reasonCode: "connection_in_observation" };
    }
    // The lead itself was never sent (no Meta when it arrived): its rules are
    // shown, never dispatched.
    if (input.notSent) {
      return { state: "observed", reasonCode: "lead_not_sent_to_meta" };
    }
    const blockedReason = this.productionContextBlock(input);
    if (blockedReason) {
      return { state: "blocked", reasonCode: blockedReason };
    }
    // Manual recovery replays an occurrence the operator picked by id after
    // enabling production, so the "don't backfill pre-activation traffic"
    // guard does not apply to it — same carve-out as the Umbler observation
    // service. The live path keeps the full date comparison.
    if (!input.rule.productionActivatedAt) {
      return {
        state: "observed",
        reasonCode: "rule_production_not_activated",
      };
    }
    if (
      !input.manualRecovery &&
      (!input.channel?.productionActivatedAt ||
        input.occurredAt < input.rule.productionActivatedAt ||
        input.occurredAt < input.channel.productionActivatedAt)
    ) {
      return { state: "observed", reasonCode: "before_production_activation" };
    }

    return { state: "eligible", reasonCode: input.reasonCode };
  }

  /**
   * Returns the specific live gate that blocks production for this rule, or
   * null when the production context is complete. Fail-closed: any unknown
   * state falls through to a blocking reason, never to eligibility.
   */
  private productionContextBlock(input: {
    rule: Rule;
    channel: GatedChannel | null;
  }): string | null {
    const { rule, channel } = input;
    // A rule spanning connections has no connection/parser of its own: the
    // bridged channel's connection is the one that produced the event.
    const connection = rule.connection ?? channel?.connection ?? null;
    if (!connection) {
      return "channel_unresolved";
    }
    const ruleParserRelease = rule.parserRelease ?? connection.parserRelease;
    if (!inboundParserProductionEligible(ruleParserRelease)) {
      return "rule_parser_not_certified";
    }
    if (!inboundParserProductionEligible(connection.parserRelease)) {
      return "connection_parser_not_certified";
    }
    if (
      rule.parserReleaseId !== null &&
      rule.parserReleaseId !== connection.parserReleaseId
    ) {
      return "parser_release_mismatch";
    }
    if (connection.removedAt !== null) {
      return "connection_removed";
    }
    if (connection.status !== "production") {
      return "connection_not_production";
    }
    if (!channel) {
      return "channel_unresolved";
    }
    if (channel.status !== "active") {
      return "channel_not_active";
    }
    return null;
  }

  private teamMessageTriggerType(
    rule: Rule,
  ): "message_phrase" | "structured_catalog" {
    return rule.conversionRule.triggerType === "structured_catalog"
      ? "structured_catalog"
      : "message_phrase";
  }

  private catalogSnapshot(
    rule: Rule,
  ): ProviderConversionDecisionCatalogSnapshotDto | null {
    if (
      rule.conversionRule.triggerType !== "structured_catalog" ||
      !rule.catalog
    ) {
      return null;
    }
    const catalog = this.catalogDto(rule);
    const version = createHash("sha256")
      .update(JSON.stringify(catalog), "utf8")
      .digest("hex");
    return { version: `catalog-v1:${version}`, catalog };
  }

  private catalogDto(rule: Rule): ProviderConversionCatalogDto {
    const catalog = rule.catalog;
    if (!catalog) {
      throw new Error("Structured catalog rule is missing its catalog");
    }
    const strings = (value: Prisma.JsonValue): string[] =>
      Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string")
        : [];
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
        attributeValues: strings(variant.attributeValues),
        aliases: Array.isArray(variant.aliases)
          ? variant.aliases.map((item) => strings(item))
          : [],
        valueCents: variant.valueCents,
        contentName: variant.contentName,
        active: variant.active,
      })),
    };
  }

  private ruleSnapshot(
    rule: Rule,
    triggerType:
      | "message_phrase"
      | "structured_catalog"
      | "provider_automation" = "message_phrase",
  ): ProviderConversionDecisionRuleSnapshotDto {
    const eventName = this.eventName(rule);
    const messagePhrase = readMessagePhraseConfig(
      rule.conversionRule.defaultItems,
    );

    return {
      providerRuleId: rule.id,
      conversionRuleId: rule.conversionRuleId,
      triggerType,
      eventName,
      mode: rule.mode,
      active: rule.conversionRule.active && rule.removedAt === null,
      authorScope: rule.messageAuthorScope,
      triggerPhrases: [
        ...rule.messageTriggerPhrases,
        // Label ids are local to one WhatsApp instance: a rule spanning
        // instances (no connection binding) matches labels by name only.
        ...(triggerType === "provider_automation" && rule.connectionId !== null
          ? this.storedLabels(rule.conversionRule.defaultItems).flatMap(
              (label) => label.matchKeys,
            )
          : []),
      ],
      defaultValueCents: rule.conversionRule.defaultValueCents,
      defaultCurrency: rule.conversionRule.defaultCurrency,
      defaultContentName: rule.conversionRule.defaultContentName,
      valueMode:
        triggerType === "message_phrase" ? messagePhrase.valueMode : "fixed",
      exampleMessage:
        triggerType === "message_phrase" ? messagePhrase.exampleMessage : null,
      version: `rule-v1:${rule.updatedAt.getTime()}:${rule.conversionRule.updatedAt.getTime()}`,
    };
  }

  private eventName(rule: Rule): ConversionEventNameDto {
    const eventName = conversionEventNameSchema.safeParse(
      rule.conversionRule.eventName,
    );
    // Fail closed on junk in the database, but accept every catalog event.
    if (!eventName.success) {
      throw new Error(
        `Unsupported uazapi conversion event: ${rule.conversionRule.eventName}`,
      );
    }
    return eventName.data;
  }

  private externalEventId(
    input: UazapiTeamMessageInput,
    occurredAt: Date,
  ): string {
    const trimmed = input.externalMessageId?.trim();
    if (trimmed) return trimmed;

    // No stable provider message id: fall back to a coarse (minute-bucket)
    // fingerprint so identical retried webhooks still dedupe.
    const fingerprint = createHash("sha256")
      .update(
        `${input.phone}\u0000${input.messageText}\u0000${occurredAt
          .toISOString()
          .slice(0, 16)}`,
        "utf8",
      )
      .digest("hex");
    // Team key stays byte-identical; a lead message gets its own key.
    return input.authorType === "contact"
      ? `${fingerprint}:contact`
      : fingerprint;
  }

  private labelEventId(
    phone: string,
    labels: string[],
    occurredAt: Date,
  ): string {
    return createHash("sha256")
      .update(
        `${phone}\u0000${labels.join("\u0000")}\u0000${occurredAt.toISOString().slice(0, 16)}`,
        "utf8",
      )
      .digest("hex");
  }

  private async listLabelCatalog(
    instance: UazapiBridgeInstance,
  ): Promise<Array<{ name: string; keys: string[] }>> {
    const uazapiByo = this.whatsappProviders.require("uazapi_byo");
    if (!uazapiByo.listLabels) {
      throw new Error(
        'WhatsApp provider "uazapi_byo" does not implement listLabels',
      );
    }

    // Same source as the saved-connection status check: the student's own
    // Uazapi URL + token saved with the connection; env only as fallback.
    const saved = this.savedUazapiConfig(instance);
    const result = await uazapiByo.listLabels(
      instance.providerInstanceId ?? instance.id,
      saved?.token || this.instanceToken(instance),
      { baseUrl: saved?.baseUrl ?? null },
    );
    return result.labels.map((label) => ({
      name: label.name.trim(),
      keys: this.labelKeys(label.id),
    }));
  }

  private savedUazapiConfig(
    instance: UazapiBridgeInstance,
  ): { baseUrl: string | null; token: string | null } | null {
    if (
      !instance.configEncrypted ||
      !instance.configIv ||
      !instance.configTag
    )
      return null;
    try {
      const parsed = JSON.parse(
        this.tokenEncryption.decrypt({
          encryptedAccessToken: instance.configEncrypted,
          tokenIv: instance.configIv,
          tokenTag: instance.configTag,
        }),
      ) as { provider?: unknown; config?: Record<string, unknown> };
      if (parsed.provider !== "uazapi_byo" || !parsed.config) return null;
      const read = (value: unknown) =>
        typeof value === "string" && value.trim() ? value.trim() : null;
      return {
        baseUrl: read(parsed.config.baseUrl),
        token: read(parsed.config.token),
      };
    } catch (error) {
      this.logger.warn(
        JSON.stringify({
          event: "uazapi_label_config_unreadable",
          workspaceId: instance.workspaceId,
          whatsappInstanceId: instance.id,
          errorName: error instanceof Error ? error.name : "unknown",
        }),
      );
      return null;
    }
  }

  private instanceToken(instance: UazapiBridgeInstance): string | undefined {
    if (
      !instance.providerTokenEncrypted ||
      !instance.providerTokenIv ||
      !instance.providerTokenTag
    )
      return undefined;
    return this.tokenEncryption.decrypt({
      encryptedAccessToken: instance.providerTokenEncrypted,
      tokenIv: instance.providerTokenIv,
      tokenTag: instance.providerTokenTag,
    });
  }

  private matchLabels(
    rule: Rule,
    newIds: string[],
    catalog: Array<{ name: string; keys: string[] }>,
  ): { id: string; name: string; matchKeys: string[] } | null {
    const stored = this.storedLabels(rule.conversionRule.defaultItems);
    // Label ids are local to one WhatsApp instance ("3" can be another label
    // on another number), so a rule spanning instances matches by name only.
    const idMatching = rule.connectionId !== null;
    for (const id of newIds) {
      const keys = this.labelKeys(id);
      const catalogName = catalog.find((label) =>
        label.keys.some((key) => keys.includes(key)),
      )?.name;
      const configured =
        (idMatching
          ? stored.find((label) =>
              label.matchKeys.some((key) => keys.includes(key)),
            )
          : undefined) ??
        (catalogName
          ? stored.find((label) => this.sameName(label.name, catalogName))
          : undefined);
      const phrase = catalogName
        ? rule.messageTriggerPhrases.find((candidate) =>
            this.sameName(candidate, catalogName),
          )
        : undefined;
      if (configured || phrase) {
        return {
          id,
          name: configured?.name ?? catalogName ?? id,
          // The engine intersects these with the rule trigger phrases: ids
          // for a bound rule (unchanged), the configured name otherwise.
          matchKeys: idMatching ? keys : [phrase ?? configured!.name],
        };
      }
    }
    return null;
  }

  private storedLabels(
    value: Prisma.JsonValue | null,
  ): Array<{ name: string; matchKeys: string[] }> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const raw = (value as Record<string, unknown>).uazapiLabels;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const value = item as Record<string, unknown>;
      const name = typeof value.name === "string" ? value.name.trim() : "";
      const matchKeys = Array.isArray(value.matchKeys)
        ? value.matchKeys
            .filter((key): key is string => typeof key === "string")
            .flatMap((key) => this.labelKeys(key))
        : [];
      return name ? [{ name, matchKeys }] : [];
    });
  }

  private labelKeys(id: string): string[] {
    const normalized = id.trim();
    const localId = normalized.includes(":")
      ? normalized.split(":").pop()!
      : normalized;
    return [...new Set([normalized, localId])];
  }

  private sameName(left: string, right: string): boolean {
    return (
      left
        .replace(/\u200e/g, "")
        .trim()
        .toLocaleLowerCase("pt-BR") ===
      right
        .replace(/\u200e/g, "")
        .trim()
        .toLocaleLowerCase("pt-BR")
    );
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    );
  }
}
