import { createHash } from "node:crypto";
import { boundedString } from "../inbound-webhook-delivery-identity";
import {
  buildInboundWebhookEventDedupeKey,
  type InboundWebhookDeliveryNormalizedSummary,
  type InboundWebhookEventClassification,
  type InboundWebhookEventNormalizedSummary,
  type InboundWebhookParser,
  type InboundWebhookParserContext,
  type InboundWebhookParserResult,
  type ParsedInboundWebhookAd,
  type ParsedInboundWebhookEvent,
} from "../inbound-webhook-parser";
import { normalizePhoneIdentity } from "../../../common/phone/phone-identity";

/**
 * Stevo v1 (Evolution GO / whatsmeow). Envelope do webhook:
 *   { event, data, instanceId, instanceName, instanceToken, serverUrl }
 * A plataforma guarda junto, em `stevoHeaders`, os headers x-stevo-event-id,
 * x-stevo-attempt e x-stevo-timestamp (o instanceToken e removido antes).
 *
 * Evento `Message` (recebida, ou enviada de outro aparelho do numero) e
 * `SendMessage` (enviada pela propria Stevo: painel, CRM ou API), nunca grupo.
 * Os dois trazem o mesmo data.Info.ID, entao a mesma mensagem nao duplica:
 *   data.Info.{IsFromMe, IsGroup, Chat, Sender, SenderAlt, RecipientAlt,
 *              PushName, ID, Timestamp}
 *   data.text | data.Message.<tipo>.{text|caption}
 *   data.Message.<tipo>.contextInfo.externalAdReply.{ctwaClid, sourceID,
 *              sourceURL, sourceApp, sourceType, title, body, ...}
 * O externalAdReply e procurado em QUALQUER contextInfo de data.Message.
 *
 * Um clique vira entrada de anuncio uma unica vez: a chave da entrada CTWA e
 * contato + ctwaClid (nao a mensagem), entao as repeticoes do mesmo clique (o
 * lead responde "Sim" ainda com o anuncio) viram duplicata.
 *
 * Etiquetas (LabelAssociationChat/LabelEdit) e outros eventos nao sao
 * mensagens: o leitor nao cria evento para eles (o StevoConversionService le
 * as etiquetas do mesmo payload guardado).
 */
export const STEVO_V1_PROVIDER = "stevo";
export const STEVO_V1_PARSER_VERSION = "v1";
/** Chave onde a ingestao guarda os headers x-stevo-* junto do payload. */
export const STEVO_HEADERS_KEY = "stevoHeaders";

export const STEVO_GROUP_IGNORED_REASON = "stevo_group_ignored";
export const STEVO_NOT_MESSAGE_REASON = "stevo_event_not_message";
export const STEVO_LABEL_EVENT_REASON = "stevo_label_event";

const invalidPayloadError = {
  code: "stevo_v1_invalid_payload",
  message: "Inbound webhook payload failed validation",
} as const;

const CONTACT_NAME_MAXIMUM_LENGTH = 120;
const MAX_AD_REPLY_DEPTH = 6;

export type StevoEnvelope = {
  event: string;
  data: Record<string, unknown> | null;
  instanceId: string | null;
  instanceName: string | null;
  headers: {
    eventId: string | null;
    attempt: string | null;
    timestamp: string | null;
  };
};

export type ParsedStevoMessage = {
  messageId: string;
  fromMe: boolean;
  isGroup: boolean;
  /** Telefone do contato (nunca o numero da instancia). Null = so @lid. */
  contactPhone: string | null;
  contactName: string | null;
  text: string | null;
  messageType: string | null;
  occurredAt: Date | null;
  externalAdReply: Record<string, unknown> | null;
  ctwaClid: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstText(
  source: Record<string, unknown> | null | undefined,
  keys: readonly string[],
  maximumLength = 16_384,
): string | null {
  if (!source) return null;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed && trimmed.length <= maximumLength) return trimmed;
    }
  }
  return null;
}

function booleanField(
  source: Record<string, unknown> | null,
  keys: readonly string[],
): boolean | null {
  if (!source) return null;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return null;
}

export function readStevoEnvelope(payload: unknown): StevoEnvelope | null {
  const body = asRecord(payload);
  if (!body) return null;
  const event = boundedString(body.event ?? body.Event ?? body.type, 120);
  if (!event) return null;
  const headers = asRecord(body[STEVO_HEADERS_KEY]);
  return {
    event,
    data: asRecord(body.data),
    instanceId: boundedString(body.instanceId, 255),
    instanceName: boundedString(body.instanceName, 255),
    headers: {
      eventId: boundedString(headers?.eventId, 255),
      attempt: boundedString(headers?.attempt, 32),
      timestamp: boundedString(headers?.timestamp, 64),
    },
  };
}

