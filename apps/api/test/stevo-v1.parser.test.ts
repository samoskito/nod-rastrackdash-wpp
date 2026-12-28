import { describe, expect, it, vi } from "vitest";
import { InboundWebhookParserRegistry } from "../src/inbound-webhooks/providers/inbound-webhook-parser.registry";
import { prepareStevoDelivery } from "../src/inbound-webhooks/providers/stevo/stevo-delivery";
import {
  readStevoLabelAssociation,
  readStevoLabelEdit,
} from "../src/inbound-webhooks/providers/stevo/stevo-label-event";
import {
  parseStevoV1Webhook,
  STEVO_GROUP_IGNORED_REASON,
  STEVO_LABEL_EVENT_REASON,
} from "../src/inbound-webhooks/providers/stevo/stevo-v1.parser";
import { StevoConversionService } from "../src/inbound-webhooks/stevo-conversion.service";

/** Dados ficticios (nenhum dado do levantamento real). */
const W = "workspace_stevo";
const INSTANCE = "5511900000001";
const LEAD = "5511988887777";
const context = {
  organizationId: W,
  connectedPhone: INSTANCE,
  receivedAt: new Date("2026-12-14T14:00:00.000Z"),
};

function message(
  overrides: {
    info?: Record<string, unknown>;
    message?: Record<string, unknown>;
    text?: string;
    headers?: Record<string, unknown>;
  } = {},
) {
  return {
    event: "Message",
    instanceId: "inst-ficticia",
    instanceName: "clinica-exemplo",
    serverUrl: "https://exemplo.stevo.chat",
    stevoHeaders: { eventId: "evt-1", attempt: "1", timestamp: null, ...overrides.headers },
    data: {
      Info: {
        Chat: `${LEAD}@s.whatsapp.net`,
        Sender: `${LEAD}@s.whatsapp.net`,
        SenderAlt: "123456789012345@lid",
        PushName: "Lead Ficticio",
        ID: "MSG-0001",
        IsFromMe: false,
        IsGroup: false,
        Type: "text",
        Timestamp: "2026-12-14T10:44:31-03:00",
        ...overrides.info,
      },
      Message: overrides.message ?? {
        extendedTextMessage: { text: overrides.text ?? "Oi, quero saber mais" },
      },
      text: overrides.text ?? "Oi, quero saber mais",
    },
  };
}

function adReply(clid = "clid-ficticio-1") {
  return {
    externalAdReply: {
      ctwaClid: clid,
      sourceType: "ad",
      sourceApp: "instagram",
      sourceID: "120200000000000001",
      sourceURL: "https://www.instagram.com/p/EXEMPLO/",
      title: "Clinica Exemplo",
      body: "Agende sua avaliacao",
      thumbnailURL: "https://cdn.exemplo.test/thumb.jpg",
    },
  };
}

function ctwaMessage(id = "MSG-0001", clid = "clid-ficticio-1", phone = LEAD) {
  return message({
    info: { ID: id, Chat: `${phone}@s.whatsapp.net`, Sender: `${phone}@s.whatsapp.net` },
    text: "Sim",
    message: {
      extendedTextMessage: { text: "Sim", contextInfo: adReply(clid) },
    },
  });
}

