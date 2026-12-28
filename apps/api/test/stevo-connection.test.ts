import { stevoServerUrlSchema } from "@wpptrack/shared";
import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { InboundWebhookConnectionsController } from "../src/inbound-webhooks/inbound-webhook-connections.controller";
import { InboundWebhookConnectionsService } from "../src/inbound-webhooks/inbound-webhook-connections.service";
import { InboundWebhookPayloadEncryptionService } from "../src/inbound-webhooks/inbound-webhook-payload-encryption.service";
import {
  normalizeStevoServerUrl,
  readStevoProfile,
  STEVO_MAX_RESPONSE_BYTES,
  StevoApiAdapter,
} from "../src/inbound-webhooks/providers/stevo/stevo-api.adapter";
import { StevoReceivedEventsService } from "../src/inbound-webhooks/stevo-received-events.service";
import { decryptStevoApiKey } from "../src/inbound-webhooks/providers/stevo/stevo-credentials";

/** Dados ficticios. */
const W = "workspace_stevo";
const SERVER = "https://exemplo.stevo.chat";
const API_KEY = "chave-ficticia-123456";
const env = {
  NODE_ENV: "test",
  API_PUBLIC_URL: "http://localhost:3333",
  INBOUND_WEBHOOKS_ENABLED: "true",
  INBOUND_WEBHOOK_PRODUCTION_ENABLED: "true",
  INBOUND_WEBHOOK_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** fetch simulado do servidor Stevo (GET /instance/profile). */
function stevoFetch(
  handler: (url: string, init: RequestInit) => Response = () =>
    jsonResponse(200, {
      data: {
        jid: "5511900000001:12@s.whatsapp.net",
        number: "5511900000001",
        profileName: "Clinica Exemplo",
      },
    }),
) {
  return vi.fn(async (url: string | URL, init?: RequestInit) =>
    handler(String(url), init ?? {}),
  );
}

function harness(fetchImpl = stevoFetch(), releaseStatus = "certified") {
  const encryption = new InboundWebhookPayloadEncryptionService(env);
  const rows = new Map<string, any>();
  const channels: any[] = [];
  const audits: any[] = [];
  const release = {
    id: "inbound_parser_stevo_v1",
    provider: "stevo",
    version: "v1",
    status: releaseStatus,
    certifiedByUserId: null,
    certifiedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const prisma: any = {
    inboundWebhookParserRelease: { findFirst: vi.fn(async () => release) },
    inboundWebhookChannel: {
      findFirst: vi.fn(async ({ where }: any) =>
        channels.find(
          (channel) =>
            channel.workspaceId === where.workspaceId &&
            channel.providerChannelId === where.providerChannelId,
        ) ?? null,
      ),
      create: vi.fn(async ({ data }: any) => {
        channels.push(data);
        return data;
      }),
    },
    inboundWebhookConnection: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: `conn_${rows.size + 1}`,
          ...data,
          productionActivatedAt: null,
          lastDeliveryAt: null,
          lastSuccessfulParseAt: null,
          removedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          parserRelease: release,
        };
        rows.set(row.id, row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = { ...rows.get(where.id), ...data };
        rows.set(where.id, row);
        return row;
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: any) => {
        audits.push(data);
        return data;
      }),
    },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (operation: any) => operation(prisma)),
  };
  const service = new InboundWebhookConnectionsService(
    prisma,
    env,
    undefined,
    encryption,
    new StevoApiAdapter(fetchImpl as unknown as typeof fetch),
  );
  return { service, prisma, rows, channels, audits, encryption, fetchImpl };
}

