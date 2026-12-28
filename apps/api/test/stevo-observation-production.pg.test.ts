import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ConversionEventsService } from "../src/conversion-events/conversion-events.service";
import { FunnelConfigurationService } from "../src/conversion-rules/funnel-configuration.service";
import { ProviderConversionDecisionEngine } from "../src/conversion-rules/provider-conversion-decision.engine";
import { ProviderConversionDecisionRepository } from "../src/conversion-rules/provider-conversion-decision.repository";
import { ProviderConversionOrchestrator } from "../src/conversion-rules/provider-conversion-orchestrator.service";
import { ProviderConversionPaidLeadResolver } from "../src/conversion-rules/provider-conversion-paid-lead-resolver.service";
import { ProviderConversionRulesService } from "../src/conversion-rules/provider-conversion-rules.service";
import { CrmBoardService } from "../src/crm/crm-board.service";
import { InboundWebhookProductionService } from "../src/inbound-webhook-production/inbound-webhook-production.service";
import { InboundWebhookChannelRoutesService } from "../src/inbound-webhooks/inbound-webhook-channel-routes.service";
import { InboundWebhookConnectionsService } from "../src/inbound-webhooks/inbound-webhook-connections.service";
import { InboundWebhookDiagnosticsService } from "../src/inbound-webhooks/inbound-webhook-diagnostics.service";
import { InboundWebhookIngestionService } from "../src/inbound-webhooks/inbound-webhook-ingestion.service";
import { InboundWebhookMetaRouteReaderService } from "../src/inbound-webhooks/inbound-webhook-meta-route-reader.service";
import { InboundWebhookObservationService } from "../src/inbound-webhooks/inbound-webhook-observation.service";
import { InboundWebhookPayloadEncryptionService } from "../src/inbound-webhooks/inbound-webhook-payload-encryption.service";
import { InboundWebhookProductionIntakeService } from "../src/inbound-webhooks/inbound-webhook-production-intake.service";
import { ObservationEntryLeadService } from "../src/inbound-webhooks/observation-entry-lead.service";
import { InboundWebhookParserRegistry } from "../src/inbound-webhooks/providers/inbound-webhook-parser.registry";
import { StevoApiAdapter } from "../src/inbound-webhooks/providers/stevo/stevo-api.adapter";
import { StevoConversionService } from "../src/inbound-webhooks/stevo-conversion.service";
import { StevoReceivedEventsService } from "../src/inbound-webhooks/stevo-received-events.service";
import { UazapiProviderConversionService } from "../src/inbound-webhooks/uazapi-provider-conversion.service";
import { LeadsService } from "../src/leads/leads.service";

/**
 * Stevo de ponta a ponta com os serviços reais: conectar, receber, ler, lead
 * "Em observação", regras de frase e etiqueta, ativação explícita e entrada em
 * produção. Só as filas e a rede da Stevo são simuladas.
 *
 * Opt-in das suítes .pg: NOD_META_DISPATCH_PG_OPT_IN=disposable-local-only e
 * NOD_META_DISPATCH_TEST_PG_URL em loopback com banco nod_meta_dispatch_test_*
 * migrado. Nunca lê DATABASE_URL. Todos os dados são fictícios.
 */
const optedIn =
  process.env.NOD_META_DISPATCH_PG_OPT_IN === "disposable-local-only";

function disposableUrl(): string {
  const url = new URL(process.env.NOD_META_DISPATCH_TEST_PG_URL ?? "");
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/nod_meta_dispatch_test_[a-z0-9_]+$/u.test(url.pathname)
  )
    throw new Error("Loopback disposable nod_meta_dispatch_test_* required");
  return url.toString();
}

const API_KEY = "chave-ficticia-123456";
const TOKEN = "token-ficticio-da-instancia";
const env = {
  NODE_ENV: "test",
  API_PUBLIC_URL: "https://api.example.invalid",
  INBOUND_WEBHOOKS_ENABLED: "true",
  INBOUND_WEBHOOK_PRODUCTION_ENABLED: "true",
  INBOUND_CONVERSION_RULES_ENABLED: "true",
  INBOUND_CONVERSION_PRODUCTION_ENABLED: "true",
  INBOUND_WEBHOOK_ENCRYPTION_KEY: Buffer.alloc(32, 61).toString("base64"),
};