describe("Stevo v1 parser", () => {
  it("is registered", () => {
    const parser = new InboundWebhookParserRegistry().resolve({
      provider: "stevo",
      parserVersion: "v1",
      parserReleaseStatus: "observation_only",
    });
    expect(parser.provider).toBe("stevo");
  });

  it("recebida com CTWA: lead do anuncio com clid, anuncio e telefone do contato", () => {
    const result = parseStevoV1Webhook(ctwaMessage(), context);
    expect(result.error).toBeNull();
    expect(result.classification).toBe("eligible_route_unresolved");
    expect(result.externalDeliveryId).toBe("evt-1");
    const [event] = result.events;
    expect(event).toMatchObject({
      hasCtwa: true,
      ctwaClid: "clid-ficticio-1",
      adId: "120200000000000001",
      contact: { phoneNumber: LEAD, name: "Lead Ficticio" },
      channel: { providerChannelId: INSTANCE, connectedPhone: INSTANCE },
      message: { direction: "inbound", authorType: "contact", text: "Sim" },
      ad: expect.objectContaining({
        sourceUrl: "https://www.instagram.com/p/EXEMPLO/",
        title: "Clinica Exemplo",
      }),
    });
    expect(event.occurredAt.toISOString()).toBe("2026-12-14T13:44:31.000Z");
  });

  it("recebida sem CTWA: mensagem registrada, nenhum lead", () => {
    const result = parseStevoV1Webhook(message(), context);
    expect(result.classification).toBe("ignored_no_ctwa");
    expect(result.events[0]).toMatchObject({
      hasCtwa: false,
      ctwaClid: null,
      adId: null,
      message: { direction: "inbound", authorType: "contact", text: "Oi, quero saber mais" },
    });
  });

  it("ignores the ctwa flags without a clid (containsCtwaFlowsAutoLabel)", () => {
    const result = parseStevoV1Webhook(
      message({
        message: {
          extendedTextMessage: {
            text: "Oi",
            contextInfo: { externalAdReply: { containsCtwaFlowsAutoLabel: false } },
          },
        },
      }),
      context,
    );
    expect(result.classification).toBe("ignored_no_ctwa");
  });

  it("enviada com frase gatilho: equipe, contato e o Chat (nunca o numero da instancia)", () => {
    const result = parseStevoV1Webhook(
      message({
        info: {
          IsFromMe: true,
          Chat: `${LEAD}@s.whatsapp.net`,
          Sender: `${INSTANCE}@s.whatsapp.net`,
          PushName: "Atendente",
        },
        text: "Pagamento confirmado, obrigado!",
      }),
      context,
    );
    expect(result.classification).toBe("ignored_outbound");
    expect(result.events[0]).toMatchObject({
      contact: { phoneNumber: LEAD, name: null },
      message: {
        direction: "outbound",
        authorType: "organization_member",
        text: "Pagamento confirmado, obrigado!",
      },
      hasCtwa: false,
    });
  });

  it("SendMessage (enviada pela Stevo) e da equipe e nao duplica o Message do mesmo ID", () => {
    const info = { ID: "MSG-SENT", IsFromMe: true, Sender: `${INSTANCE}@s.whatsapp.net` };
    const base = message({ info, text: "Pagamento confirmado" });
    const parse = (payload: unknown) => parseStevoV1Webhook(payload, context);
    const sent = parse({ ...base, event: "SendMessage" });
    expect(sent.events[0]?.message).toMatchObject({
      direction: "outbound",
      authorType: "organization_member",
      text: "Pagamento confirmado",
    });
    expect(sent.events[0]?.contact.phoneNumber).toBe(LEAD);
    expect(sent.events[0]?.dedupeKey).toBe(parse(base).events[0]?.dedupeKey);
  });

  it("an outbound message never carries a CTWA entry", () => {
    const outbound = ctwaMessage();
    outbound.data.Info.IsFromMe = true;
    const result = parseStevoV1Webhook(outbound, context);
    expect(result.events[0]).toMatchObject({ hasCtwa: false, ctwaClid: null });
  });

  it("grupo ignorado: nenhum evento", () => {
    for (const payload of [
      message({ info: { IsGroup: true, Chat: "120363000000000001@g.us" } }),
      message({ info: { IsGroup: false, Chat: "120363000000000001@g.us" } }),
    ]) {
      const result = parseStevoV1Webhook(payload, context);
      expect(result.error).toBeNull();
      expect(result.events).toEqual([]);
      expect(result.classification).toBe("unsupported_event");
      expect(result.classificationReason).toBe(STEVO_GROUP_IGNORED_REASON);
    }
  });

  it("CTWA em imageMessage.contextInfo", () => {
    const result = parseStevoV1Webhook(
      message({
        info: { Type: "media", MediaType: "image" },
        text: "",
        message: {
          imageMessage: {
            caption: "Vi o anuncio",
            mimetype: "image/jpeg",
            contextInfo: adReply("clid-imagem"),
          },
        },
      }),
      context,
    );
    expect(result.events[0]).toMatchObject({
      hasCtwa: true,
      ctwaClid: "clid-imagem",
      message: { text: "Vi o anuncio" },
    });
  });

  it("reads the phone from SenderAlt when Chat arrives as @lid", () => {
    const result = parseStevoV1Webhook(
      message({
        info: {
          Chat: "123456789012345@lid",
          Sender: "123456789012345@lid",
          SenderAlt: `${LEAD}@s.whatsapp.net`,
        },
      }),
      context,
    );
    expect(result.events[0].contact.phoneNumber).toBe(LEAD);
  });

  it("um clique entra uma vez: repetir o anuncio e duplicata, outro clique e outra entrada", () => {
    const first = parseStevoV1Webhook(ctwaMessage("MSG-1", "clid-primeiro"), context);
    const again = parseStevoV1Webhook(ctwaMessage("MSG-2", "clid-primeiro"), context);
    const newClick = parseStevoV1Webhook(ctwaMessage("MSG-3", "clid-segundo"), context);
    const other = parseStevoV1Webhook(
      ctwaMessage("MSG-4", "clid-primeiro", "5511977776666"),
      context,
    );
    expect(again.events[0].dedupeKey).toBe(first.events[0].dedupeKey);
    expect(newClick.events[0].dedupeKey).not.toBe(first.events[0].dedupeKey);
    expect(other.events[0].dedupeKey).not.toBe(first.events[0].dedupeKey);
    // Plain messages keep their own key.
    const plainA = parseStevoV1Webhook(message({ info: { ID: "A" } }), context);
    const plainB = parseStevoV1Webhook(message({ info: { ID: "B" } }), context);
    expect(plainA.events[0].dedupeKey).not.toBe(plainB.events[0].dedupeKey);
  });

  it("label events are recorded without a message event", () => {
    const result = parseStevoV1Webhook(
      {
        event: "LabelAssociationChat",
        data: { JID: `${LEAD}@s.whatsapp.net`, LabelID: "3", Action: { labeled: true } },
      },
      context,
    );
    expect(result.error).toBeNull();
    expect(result.events).toEqual([]);
    expect(result.classificationReason).toBe(STEVO_LABEL_EVENT_REASON);
  });

  it("refuses without the bound instance number", () => {
    const result = parseStevoV1Webhook(ctwaMessage(), { organizationId: W });
    expect(result.classification).toBe("invalid_payload");
  });
});