export function isStevoMessageEvent(event: string): boolean {
  return event.toLowerCase() === "message" || isStevoSentEvent(event);
}

/** Grupo SEND_MESSAGE: a instancia enviou a mensagem (sempre da equipe). */
export function isStevoSentEvent(event: string): boolean {
  return event.toLowerCase() === "sendmessage";
}

export function isStevoLabelEvent(event: string): boolean {
  const normalized = event.toLowerCase();
  return (
    normalized === "labelassociationchat" ||
    normalized === "labeledit" ||
    normalized === "label"
  );
}

/** JID como texto: "5511...@s.whatsapp.net" ou {User, Server}. */
export function stevoJid(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed && trimmed.length <= 255 ? trimmed : null;
  }
  const jid = asRecord(value);
  if (!jid) return null;
  const user = firstText(jid, ["User", "user"], 120);
  const server = firstText(jid, ["Server", "server"], 120);
  return user && server ? `${user}@${server}` : null;
}

/** Telefone de um JID de usuario (@s.whatsapp.net); @lid/@g.us nao servem. */
export function stevoJidPhone(value: unknown): string | null {
  const jid = stevoJid(value);
  if (!jid) return null;
  const [userPart, server] = jid.split("@", 2);
  if (!server || !/^(s\.whatsapp\.net|c\.us)$/iu.test(server)) return null;
  // "5511999999999:12" = numero + aparelho.
  const user = userPart.split(":", 1)[0];
  return normalizePhoneIdentity(user) ?? null;
}

export function isStevoGroupJid(value: unknown): boolean {
  const jid = stevoJid(value);
  return !!jid && /@(g\.us|broadcast|newsletter)$/iu.test(jid);
}

