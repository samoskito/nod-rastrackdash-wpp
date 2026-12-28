import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { InboundWebhookConnectionsService } from "../../src/inbound-webhooks/inbound-webhook-connections.service";
import { InboundWebhookPayloadEncryptionService } from "../../src/inbound-webhooks/inbound-webhook-payload-encryption.service";
import { StevoApiAdapter } from "../../src/inbound-webhooks/providers/stevo/stevo-api.adapter";
import { encryptStevoApiKey } from "../../src/inbound-webhooks/providers/stevo/stevo-credentials";
import { OpsAlertNotifier } from "../../src/ops-alerts/ops-alert.notifier";
import { OpsAlertService } from "../../src/ops-alerts/ops-alerts.service";
import { readDisconnectAlertStates } from "../../src/ops-alerts/instance-disconnect-streak";

/** Alertas WhatsApp para a Stevo, com HTTP simulado. Dados fictícios. */
type Row = Record<string, any>;
const CLIENT_KEY = "chave-ficticia-cliente";
const SENDER_KEY = "chave-ficticia-aviso";
const env = {
  NODE_ENV: "test",
  INBOUND_WEBHOOKS_ENABLED: "true",
  API_PUBLIC_URL: "http://localhost:3333",
  INBOUND_WEBHOOK_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
} as never;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });
const up = () => json(200, { data: { jid: "5511900000001@s.whatsapp.net", number: "5511900000001" } });
const down = () => json(400, { error: "Session not logged in" });

function world(profile: Array<() => Response>, sender = true) {
  const encryption = new InboundWebhookPayloadEncryptionService(env);
  const connection: Row = {
    id: "conn_1", workspaceId: "ws_1", displayName: "Clínica Exemplo",
    provider: "stevo", stevoServerUrl: "https://cliente.stevo.chat",
  };
  Object.assign(
    connection,
    encryptStevoApiKey(encryption, {
      workspaceId: "ws_1", connectionId: "conn_1", apiKey: CLIENT_KEY,
    }),
  );
  const rows: Row[] = [];
  let tick = 0;
  const match = (row: Row, where: Row) =>
    row.workspaceId === where.workspaceId && row.alertKey === where.alertKey &&
    (where.status === undefined || row.status === where.status) &&
    (where.detail === undefined || row.detail === where.detail) &&
    (where.createdAt?.gte === undefined || row.createdAt >= where.createdAt.gte);
  const setting = {
    workspaceId: "ws_1", enabled: true, alertPhonesE164: ["5511999990000"],
    disconnectAlerts: true, webhookSilenceAlerts: false,
    silenceThresholdHours: 24, debounceHours: 6, workspace: { name: "Cliente" },
  };
  const prisma: Row = {
    whatsappInstance: { findMany: vi.fn(async () => []) },
    inboundWebhookConnection: {
      findMany: vi.fn(async ({ where }: Row) => (where.provider === "stevo" ? [connection] : [])),
      findFirst: vi.fn(async ({ where }: Row) =>
        where.id === connection.id && where.workspaceId === connection.workspaceId ? connection : null),
    },
    workspaceOpsAlertSettings: { findMany: vi.fn(async () => [setting]) },
    workspaceOpsAlertDelivery: {
      findFirst: vi.fn(async ({ where, orderBy }: Row) => {
        const found = rows.filter((row) => match(row, where));
        return (orderBy.createdAt === "asc" ? found[0] : found.at(-1)) ?? null;
      }),
      create: vi.fn(async ({ data }: Row) => {
        rows.push({ ...data, createdAt: new Date(Date.UTC(2026, 11, 28, 12, 0, tick++)) });
      }),
    },
  };
  const sent: Array<{ url: string; key: string; body: Row }> = [];
  const fetchImpl = vi.fn(async (url: URL, init: Row) => {
    if (init.method === "POST") {
      sent.push({ url: String(url), key: init.headers.apikey, body: JSON.parse(init.body) });
      return new Response("", { status: 200 });
    }
    expect(init.headers.apikey).toBe(CLIENT_KEY);
    return profile.shift()!();
  });
  const stevo = new StevoApiAdapter(fetchImpl as never);
  const connections = new InboundWebhookConnectionsService(
    prisma as never, env, undefined, encryption, stevo,
  );
  const notifier = new OpsAlertNotifier(
    (sender
      ? { OPS_ALERT_STEVO_SERVER_URL: "aviso.stevo.chat", OPS_ALERT_STEVO_API_KEY: SENDER_KEY }
      : {}) as never,
    stevo,
  );
  const service = new OpsAlertService(
    prisma as never, notifier, undefined,
    { getLockState: async () => ({ locked: false }) } as never, connections,
  );
  const scan = () => service.runScan(new Date(Date.UTC(2026, 11, 28, 12, 5)));
  const state = () => readDisconnectAlertStates(prisma as never, "ws_1", ["conn_1"]);
  return { scan, state, sent, rows, notifier, connections };
}

describe("Stevo: alerta de conexão caída", () => {
  it("só avisa na segunda leitura, uma vez, pelo número do aviso; some quando volta", async () => {
    const w = world([down, down, down, up]);
    await w.scan();
    expect(w.sent).toHaveLength(0);
    expect((await w.state()).size).toBe(0);
    await w.scan();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({
      url: "https://aviso.stevo.chat/send/text",
      key: SENDER_KEY,
      body: { number: "5511999990000" },
    });
    expect(w.sent[0]!.body.text).toContain("Clínica Exemplo");
    expect(w.sent[0]!.body.text).toContain("painel da Stevo");
    expect((await w.state()).size).toBe(1);
    await w.scan();
    expect(w.sent).toHaveLength(1);
    await w.scan();
    expect((await w.state()).size).toBe(0);
    expect(JSON.stringify(w.rows)).not.toContain("chave-ficticia");
  });

  it("chave recusada, servidor fora do ar ou resposta estranha nunca alertam", async () => {
    const w = world([
      () => json(401, {}), () => json(502, {}), () => json(400, { error: "outro" }),
      () => { throw new Error("rede"); }, () => json(200, {}),
    ]);
    for (let i = 0; i < 5; i += 1) await w.scan();
    expect(w.sent).toHaveLength(0);
    expect(w.rows).toHaveLength(0);
  });

  it("sem número de envio: nada sai, mas a tela mostra", async () => {
    const w = world([down, down], false);
    expect(w.notifier.isConfigured()).toBe(false);
    await w.scan();
    await w.scan();
    expect(w.sent).toHaveLength(0);
    expect((await w.state()).size).toBe(1);
  });

  it("outro workspace não lê o status da conexão", async () => {
    const w = world([up]);
    await expect(w.connections.readStevoStatusForAlert("ws_2", "conn_1")).rejects.toThrow();
  });

  it("servidor de envio fora da Stevo é recusado", async () => {
    const fetchImpl = vi.fn();
    const notifier = new OpsAlertNotifier(
      { OPS_ALERT_STEVO_SERVER_URL: "https://exemplo.invalid", OPS_ALERT_STEVO_API_KEY: SENDER_KEY } as never,
      new StevoApiAdapter(fetchImpl as never),
    );
    expect(await notifier.sendText("5511999990000", "oi")).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