describe("Stevo delivery: deduplicacao pelo x-stevo-event-id", () => {
  it("retries of the same event land on the same delivery and the token is never stored", () => {
    const body = Buffer.from(
      JSON.stringify({ ...ctwaMessage(), stevoHeaders: undefined, instanceToken: "segredo-ficticio" }),
    );
    const first = prepareStevoDelivery(body, { eventId: "evt-42", attempt: "1" });
    const retry = prepareStevoDelivery(body, { eventId: "evt-42", attempt: "3" });
    expect(first.identity.ingressKey).toBe("stevo:evt-42");
    expect(retry.identity.ingressKey).toBe(first.identity.ingressKey);
    expect(first.identity.identitySource).toBe("provider_event_id");
    const stored = JSON.parse(first.body.toString("utf8"));
    expect(stored.instanceToken).toBeUndefined();
    expect(stored.stevoHeaders).toMatchObject({ eventId: "evt-42", attempt: "1" });
    expect(first.body.toString("utf8")).not.toContain("segredo-ficticio");
    // The parser reads the event id kept next to the payload.
    expect(parseStevoV1Webhook(stored, context).externalDeliveryId).toBe("evt-42");
  });

  it("without the header, dedupes by the body (attempt does not change it)", () => {
    const body = Buffer.from(JSON.stringify(message()));
    const a = prepareStevoDelivery(body, { attempt: "1" });
    const b = prepareStevoDelivery(body, { attempt: "2" });
    expect(a.identity.identitySource).toBe("raw_body_sha256");
    expect(a.identity.ingressKey).toBe(b.identity.ingressKey);
  });
});