describe("Stevo: conexao validada com /instance/profile", () => {
  it("valida, mostra numero e nome, guarda a API Key criptografada e nasce ativa", async () => {
    const h = harness();
    const result = await h.service.createConnection(
      W,
      { provider: "stevo", serverUrl: `${SERVER}/`, apiKey: API_KEY },
      "user_1",
    );

    const [url, init] = h.fetchImpl.mock.calls[0];
    expect(String(url)).toBe(`${SERVER}/instance/profile`);
    expect((init as RequestInit).headers).toMatchObject({ apikey: API_KEY });

    // Certified reader: born sending, with no Meta required to connect.
    expect(result.connection.status).toBe("production");
    expect(result.connection.provider).toBe("stevo");
    expect(result.connection.displayName).toBe("Clinica Exemplo");
    expect(result.connection.stevo).toEqual({
      serverUrl: SERVER,
      apiKeyConfigured: true,
      instanceNumber: "5511900000001",
      profileName: "Clinica Exemplo",
    });
    expect(result.webhookUrl).toContain(`/webhooks/inbound/${result.connection.id}`);
    // The key never comes back to the front.
    expect(JSON.stringify(result)).not.toContain(API_KEY);

    const row = h.rows.get(result.connection.id);
    expect(row.stevoApiKeyCiphertext).toBeTruthy();
    expect(row.stevoApiKeyCiphertext).not.toContain(API_KEY);
    expect(decryptStevoApiKey(h.encryption, row)).toBe(API_KEY);
    expect(h.channels[0]).toMatchObject({
      providerChannelId: "5511900000001",
      connectedPhone: "5511900000001",
      status: "active",
    });
    expect(JSON.stringify(h.audits)).not.toContain(API_KEY);
  });

  it("instancia desconectada: 400 Session not logged in vira mensagem em portugues e nada e criado", async () => {
    const h = harness(
      stevoFetch(() => jsonResponse(400, { error: "Session not logged in" })),
    );
    const attempt = h.service.createConnection(
      W,
      { provider: "stevo", serverUrl: SERVER, apiKey: API_KEY },
      "user_1",
    );
    await expect(attempt).rejects.toBeInstanceOf(ConflictException);
    await expect(attempt).rejects.toThrow(/conectad/i);
    expect(h.prisma.inboundWebhookConnection.create).not.toHaveBeenCalled();
  });

  it("API Key errada (401) e recusada", async () => {
    const h = harness(stevoFetch(() => jsonResponse(401, { error: "unauthorized" })));
    await expect(
      h.service.createConnection(
        W,
        { provider: "stevo", serverUrl: SERVER, apiKey: API_KEY },
        "user_1",
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.prisma.inboundWebhookConnection.create).not.toHaveBeenCalled();
  });

  it("recusa servidor fora da Stevo sem chamar a rede", async () => {
    const h = harness();
    for (const serverUrl of [
      "https://exemplo.com",
      "http://exemplo.stevo.chat",
      "https://127.0.0.1",
      "https://[::1]",
      "https://2130706433",
      "https://localhost",
      "https://stevo.chat",
      "https://exemplo.stevo.chat.invasor.test",
      "https://exemplostevo.chat",
      "https://exemplo.stevo.chat:8443",
      "https://user:pass@exemplo.stevo.chat",
    ]) {
      await expect(
        h.service.createConnection(
          W,
          { provider: "stevo", serverUrl, apiKey: API_KEY },
          "user_1",
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    }
    expect(h.fetchImpl).not.toHaveBeenCalled();
  });

  it("o mesmo numero nao conecta duas vezes", async () => {
    const h = harness();
    await h.service.createConnection(
      W,
      { provider: "stevo", serverUrl: SERVER, apiKey: API_KEY },
      "user_1",
    );
    await expect(
      h.service.createConnection(
        W,
        { provider: "stevo", serverUrl: SERVER, apiKey: API_KEY },
        "user_1",
      ),
    ).rejects.toThrow(/já está conectado/);
  });

  it("reads the profile in the shapes seen across Evolution GO builds", () => {
    expect(
      readStevoProfile({ jid: "5511900000001@s.whatsapp.net", pushName: "X" }),
    ).toMatchObject({ number: "5511900000001", profileName: "X" });
    // O painel da Stevo mostra só o host: o contrato completa o https.
    expect(stevoServerUrlSchema.parse(" sm-exemplo.stevo.chat ")).toBe(
      "https://sm-exemplo.stevo.chat",
    );
    expect(stevoServerUrlSchema.safeParse("http://a.stevo.chat").success).toBe(false);
    expect(stevoServerUrlSchema.safeParse("javascript:alert(1)").success).toBe(false);
    expect(normalizeStevoServerUrl("https://a.stevo.chat/x?y=1", [".stevo.chat"])).toBe(
      "https://a.stevo.chat",
    );
  });
});

describe("Stevo: a API Key nunca aparece e a resposta e limitada", () => {
  const create = (h: ReturnType<typeof harness>) =>
    h.service.createConnection(
      W,
      { provider: "stevo", serverUrl: SERVER, apiKey: API_KEY },
      "user_1",
    );

  it.each([
    ["401", () => jsonResponse(401, { error: `chave ${API_KEY}` })],
    ["500", () => jsonResponse(500, { error: `chave ${API_KEY}` })],
    ["corpo invalido", () => new Response(`<html>${API_KEY}</html>`, { status: 200 })],
    ["rede", () => { throw new Error(`falhou com ${API_KEY}`); }],
  ])("erro %s: mensagem sem a API Key", async (_name, handler) => {
    const h = harness(stevoFetch(handler as () => Response));
    const error: any = await create(h).catch((failure) => failure);
    expect(error).toBeInstanceOf(ConflictException);
    expect(JSON.stringify(error.getResponse())).not.toContain(API_KEY);
    expect(`${error.message} ${error.stack}`).not.toContain(API_KEY);
    expect(h.audits).toHaveLength(0);
  });

  it("nao segue redirect e usa prazo", async () => {
    const h = harness();
    await create(h);
    const init = h.fetchImpl.mock.calls[0][1] as RequestInit;
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("resposta gigante e cortada durante a leitura", async () => {
    let sent = 0;
    let cancelled = false;
    const chunk = new Uint8Array(64 * 1024).fill(32);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const h = harness(stevoFetch(() => new Response(body, { status: 200 })));
    await expect(create(h)).rejects.toThrow(/formato inesperado/);
    expect(cancelled).toBe(true);
    // The endless body stops right after the cap.
    expect(sent).toBeLessThan(STEVO_MAX_RESPONSE_BYTES + 4 * chunk.byteLength);
  });

  it("content-length acima do limite nem comeca a ler", async () => {
    const h = harness(
      stevoFetch(
        () =>
          new Response("{}", {
            status: 200,
            headers: { "content-length": String(STEVO_MAX_RESPONSE_BYTES + 1) },
          }),
      ),
    );
    await expect(create(h)).rejects.toThrow(/formato inesperado/);
  });
});

describe("Stevo: isolamento entre workspaces e papel nas rotas novas", () => {
  function controller(canManageIntegrations: boolean) {
    const auth: any = {
      getSession: vi.fn(async () => ({ user: { id: "user_1" } })),
    };
    const workspaces: any = {
      getCurrentWorkspace: vi.fn(() => ({
        id: W,
        permissions: { canManageIntegrations },
      })),
    };
    const connections: any = { updateStatus: vi.fn(async () => ({ id: "c" })) };
    const events: any = {
      list: vi.fn(async () => ({ items: [] })),
      payload: vi.fn(async () => ({})),
      erase: vi.fn(async () => ({})),
    };
    const instance = new (InboundWebhookConnectionsController as any)(
      auth,
      workspaces,
      connections,
      ...Array(InboundWebhookConnectionsController.length - 4).fill({}),
      events,
    ) as InboundWebhookConnectionsController;
    return { instance, events, connections };
  }

  it("membro sem gestao ve a lista, mas nao abre dados, nao apaga e nao ativa", async () => {
    const c = controller(false);
    await c.instance.listStevoEvents("token", "conn_1");
    expect(c.events.list).toHaveBeenCalledWith(W, "conn_1");
    await expect(
      c.instance.getStevoEventPayload("token", "conn_1", "d1"),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      c.instance.eraseStevoEvent("token", "conn_1", "d1"),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      c.instance.updateStatus("token", "conn_1", { status: "production" }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(c.events.payload).not.toHaveBeenCalled();
    expect(c.events.erase).not.toHaveBeenCalled();
    expect(c.connections.updateStatus).not.toHaveBeenCalled();
  });

  it("o dono ou admin do workspace ativa pelo caminho normal", async () => {
    const c = controller(true);
    await c.instance.updateStatus("token", "conn_1", { status: "production" });
    await c.instance.eraseStevoEvent("token", "conn_1", "d1");
    expect(c.connections.updateStatus).toHaveBeenCalled();
    expect(c.events.erase).toHaveBeenCalledWith(W, "conn_1", "d1", "user_1");
  });

  it("conexao de outro workspace: 404 em listar, abrir e apagar, sem tocar nas entregas", async () => {
    const prisma: any = {
      inboundWebhookConnection: {
        findFirst: vi.fn(async ({ where }: any) =>
          where.workspaceId === "outro" && where.id === "conn_1"
            ? { id: "conn_1", status: "observation" }
            : null,
        ),
      },
      inboundWebhookDelivery: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        updateMany: vi.fn(),
      },
      $transaction: vi.fn(),
    };
    const service = new StevoReceivedEventsService(prisma, {} as never);
    await expect(service.list(W, "conn_1")).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.payload(W, "conn_1", "d1")).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.erase(W, "conn_1", "d1", "u")).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.inboundWebhookDelivery.findMany).not.toHaveBeenCalled();
    expect(prisma.inboundWebhookDelivery.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