/** Primeiro externalAdReply em qualquer contextInfo de data.Message. */
export function findStevoExternalAdReply(
  message: unknown,
): Record<string, unknown> | null {
  const visit = (
    node: unknown,
    depth: number,
  ): Record<string, unknown> | null => {
    const record = asRecord(node);
    if (!record || depth > MAX_AD_REPLY_DEPTH) return null;
    const contextInfo = asRecord(record.contextInfo ?? record.ContextInfo);
    const direct = asRecord(
      contextInfo?.externalAdReply ?? contextInfo?.ExternalAdReply,
    );
    if (direct) return direct;
    for (const [key, value] of Object.entries(record)) {
      if (key === "contextInfo" || key === "ContextInfo") continue;
      const found = visit(value, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return visit(message, 0);
}

function messageText(
  data: Record<string, unknown>,
  message: Record<string, unknown> | null,
): string | null {
  const direct = firstText(data, ["text", "Text", "body"]);
  if (direct) return direct;
  if (!message) return null;
  const conversation = firstText(message, ["conversation"]);
  if (conversation) return conversation;
  for (const value of Object.values(message)) {
    const node = asRecord(value);
    const found = firstText(node, ["text", "caption", "selectedDisplayText"]);
    if (found) return found;
  }
  return null;
}

function messageType(
  info: Record<string, unknown> | null,
  message: Record<string, unknown> | null,
): string | null {
  const declared = firstText(info, ["Type", "type", "MediaType"], 60);
  if (declared) return declared;
  if (!message) return null;
  const key = Object.keys(message).find(
    (candidate) =>
      candidate !== "messageContextInfo" && asRecord(message[candidate]),
  );
  return key ? key.slice(0, 60) : null;
}

function contactDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value
    .replace(/[\u0000-\u001f\u007f-\u009f]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!name || name.length > CONTACT_NAME_MAXIMUM_LENGTH) return null;
  if (!/\p{L}/u.test(name)) return null;
  return name;
}

function parseTimestamp(value: unknown): Date | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const date = new Date(value < 1e12 ? value * 1_000 : value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value.trim());
  return Number.isFinite(date.getTime()) && date.getFullYear() > 2000
    ? date
    : null;
}

/** Leitura da mensagem; null quando faltam ID ou o bloco Info. */
export function readStevoMessage(
  data: Record<string, unknown> | null,
  sentByInstance = false,
): ParsedStevoMessage | null {
  if (!data) return null;
  const info = asRecord(data.Info ?? data.info);
  if (!info) return null;
  const messageId = boundedString(info.ID ?? info.Id ?? info.id, 255);
  if (!messageId) return null;
  const fromMe =
    sentByInstance ||
    (booleanField(info, ["IsFromMe", "isFromMe", "fromMe"]) ?? false);
  const isGroup =
    booleanField(info, ["IsGroup", "isGroup"]) === true ||
    isStevoGroupJid(info.Chat ?? info.chat);
  const message = asRecord(data.Message ?? data.message);
  // Recebida: o contato e quem escreveu (Chat/Sender, ou o telefone em
  // SenderAlt quando o Chat chega como @lid). Enviada: o contato e o Chat
  // (ou RecipientAlt); o Sender e o proprio numero da instancia.
  const candidates = fromMe
    ? [info.Chat, info.RecipientAlt, info.chat]
    : [info.Chat, info.Sender, info.SenderAlt, info.chat, info.sender];
  let contactPhone: string | null = null;
  for (const candidate of candidates) {
    contactPhone = stevoJidPhone(candidate);
    if (contactPhone) break;
  }
  const externalAdReply = findStevoExternalAdReply(message);
  const ctwaClid = boundedString(
    externalAdReply?.ctwaClid ?? externalAdReply?.ctwa_clid,
    2_048,
  );
  return {
    messageId,
    fromMe,
    isGroup,
    contactPhone,
    contactName: fromMe ? null : contactDisplayName(info.PushName),
    text: messageText(data, message),
    messageType: messageType(info, message),
    occurredAt: parseTimestamp(info.Timestamp ?? info.timestamp),
    externalAdReply,
    ctwaClid,
  };
}

function adFromReply(
  reply: Record<string, unknown> | null,
): ParsedInboundWebhookAd | null {
  if (!reply) return null;
  return {
    sourceUrl: firstText(reply, ["sourceURL", "sourceUrl", "source_url"], 2_048),
    description: firstText(reply, ["body"], 2_048),
    title: firstText(reply, ["title"], 512),
    thumbnailUrl: firstText(reply, ["thumbnailURL", "thumbnailUrl"], 2_048),
    mediaUrl: firstText(reply, ["mediaURL", "mediaUrl"], 2_048),
    sourceType: firstText(reply, ["sourceType", "source_type"], 120),
  };
}

function adSourceId(reply: Record<string, unknown> | null): string | null {
  const value = reply?.sourceID ?? reply?.sourceId ?? reply?.source_id;
  const id =
    typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : boundedString(value, 255);
  return id && !/\s/u.test(id) ? id : null;
}

function summary(input: {
  providerEventType: string | null;
  externalDeliveryId: string | null;
  classification: InboundWebhookEventClassification;
  classificationReason: string;
  eventCount: number;
}): InboundWebhookDeliveryNormalizedSummary {
  return {
    provider: STEVO_V1_PROVIDER,
    parserVersion: STEVO_V1_PARSER_VERSION,
    ...input,
  };
}

function resultWithoutEvents(input: {
  providerEventType: string | null;
  externalDeliveryId: string | null;
  classification: InboundWebhookEventClassification;
  classificationReason: string;
}): InboundWebhookParserResult {
  const invalid = input.classification === "invalid_payload";
  return {
    provider: STEVO_V1_PROVIDER,
    parserVersion: STEVO_V1_PARSER_VERSION,
    ...input,
    events: [],
    normalizedSummary: summary({ ...input, eventCount: 0 }),
    error: invalid ? { ...invalidPayloadError } : null,
  };
}

function invalidResult(reason: string): InboundWebhookParserResult {
  return resultWithoutEvents({
    providerEventType: null,
    externalDeliveryId: null,
    classification: "invalid_payload",
    classificationReason: reason,
  });
}

function parsePayload(
  payload: unknown,
  context: InboundWebhookParserContext | undefined,
): InboundWebhookParserResult {
  const organizationId = boundedString(context?.organizationId, 255);
  if (!organizationId) return invalidResult("organization_context_missing");
  // Bound by the connection (validated with /instance/profile), never read
  // from the provider JSON.
  const connectedPhone = boundedString(context?.connectedPhone, 256);
  if (!connectedPhone) return invalidResult("connected_phone_context_missing");

  const envelope = readStevoEnvelope(payload);
  if (!envelope) return invalidResult("payload_envelope_unsupported");

  if (!isStevoMessageEvent(envelope.event)) {
    return resultWithoutEvents({
      providerEventType: envelope.event,
      externalDeliveryId: envelope.headers.eventId,
      classification: "unsupported_event",
      classificationReason: isStevoLabelEvent(envelope.event)
        ? STEVO_LABEL_EVENT_REASON
        : STEVO_NOT_MESSAGE_REASON,
    });
  }

  const message = readStevoMessage(
    envelope.data,
    isStevoSentEvent(envelope.event),
  );
  if (!message) return invalidResult("payload_validation_failed");
  const externalDeliveryId = envelope.headers.eventId ?? message.messageId;

  if (message.isGroup) {
    return resultWithoutEvents({
      providerEventType: envelope.event,
      externalDeliveryId,
      classification: "unsupported_event",
      classificationReason: STEVO_GROUP_IGNORED_REASON,
    });
  }
  if (!message.contactPhone) {
    // Only a @lid identity: no phone, so nothing can be attributed.
    return resultWithoutEvents({
      providerEventType: envelope.event,
      externalDeliveryId,
      classification: "unsupported_event",
      classificationReason: "stevo_contact_phone_missing",
    });
  }

  const receivedAt =
    context?.receivedAt instanceof Date &&
    Number.isFinite(context.receivedAt.getTime())
      ? context.receivedAt
      : new Date();
  const occurredAt =
    message.occurredAt && message.occurredAt <= receivedAt
      ? message.occurredAt
      : receivedAt;
  const inbound = !message.fromMe;
  const hasCtwa = inbound && message.ctwaClid !== null;
  const classification: InboundWebhookEventClassification = !inbound
    ? "ignored_outbound"
    : hasCtwa
      ? "eligible_route_unresolved"
      : "ignored_no_ctwa";
  const classificationReason = !inbound
    ? "message_from_me"
    : hasCtwa
      ? "route_resolution_pending"
      : "ctwa_missing";
  const adId = hasCtwa ? adSourceId(message.externalAdReply) : null;
  const ctwaEntryIdentityHash =
    hasCtwa && message.ctwaClid
      ? createHash("sha256").update(message.ctwaClid, "utf8").digest("hex")
      : undefined;
  const authorType = inbound ? "contact" : "organization_member";
  const direction = inbound ? "inbound" : "outbound";
  const normalizedSummary: InboundWebhookEventNormalizedSummary = {
    provider: STEVO_V1_PROVIDER,
    providerEventType: envelope.event,
    externalEventId: message.messageId,
    externalMessageId: message.messageId,
    organizationId,
    providerChannelId: connectedPhone,
    connectedPhoneSuffix: connectedPhone.slice(-4),
    occurredAt: occurredAt.toISOString(),
    adId,
    hasCtwa,
    ...(ctwaEntryIdentityHash ? { ctwaEntryIdentityHash } : {}),
    messageDirection: direction,
    messageAuthorType: authorType,
    messageType: message.messageType,
    classification,
    classificationReason,
  };
  const event: ParsedInboundWebhookEvent = {
    provider: STEVO_V1_PROVIDER,
    providerEventType: envelope.event,
    externalEventId: message.messageId,
    externalMessageId: message.messageId,
    // CTWA entry: one per contact AND click (the lead's next messages repeat
    // the same ad reply); every other message by its own WhatsApp id. A new
    // click is a new entry, so a contact tested in observation still enters
    // after the activation; one LeadSubmitted per lead is guarded on sending.
    dedupeKey: buildInboundWebhookEventDedupeKey({
      provider: STEVO_V1_PROVIDER,
      organizationId,
      providerChannelId: connectedPhone,
      externalMessageId: hasCtwa
        ? `ctwa-contact:${message.contactPhone}:${ctwaEntryIdentityHash}`
        : message.messageId,
    }),
    organizationId,
    occurredAt,
    channel: {
      providerChannelId: connectedPhone,
      connectedPhone,
      name: null,
    },
    contact: {
      externalContactId: message.contactPhone,
      phoneNumber: message.contactPhone,
      name: message.contactName,
    },
    message: {
      direction,
      authorType,
      messageType: message.messageType,
      text: message.text,
      isPrivate: false,
    },
    adId,
    ad: hasCtwa ? adFromReply(message.externalAdReply) : null,
    ctwaClid: hasCtwa ? message.ctwaClid : null,
    hasCtwa,
    classification,
    classificationReason,
    normalizedSummary,
  };

  return {
    provider: STEVO_V1_PROVIDER,
    parserVersion: STEVO_V1_PARSER_VERSION,
    providerEventType: envelope.event,
    externalDeliveryId,
    classification,
    classificationReason,
    events: [event],
    normalizedSummary: summary({
      providerEventType: envelope.event,
      externalDeliveryId,
      classification,
      classificationReason,
      eventCount: 1,
    }),
    error: null,
  };
}

export function parseStevoV1Webhook(
  payload: unknown,
  context?: InboundWebhookParserContext,
): InboundWebhookParserResult {
  try {
    return parsePayload(payload, context);
  } catch {
    return invalidResult("payload_validation_failed");
  }
}

export class StevoV1Parser implements InboundWebhookParser {
  readonly provider = STEVO_V1_PROVIDER;
  readonly parserVersion = STEVO_V1_PARSER_VERSION;

  parse(
    payload: unknown,
    context?: InboundWebhookParserContext,
  ): InboundWebhookParserResult {
    return parseStevoV1Webhook(payload, context);
  }
}