describe("Stevo: eventos de etiqueta (leitor tolerante)", () => {
  it.each([
    [{ JID: `${LEAD}@s.whatsapp.net`, LabelID: "3", Action: { labeled: true } }, true],
    [{ jid: `${LEAD}@s.whatsapp.net`, labelId: "3", action: { labeled: false } }, false],
    [{ JID: { User: LEAD, Server: "s.whatsapp.net" }, LabelID: 3, Action: { Labeled: true } }, true],
    [{ event: { JID: `${LEAD}@s.whatsapp.net`, LabelID: "3", Action: { labeled: true } } }, true],
    [{ chatJid: `${LEAD}@s.whatsapp.net`, label_id: "3", action: "remove" }, false],
  ])("reads %j", (data, labeled) => {
    expect(readStevoLabelAssociation(data)).toMatchObject({
      labelId: "3",
      labeled,
      phone: LEAD,
    });
  });

  it("le o formato documentado pela Stevo, inclusive com jid @lid", () => {
    const data = {
      jid: `${LEAD}@s.whatsapp.net`,
      remoteJid: `${LEAD}@s.whatsapp.net`,
      number: LEAD,
      lid: null,
      labelId: "7",
      timestamp: "2026-01-01T12:00:00Z",
      labeled: true,
    };
    expect(readStevoLabelAssociation(data)).toMatchObject({
      labelId: "7",
      labeled: true,
      phone: LEAD,
    });
    expect(
      readStevoLabelAssociation({ ...data, jid: "123456789012345@lid" })?.phone,
    ).toBe(LEAD);
    expect(
      readStevoLabelAssociation({ ...data, jid: "123-456@g.us" })?.phone,
    ).toBeNull();
  });

  it("group chats have no phone and unreadable events are null", () => {
    expect(
      readStevoLabelAssociation({ JID: "1203@g.us", LabelID: "3", Action: { labeled: true } })?.phone,
    ).toBeNull();
    expect(readStevoLabelAssociation({ LabelID: "3" })).toBeNull();
  });

  it("reads LabelEdit", () => {
    expect(
      readStevoLabelEdit({ LabelID: "3", Action: { name: "Pagou", deleted: false } }),
    ).toEqual({ labelId: "3", name: "Pagou", deleted: false });
  });
});

/** Prisma fake for StevoConversionService: label state + one channel. */
function conversionHarness(payload: unknown) {
  const labelStates = new Map<string, string[]>();
  const prisma: any = {
    inboundWebhookChannel: { findFirst: vi.fn(async () => ({ id: "ch_stevo" })) },
    stevoChatLabelState: {
      findUnique: vi.fn(async ({ where }: any) => {
        const ids = labelStates.get(where.workspaceId_connectionId_contactKey.contactKey);
        return ids ? { labelIds: ids } : null;
      }),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const key = where.workspaceId_connectionId_contactKey.contactKey;
        labelStates.set(key, labelStates.has(key) ? update.labelIds : create.labelIds);
      }),
    },
    inboundWebhookDelivery: {
      findFirst: vi.fn(async () => ({
        encryptedPayload: "x",
        payloadIv: "x",
        payloadTag: "x",
        encryptionKeyVersion: 1,
      })),
    },
    inboundWebhookConnection: {
      findFirst: vi.fn(async () => ({
        id: "conn_stevo",
        workspaceId: W,
        stevoServerUrl: "https://exemplo.stevo.chat",
        stevoApiKeyCiphertext: null,
        stevoApiKeyIv: null,
        stevoApiKeyTag: null,
        stevoApiKeyKeyVersion: null,
      })),
    },
  };
  prisma.$queryRaw = vi.fn(async () => []);
  prisma.$transaction = vi.fn(async (operation: any) => operation(prisma));
  const encryption: any = {
    decrypt: vi.fn(() => Buffer.from(JSON.stringify(payload), "utf8")),
  };
  const conversions: any = {
    evaluateChannelMessage: vi.fn(async () => ({ evaluated: true, eligibleExecutionId: null })),
    evaluateChannelLabels: vi.fn(async () => ({ evaluated: true, eligibleExecutionId: null })),
  };
  const stevoApi: any = { listLabels: vi.fn(async () => [{ id: "3", name: "Pagou" }]) };
  const service = new StevoConversionService(prisma, encryption, conversions, stevoApi);
  const delivery = {
    id: "delivery_1",
    workspaceId: W,
    connectionId: "conn_stevo",
    firstReceivedAt: new Date("2026-12-14T14:00:00.000Z"),
  };
  return { service, conversions, labelStates, delivery };
}