describe("Stevo: migrations", () => {
  it("são aditivas, idempotentes e o enum fica separado de quem o usa", () => {
    const root = resolve(__dirname, "../prisma/migrations");
    const sql = readdirSync(root)
      .filter((name) => name.startsWith("20261228"))
      .sort()
      .map((name) => readFileSync(resolve(root, name, "migration.sql"), "utf8"));
    expect(sql).toHaveLength(5);
    expect(sql[0]).toMatch(/ADD VALUE IF NOT EXISTS 'stevo'/u);
    expect(sql[0]).not.toMatch(/INSERT/u);
    expect(sql[3]).toMatch(/'certified'/u);
    expect(sql[3]).toMatch(/ON CONFLICT \("provider", "version"\) DO NOTHING/u);
    expect(sql.join("\n")).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE ")/u);
  });
});

describe.skipIf(!optedIn)("Stevo no PostgreSQL descartável", () => {
  let db: PrismaClient;
  let userId: string;
  let connections: InboundWebhookConnectionsService;
  let ingestion: InboundWebhookIngestionService;
  let observation: InboundWebhookObservationService;
  let production: InboundWebhookProductionService;
  let rules: ProviderConversionRulesService;
  let leads: LeadsService;
  let crm: CrmBoardService;
  let received: StevoReceivedEventsService;
  const itemQueue = {
    enqueueItem: vi.fn(async () => ({ jobId: "j", status: "queued" })),
    enqueueProviderConversion: vi.fn(async () => undefined),
  };
  const sendQueue = { enqueueSend: vi.fn(async () => undefined) };
  let seq = 0;

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: disposableUrl() } } });
    const p = db as never;
    userId = (
      await db.user.create({
        data: { email: `synthetic-${randomUUID()}@example.invalid` },
      })
    ).id;
    const encryption = new InboundWebhookPayloadEncryptionService(env);
    const registry = new InboundWebhookParserRegistry();
    const stevoApi = new StevoApiAdapter((async (url: string | URL) =>
      new Response(
        JSON.stringify(
          String(url).endsWith("/label/list")
            ? { data: [{ id: "3", name: "Pagou" }] }
            : { data: { number: `55119000${String(++seq).padStart(5, "0")}`, profileName: "Clinica Exemplo" } },
        ),
        { status: 200 },
      )) as typeof fetch);
    connections = new InboundWebhookConnectionsService(
      p, env, undefined, encryption, stevoApi,
    );
    ingestion = new InboundWebhookIngestionService(p, env, encryption, {
      enqueueDelivery: async () => ({ jobId: "j", status: "queued" }),
    } as never);
    const conversions = new UazapiProviderConversionService(
      p, env, {} as never,
      new ProviderConversionDecisionEngine(),
      new ProviderConversionDecisionRepository(p),
      new ProviderConversionOrchestrator(p),
      new ProviderConversionPaidLeadResolver(p),
      itemQueue as never, {} as never, {} as never,
    );
    observation = new InboundWebhookObservationService(
      p, encryption, registry,
      new InboundWebhookDiagnosticsService(p),
      new InboundWebhookChannelRoutesService(p, new InboundWebhookMetaRouteReaderService(p)),
      new InboundWebhookProductionIntakeService(p, itemQueue as never, env),
      {} as never,
      itemQueue as never,
      new ObservationEntryLeadService(p),
      new StevoConversionService(p, encryption, conversions, stevoApi),
    );
    leads = new LeadsService(p, env);
    production = new InboundWebhookProductionService(
      p, encryption, registry, leads,
      new ConversionEventsService(p, {} as never, {} as never, undefined, {} as never, env),
      sendQueue as never, env,
    );
    rules = new ProviderConversionRulesService(p, env);
    crm = new CrmBoardService(p, new FunnelConfigurationService(p), env);
    received = new StevoReceivedEventsService(p, encryption);
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  /** Workspace with a Meta route for the ad and one Stevo connection. */
  async function setup(options: { bornActive?: boolean; meta?: boolean } = {}) {
    const ws = (
      await db.workspace.create({
        data: { name: "Clínica fictícia", slug: `stevo-${randomUUID()}` },
      })
    ).id;
    const adId = `1202${String(++seq).padStart(14, "0")}`;
    const credential = await db.metaCredential.create({
      data: {
        workspaceId: ws, source: "manual", label: "Synthetic", status: "active",
        encryptedAccessToken: "synthetic", tokenIv: "synthetic", tokenTag: "synthetic",
        fingerprint: `synthetic-${ws}`, tokenLast4: "test", scopes: [],
      } as never,
    });
    const destination = await db.metaConversionDestination.create({
      data: { workspaceId: ws, pixelId: "pixel", pageId: "page", pixelName: "P", pageName: "P" },
    });
    const business = await db.metaBusinessConnection.create({
      data: {
        workspaceId: ws, credentialId: credential.id, businessManagerId: "bm",
        businessManagerName: "BM", status: "active",
        defaultConversionDestinationId: destination.id,
      },
    });
    const account = await db.metaReportingAccount.create({
      data: {
        workspaceId: ws, businessId: "bm", businessName: "BM", adAccountId: "act",
        adAccountName: "Conta", businessConnectionId: business.id,
        conversionDestinationId: destination.id,
      },
    });
    await db.metaReportingAccountDestination.create({
      data: { workspaceId: ws, reportingAccountId: account.id, conversionDestinationId: destination.id },
    });
    await db.metaAd.create({
      data: { workspaceId: ws, adId, campaignId: "camp", adSetId: "set", adAccountId: "act", name: "Anúncio" },
    });
    const created = await connections.createConnection(
      ws,
      { provider: "stevo", serverUrl: "https://exemplo.stevo.chat", apiKey: API_KEY },
      userId,
    );
    const channel = await db.inboundWebhookChannel.findFirstOrThrow({
      where: { workspaceId: ws, connectionId: created.connection.id },
    });
    if (!options.bornActive) {
      // Connection created by 1.11.0, still in observation.
      await db.inboundWebhookConnection.update({
        where: { id: created.connection.id },
        data: { status: "observation", productionActivatedAt: null },
      });
      await db.inboundWebhookChannel.update({
        where: { id: channel.id },
        data: { status: "discovered", productionActivatedAt: null },
      });
    }
    if (options.meta !== false) await db.inboundWebhookChannelRoute.create({
      data: {
        workspaceId: ws, channelId: channel.id, routeKey: `route-${randomUUID()}`, validationStatus: "valid",
        metaBusinessConnectionWorkspaceId: ws, metaBusinessConnectionId: business.id,
        metaConversionDestinationWorkspaceId: ws, metaConversionDestinationId: destination.id,
      },
    });
    const url = new URL(created.webhookUrl);
    const token =
      url.searchParams.get("token") ?? url.pathname.split("/").pop() ?? "";
    return { ws, adId, connectionId: created.connection.id, channelId: channel.id, token, created };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function receive(s: Setup, body: unknown, eventId: string = randomUUID()) {
    const result = await ingestion.ingest({
      connectionId: s.connectionId,
      token: s.token,
      contentType: "application/json",
      providerAttempt: undefined,
      rawBody: Buffer.from(JSON.stringify(body)),
      stevoHeaders: { eventId, attempt: "1" },
    });
    const delivery = await db.inboundWebhookDelivery.findFirstOrThrow({
      where: { connectionId: s.connectionId, ingressKey: `stevo:${eventId}` },
    });
    await observation.processDelivery({
      deliveryId: delivery.id,
      connectionId: s.connectionId,
      workspaceId: s.ws,
    });
    return { result, delivery };
  }

  function message(
    s: Setup,
    phone: string,
    options: { clid?: string; text?: string; fromMe?: boolean } = {},
  ) {
    return {
      event: "Message",
      instanceToken: TOKEN,
      data: {
        Info: {
          Chat: `${phone}@s.whatsapp.net`,
          Sender: `${phone}@s.whatsapp.net`,
          PushName: "Lead Ficticio",
          ID: `MSG-${randomUUID()}`,
          IsFromMe: options.fromMe ?? false,
          IsGroup: false,
          Type: "text",
          Timestamp: new Date().toISOString(),
        },
        Message: {
          extendedTextMessage: {
            text: options.text ?? "Oi",
            ...(options.clid
              ? {
                  contextInfo: {
                    externalAdReply: {
                      ctwaClid: options.clid,
                      sourceType: "ad",
                      sourceID: s.adId,
                      sourceURL: "https://exemplo.test/anuncio",
                    },
                  },
                }
              : {}),
          },
        },
      },
    };
  }

  const label = (phone: string, id = "3") => ({
    event: "LabelAssociationChat",
    data: { JID: `${phone}@s.whatsapp.net`, LabelID: id, Action: { labeled: true } },
  });
  const phone = () => `55219${String(80000000 + ++seq)}`;

  async function rule(s: Setup, overrides: Record<string, unknown> = {}) {
    const result = (await rules.createRule(
      s.ws,
      {
        name: "Frase", triggerType: "message_phrase",
        triggerPhrases: ["pagamento confirmado"], messageAuthorScope: "team",
        eventName: "QualifiedLead", valueMode: "fixed", scope: "all_numbers",
        channelIds: [], mode: "production", ...overrides,
      } as never,
      userId,
    )) as { rule: { id: string } };
    return result.rule.id;
  }

  /** Saving a rule activates the connection; back to a 1.11.0 observation. */
  const observe = async (s: Setup) => {
    await db.inboundWebhookConnection.update({
      where: { id: s.connectionId },
      data: { status: "observation", productionActivatedAt: null },
    });
    await db.inboundWebhookChannel.update({
      where: { id: s.channelId },
      data: { status: "discovered", productionActivatedAt: null },
    });
  };
  const statusOf = async (s: Setup) =>
    (await db.inboundWebhookConnection.findUniqueOrThrow({ where: { id: s.connectionId } })).status;

  /** The owner's single click in Integrações (the discovered channel follows). */
  const activate = (s: Setup) =>
    connections.updateStatus(s.ws, s.connectionId, { status: "production" }, userId);
  const stateOf = async (s: Setup) => ({
    connection: await db.inboundWebhookConnection.findUniqueOrThrow({
      where: { id: s.connectionId },
      select: { status: true, productionActivatedAt: true },
    }),
    channel: await db.inboundWebhookChannel.findUniqueOrThrow({
      where: { id: s.channelId },
      select: { status: true, productionActivatedAt: true },
    }),
  });

  it("um clique ativa a conexão e o canal descoberto, com rota válida", async () => {
    const s = await setup();
    await activate(s);
    const state = await stateOf(s);
    expect(state.connection.status).toBe("production");
    expect(state.channel.status).toBe("active");
    expect(state.connection.productionActivatedAt).not.toBeNull();
    expect(state.channel.productionActivatedAt).not.toBeNull();
  });

  it("sem Meta: Ativar envio funciona (o telefone vem antes)", async () => {
    const s = await setup({ meta: false });
    await activate(s);
    const state = await stateOf(s);
    expect(state.connection.status).toBe("production");
    expect(state.channel.status).toBe("active");
  });

  it("nasce ativa e, sem Meta, lead, frase e etiqueta aparecem sem nada enviado; com a Meta, o clique novo envia", async () => {
    const s = await setup({ bornActive: true, meta: false });
    expect(s.created.connection.status).toBe("production");
    // Nenhuma Meta conectada: nem anúncio conhecido, nem conta, nem rota.
    await db.metaAd.deleteMany({ where: { workspaceId: s.ws } });
    await db.metaReportingAccountDestination.deleteMany({ where: { workspaceId: s.ws } });
    await db.metaReportingAccount.deleteMany({ where: { workspaceId: s.ws } });
    const ruleId = await rule(s);
    const labelRuleId = await rule(s, {
      name: "Etiqueta", triggerType: "provider_automation",
      triggerPhrases: undefined, messageAuthorScope: undefined,
      eventName: "ViewContent", triggerLabels: [{ id: "3", name: "Pagou" }],
    });
    itemQueue.enqueueProviderConversion.mockClear();
    const contact = phone();
    await receive(s, message(s, contact, { clid: "clid-sem-meta" }));
    const lead = await db.lead.findFirstOrThrow({ where: { workspaceId: s.ws } });
    expect(lead).toMatchObject({ observationOnly: true, ctwaClid: "clid-sem-meta" });
    await receive(s, message(s, contact, { fromMe: true, text: "Pagamento confirmado!" }));
    await receive(s, label(contact));
    const executions = await db.providerConversionRuleExecution.findMany({ where: { workspaceId: s.ws } });
    expect(new Set(executions.map((row) => row.providerRuleId))).toEqual(new Set([ruleId, labelRuleId]));
    expect(executions.every((row) => row.status === "observed")).toBe(true);
    expect(itemQueue.enqueueProviderConversion).not.toHaveBeenCalled();
    expect(await db.inboundWebhookProductionItem.count({ where: { workspaceId: s.ws } })).toBe(0);
    const logs = await db.conversionEventLog.findMany({ where: { workspaceId: s.ws, eventName: "LeadSubmitted" } });
    expect(logs.map((log) => [log.status, log.errorCode])).toEqual([["shadow_observed", "meta_route_missing"]]);
    expect((await leads.listLeads(s.ws, {} as never))[0]).toMatchObject({ id: lead.id, notSentToMeta: true });
    await leads.deleteLead(s.ws, lead.id, userId);
    expect(await db.lead.count({ where: { workspaceId: s.ws } })).toBe(0);

    // Com a Meta conectada desde o início, a conexão nova já envia.
    const ready = await setup({ bornActive: true });
    await receive(ready, message(ready, phone(), { clid: "clid-com-meta" }));
    expect(await db.inboundWebhookProductionItem.count({ where: { workspaceId: ready.ws } })).toBe(1);
  });

  it("Meta conectada depois: o lead antigo não é enviado e o clique novo do mesmo contato é", async () => {
    const s = await setup({ bornActive: true, meta: false });
    const reporting = await db.metaReportingAccount.findFirstOrThrow({ where: { workspaceId: s.ws } });
    await db.metaReportingAccountDestination.deleteMany({ where: { workspaceId: s.ws } });
    await db.metaReportingAccount.deleteMany({ where: { workspaceId: s.ws } });
    const contact = phone();
    await receive(s, message(s, contact, { clid: "clid-sem-meta" }));
    expect(await db.lead.count({ where: { workspaceId: s.ws, observationOnly: true } })).toBe(1);

    // The owner connects the Meta: account, destination and route.
    await db.metaReportingAccount.create({ data: reporting as never });
    await db.metaReportingAccountDestination.create({
      data: { workspaceId: s.ws, reportingAccountId: reporting.id, conversionDestinationId: reporting.conversionDestinationId! },
    });
    await db.inboundWebhookChannelRoute.create({
      data: {
        workspaceId: s.ws, channelId: s.channelId, routeKey: `route-${randomUUID()}`, validationStatus: "valid",
        metaBusinessConnectionWorkspaceId: s.ws, metaBusinessConnectionId: reporting.businessConnectionId!,
        metaConversionDestinationWorkspaceId: s.ws, metaConversionDestinationId: reporting.conversionDestinationId!,
      },
    });
    await new InboundWebhookChannelRoutesService(
      db as never, new InboundWebhookMetaRouteReaderService(db as never),
    ).reevaluateOpenEvents(s.ws, s.channelId);
    expect(await db.inboundWebhookProductionItem.count({ where: { workspaceId: s.ws } })).toBe(0);
    expect(await db.lead.count({ where: { workspaceId: s.ws, observationOnly: true } })).toBe(1);

    await receive(s, message(s, contact, { clid: "clid-com-meta" }));
    const item = await db.inboundWebhookProductionItem.findFirstOrThrow({ where: { workspaceId: s.ws } });
    await production.processItem({ productionItemId: item.id, workspaceId: s.ws } as never);
    const lead = await db.lead.findFirstOrThrow({ where: { workspaceId: s.ws } });
    expect(lead).toMatchObject({ observationOnly: false, adId: s.adId });
    expect(await db.conversionEventLog.count({ where: { leadId: lead.id, status: "ready_to_send" } })).toBe(1);
  });

  it("canal pausado pelo dono não é reativado", async () => {
    const s = await setup();
    await db.inboundWebhookChannel.update({ where: { id: s.channelId }, data: { status: "paused" } });
    await expect(activate(s)).rejects.toMatchObject({ status: 409 });
    const state = await stateOf(s);
    expect(state.channel.status).toBe("paused");
    expect(state.connection.status).toBe("observation");
  });

  it("em observação: lead aparece com o selo em Leads e no CRM, regras observadas, nada para a Meta", async () => {
    const s = await setup();
    const ruleId = await rule(s);
    const labelRuleId = await rule(s, {
      name: "Etiqueta", triggerType: "provider_automation",
      triggerPhrases: undefined, messageAuthorScope: undefined,
      eventName: "ViewContent", triggerLabels: [{ id: "3", name: "Pagou" }],
    });
    await observe(s);
    itemQueue.enqueueItem.mockClear();
    itemQueue.enqueueProviderConversion.mockClear();
    const contact = phone();

    await receive(s, message(s, contact, { clid: "clid-obs-1" }));
    const lead = await db.lead.findFirstOrThrow({ where: { workspaceId: s.ws } });
    expect(lead).toMatchObject({ observationOnly: true, adId: null, ctwaClid: "clid-obs-1", source: "stevo" });
    await receive(s, message(s, contact, { fromMe: true, text: "Pagamento confirmado!" }));
    await receive(s, label(contact));

    const executions = await db.providerConversionRuleExecution.findMany({ where: { workspaceId: s.ws } });
    expect(executions.map((row) => row.status)).toEqual(executions.map(() => "observed"));
    expect(executions.some((row) => row.providerRuleId === ruleId)).toBe(true);
    expect(executions.some((row) => row.providerRuleId === labelRuleId)).toBe(true);

    expect(await db.inboundWebhookProductionItem.count({ where: { workspaceId: s.ws } })).toBe(0);
    expect(itemQueue.enqueueItem).not.toHaveBeenCalled();
    expect(itemQueue.enqueueProviderConversion).not.toHaveBeenCalled();
    const logs = await db.conversionEventLog.findMany({ where: { workspaceId: s.ws } });
    expect(logs.map((log) => [log.status, log.eventId])).toEqual([["shadow_observed", null]]);

    const list = await leads.listLeads(s.ws, {} as never);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: lead.id, stageObservation: true });
    const board = JSON.stringify(await crm.getBoard(s.ws, {} as never, { canMoveCards: true }));
    expect(board).toContain(lead.id);
    expect(board).toContain('"observation":true');
  });

  it("o lead em observação pode ser apagado", async () => {
    const s = await setup();
    await receive(s, message(s, phone(), { clid: "clid-apagar" }));
    const lead = await db.lead.findFirstOrThrow({ where: { workspaceId: s.ws } });
    await leads.deleteLead(s.ws, lead.id, userId);
    expect(await db.lead.count({ where: { workspaceId: s.ws } })).toBe(0);
  });

  it("apagar um lead que já teve regra avaliada", async () => {
    const s = await setup();
    await rule(s);
    await observe(s);
    const contact = phone();
    await receive(s, message(s, contact, { clid: "clid-apagar-regra" }));
    await receive(s, message(s, contact, { fromMe: true, text: "pagamento confirmado" }));
    const lead = await db.lead.findFirstOrThrow({ where: { workspaceId: s.ws } });
    const audit = { where: { workspaceId: s.ws, leadId: lead.id } };
    expect(await db.providerConversionDecisionAudit.count(audit)).toBeGreaterThan(0);

    // Alterar é sempre recusado, mesmo em observação.
    await expect(
      db.providerConversionDecisionAudit.updateMany({ ...audit, data: { reasonCode: "x" } }),
    ).rejects.toThrow(/append-only/u);
    // Lead de produção: a auditoria não pode ser apagada.
    await db.lead.update({ where: { id: lead.id }, data: { observationOnly: false } });
    await expect(
      db.providerConversionDecisionAudit.deleteMany(audit),
    ).rejects.toThrow(/append-only/u);
    await db.lead.update({ where: { id: lead.id }, data: { observationOnly: true } });

    await leads.deleteLead(s.ws, lead.id, userId);
    expect(await db.lead.count({ where: { id: lead.id } })).toBe(0);
    expect(await db.providerConversionDecisionAudit.count(audit)).toBe(0);
  });

  it("conversa orgânica nunca vira lead nem conversão", async () => {
    const s = await setup();
    await rule(s);
    const contact = phone();
    await receive(s, message(s, contact, { text: "Oi, quanto custa?" }));
    await receive(s, message(s, contact, { fromMe: true, text: "pagamento confirmado" }));
    await activate(s);
    await receive(s, message(s, contact, { fromMe: true, text: "pagamento confirmado" }));
    expect(await db.lead.count({ where: { workspaceId: s.ws } })).toBe(0);
    expect(await db.conversionEventLog.count({ where: { workspaceId: s.ws } })).toBe(0);
    expect(await db.providerConversionRuleExecution.count({ where: { workspaceId: s.ws, status: "eligible" } })).toBe(0);
  });

  it("depois da ativação explícita só o que chega a partir dela é enviado", async () => {
    const s = await setup();
    await rule(s);
    await observe(s);
    const before = phone();
    const old = await receive(s, message(s, before, { clid: "clid-antes" }));
    await activate(s);
    expect(await statusOf(s)).toBe("production");

    // Reprocessing the old delivery sends nothing; its lead stays observed.
    await observation.processDelivery({
      deliveryId: old.delivery.id, connectionId: s.connectionId, workspaceId: s.ws,
      forceProviderConversions: true,
    });
    itemQueue.enqueueProviderConversion.mockClear();
    await receive(s, message(s, before, { fromMe: true, text: "pagamento confirmado" }));
    expect(itemQueue.enqueueProviderConversion).not.toHaveBeenCalled();
    expect(await db.inboundWebhookProductionItem.count({ where: { workspaceId: s.ws } })).toBe(0);

    const after = phone();
    await receive(s, message(s, after, { clid: "clid-depois" }));
    const items = await db.inboundWebhookProductionItem.findMany({ where: { workspaceId: s.ws } });
    expect(items).toHaveLength(1);
    await production.processItem({ productionItemId: items[0]!.id, workspaceId: s.ws } as never);
    const lead = await db.lead.findFirstOrThrow({ where: { workspaceId: s.ws, ctwaClid: "clid-depois" } });
    expect(lead).toMatchObject({ observationOnly: false, adId: s.adId });
    const log = await db.conversionEventLog.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(log).toMatchObject({ eventName: "LeadSubmitted", status: "ready_to_send" });

    await receive(s, message(s, after, { fromMe: true, text: "pagamento confirmado" }));
    expect(itemQueue.enqueueProviderConversion).toHaveBeenCalledTimes(1);

    // A tested contact that clicks an ad again leaves the observation.
    await receive(s, message(s, before, { clid: "clid-novo-clique" }));
    const item = await db.inboundWebhookProductionItem.findFirstOrThrow({
      where: { workspaceId: s.ws, id: { not: items[0]!.id } },
    });
    await production.processItem({ productionItemId: item.id, workspaceId: s.ws } as never);
    expect(await db.lead.count({ where: { workspaceId: s.ws, observationOnly: true } })).toBe(0);
  });

  it("dedupe pelo x-stevo-event-id, token fora do que é guardado e isolamento dos eventos", async () => {
    const s = await setup();
    const other = await setup();
    const body = message(s, phone(), { clid: "clid-dedupe" });
    const { delivery } = await receive(s, body, "evt-fixo");
    await receive(s, body, "evt-fixo");
    expect(await db.inboundWebhookDelivery.count({ where: { connectionId: s.connectionId } })).toBe(1);
    expect(await db.lead.count({ where: { workspaceId: s.ws } })).toBe(1);

    const list = await received.list(s.ws, s.connectionId);
    expect(list.items).toHaveLength(1);
    const payload = await received.payload(s.ws, s.connectionId, delivery.id);
    expect(payload.payload).not.toBeNull();
    expect(JSON.stringify(payload)).not.toContain(TOKEN);
    await expect(received.list(other.ws, s.connectionId)).rejects.toThrow(/não encontrada/u);
    await expect(received.payload(other.ws, other.connectionId, delivery.id)).rejects.toThrow(/não encontrado/u);
    await expect(received.erase(other.ws, other.connectionId, delivery.id, userId)).rejects.toThrow(/não encontrado/u);
    await received.erase(s.ws, s.connectionId, delivery.id, userId);
    expect((await received.list(s.ws, s.connectionId)).items).toHaveLength(0);

    const audits = JSON.stringify(await db.auditLog.findMany({ where: { workspaceId: s.ws } }));
    const row = await db.inboundWebhookConnection.findUniqueOrThrow({ where: { id: s.connectionId } });
    expect(audits + JSON.stringify(row)).not.toContain(API_KEY);
  });
});