describe("StevoConversionService", () => {
  it("frase gatilho enviada pela equipe avalia as regras de frase como equipe", async () => {
    const payload = message({ info: { IsFromMe: true }, text: "Pagamento confirmado" });
    const h = conversionHarness(payload);
    await h.service.observeDelivery(h.delivery, parseStevoV1Webhook(payload, context));
    expect(h.conversions.evaluateChannelMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "stevo",
        channelId: "ch_stevo",
        phone: LEAD,
        messageText: "Pagamento confirmado",
        authorType: "organization_member",
      }),
    );
  });

  it("a CTWA entry only creates the lead (no lead phrase), a plain lead message evaluates as contact", async () => {
    const entry = conversionHarness(ctwaMessage());
    await entry.service.observeDelivery(entry.delivery, parseStevoV1Webhook(ctwaMessage(), context));
    expect(entry.conversions.evaluateChannelMessage).not.toHaveBeenCalled();

    const plain = conversionHarness(message());
    await plain.service.observeDelivery(plain.delivery, parseStevoV1Webhook(message(), context));
    expect(plain.conversions.evaluateChannelMessage).toHaveBeenCalledWith(
      expect.objectContaining({ authorType: "contact" }),
    );
  });

  it("etiqueta nova dispara as regras uma vez; repetir ou remover nao dispara", async () => {
    const applied = {
      event: "LabelAssociationChat",
      stevoHeaders: { eventId: "evt-label-1" },
      data: { JID: `${LEAD}@s.whatsapp.net`, LabelID: "3", Action: { labeled: true } },
    };
    const h = conversionHarness(applied);
    const parsed = parseStevoV1Webhook(applied, context);
    expect(await h.service.observeDelivery(h.delivery, parsed)).toMatchObject({ label: "applied" });
    expect(h.conversions.evaluateChannelLabels).toHaveBeenCalledTimes(1);
    expect(h.conversions.evaluateChannelLabels).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "stevo",
        newLabelIds: ["3"],
        contactKey: LEAD,
        externalEventId: "evt-label-1",
      }),
    );
    expect(h.labelStates.get(LEAD)).toEqual(["3"]);

    // Same label again: not new, no evaluation.
    await h.service.observeDelivery(h.delivery, parsed);
    expect(h.conversions.evaluateChannelLabels).toHaveBeenCalledTimes(1);
  });

  it("um relogio adiantado nunca passa da hora de chegada (nao fura a ativacao)", async () => {
    const payload = message({
      info: { IsFromMe: true, Timestamp: "2099-01-01T00:00:00Z" },
      text: "Pagamento confirmado",
    });
    const h = conversionHarness(payload);
    await h.service.observeDelivery(h.delivery, parseStevoV1Webhook(payload, context));
    const call = h.conversions.evaluateChannelMessage.mock.calls[0]?.[0];
    expect(call.occurredAt.getTime()).toBeLessThanOrEqual(
      h.delivery.firstReceivedAt.getTime(),
    );
  });

  it("falha ao avaliar a etiqueta sobe e a etiqueta continua nova na proxima tentativa", async () => {
    const applied = {
      event: "LabelAssociationChat",
      data: { JID: `${LEAD}@s.whatsapp.net`, LabelID: "3", Action: { labeled: true } },
    };
    const h = conversionHarness(applied);
    h.conversions.evaluateChannelLabels.mockRejectedValueOnce(new Error("stevo_transport"));
    const parsed = parseStevoV1Webhook(applied, context);
    await expect(h.service.observeDelivery(h.delivery, parsed)).rejects.toThrow();
    expect(h.labelStates.has(LEAD)).toBe(false);
    await h.service.observeDelivery(h.delivery, parsed);
    expect(h.conversions.evaluateChannelLabels).toHaveBeenCalledTimes(2);
  });

  it("removing a label updates the state without firing", async () => {
    const removed = {
      event: "LabelAssociationChat",
      data: { JID: `${LEAD}@s.whatsapp.net`, LabelID: "3", Action: { labeled: false } },
    };
    const h = conversionHarness(removed);
    h.labelStates.set(LEAD, ["3", "5"]);
    expect(
      await h.service.observeDelivery(h.delivery, parseStevoV1Webhook(removed, context)),
    ).toMatchObject({ label: "removed" });
    expect(h.conversions.evaluateChannelLabels).not.toHaveBeenCalled();
    expect(h.labelStates.get(LEAD)).toEqual(["5"]);
  });
});
