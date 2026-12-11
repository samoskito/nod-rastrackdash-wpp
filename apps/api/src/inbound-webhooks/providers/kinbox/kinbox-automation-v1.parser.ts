import { createHash } from "node:crypto";
import {
  conversionEventCarriesValue,
  conversionEventDedupeMode,
  conversionEventNameSchema,
  conversionEventRequiresValue,
} from "@wpptrack/shared";
import { boundedString } from "../inbound-webhook-delivery-identity";
import {
  readWebhookValueSource,
  webhookPhone,
  webhookReceivedValue,
  type ParsedWebhookRuleAutomation,
} from "../webhook/webhook-automation-v1.parser";

/**
 * Kinbox `automation-v1` (porte do SaaS, no modelo do Webhook / n8n desta
 * edicao): uma automacao do Kinbox chama a URL de UMA regra
 * (uma URL por regra; o Kinbox nao assina, o segredo vai na URL). O evento
 * vem da regra; o payload so identifica o lead e, nos eventos com valor,
 * pode trazer o valor.
 *
 * Contrato lido das chamadas reais que o Kinbox fazia ao n8n do cliente
 * (10/2026; exemplos ficticios em apps/api/test/fixtures/kinbox/). Corpo:
 * o objeto puro do Kinbox ou embrulhado como item do n8n
 * (`[ { headers, body } ]`, `{ body }` ou `{ json }`). Campos (texto, salvo
 * `value`): event_name, email, phone ("55" + DDD + numero), external_id,
 * lead_id, firstName, lastName, fbc, fbp, utm_*, source_id, gclid, headline,
 * body, media_type, image_url, source_url, ctwa_clid, cep, cidade, uf. A
 * compra traz tambem `currency` ("BRL") e `value` (numero em reais: 2000 =
 * R$ 2.000,00, nunca centavos).
 *
 * Lido aqui: `phone` (obrigatorio; digitos com DDI como vieram, a
 * equivalencia 55/9o digito fica no resolvedor de lead), `lead_id` /
 * `external_id` (identidade do lead no Kinbox), `event_name` (texto livre do
 * cliente: so para conferencia, nunca escolhe o evento), `value`/`currency`
 * e se `ctwa_clid` veio preenchido. Nome, e-mail, fbc/fbp, UTMs e endereco
 * nao sao lidos: o envio business_messaging usa o telefone e o nome do lead
 * ja rastreado (mesmo construtor CAPI das outras integracoes).
 *
 * Idempotencia (externalExecutionKey; a chave de entrada ainda inclui a URL
 * da regra): lead + regra. Eventos "uma vez por lead" (Lead qualificado...)
 * usam so o lead; os demais (Compra...) usam lead + janela de 24h da
 * chegada, entao um reenvio do Kinbox nunca envia duas vezes e a janela de
 * 24h da compra (dedupe de negocio) continua valendo entre janelas.
 */
export const KINBOX_AUTOMATION_V1_SCHEMA = "wpptrack.kinbox.automation.v1";
export const KINBOX_AUTOMATION_V1_PARSER_VERSION = "automation-v1";
export const KINBOX_AUTOMATION_V1_INVALID =
  "kinbox_automation_v1_invalid_payload" as const;
export const KINBOX_PHONE_MISSING = "kinbox_phone_missing" as const;
/** "Usar o valor recebido" sem valor valido e sem valor fixo na regra. */
export const KINBOX_VALUE_MISSING = "kinbox_value_missing" as const;

const DAY_MS = 24 * 60 * 60 * 1_000;

/** Uma chamada do Kinbox lida para UMA regra (mesmo modelo do Webhook / n8n). */
export type KinboxForRuleParseResult =
  | { ok: true; value: ParsedWebhookRuleAutomation }
  | {
      ok: false;
      errorCode:
        | typeof KINBOX_AUTOMATION_V1_INVALID
        | typeof KINBOX_PHONE_MISSING
        | typeof KINBOX_VALUE_MISSING;
    };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The Kinbox body carries `phone`; any wrapper is unwrapped down to it. */
function looksLikeKinboxBody(record: Record<string, unknown>): boolean {
  return "phone" in record || "lead_id" in record || "external_id" in record;
}

/**
 * Raw Kinbox body, or the same body wrapped like an n8n item:
 * `[ { headers, body } ]`, `[ { json } ]`, `{ body }`, `{ json }` or a
 * one-item list of the raw body.
 */
export function unwrapKinboxBody(
  payload: unknown,
): Record<string, unknown> | null {
  let current: unknown = payload;
  for (let depth = 0; depth < 3; depth += 1) {
    if (Array.isArray(current)) {
      if (current.length !== 1) return null;
      current = current[0];
      continue;
    }
    const record = asRecord(current);
    if (!record) return null;
    if (looksLikeKinboxBody(record)) return record;
    const inner = asRecord(record.body) ?? asRecord(record.json);
    if (!inner) return null;
    current = inner;
  }
  const record = asRecord(current);
  return record && looksLikeKinboxBody(record) ? record : null;
}

/** Text field: strings (trimmed, empty = null) and finite integers. */
function text(value: unknown, max: number): string | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value)
      ? boundedString(String(value), max)
      : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? boundedString(trimmed, max) : null;
}

function digest(parts: readonly string[]): string {
  return createHash("sha256")
    .update(JSON.stringify([KINBOX_AUTOMATION_V1_SCHEMA, ...parts]), "utf8")
    .digest("hex");
}

/**
 * Le uma chamada do Kinbox para a sua regra (ingestao, reavaliacao e conferencia
 * da producao passam por aqui, entao sempre concordam). `receivedAt` precisa
 * ser a PRIMEIRA chegada da entrega, para a chave ficar estavel. O valor segue
 * a origem da regra (`webhookValueSource`): "received" usa o `value` valido do
 * corpo (o valor fixo da regra e a reserva), "fixed" nunca usa o do corpo.
 * Evento com valor obrigatorio, sem valor valido e sem valor fixo na regra,
 * recusa a chamada com motivo claro no recibo.
 */
export function parseKinboxForRule(
  payload: unknown,
  receivedAt: Date,
  rule: {
    eventName: string;
    defaultValueCents: number | null;
    defaultItems?: unknown;
  },
): KinboxForRuleParseResult {
  try {
    const eventName = conversionEventNameSchema.parse(rule.eventName);
    const body = unwrapKinboxBody(payload);
    if (!body) return { ok: false, errorCode: KINBOX_AUTOMATION_V1_INVALID };
    const phone = webhookPhone(body.phone);
    if (!phone) return { ok: false, errorCode: KINBOX_PHONE_MISSING };
    const leadId = text(body.lead_id, 120);
    const externalId = text(body.external_id, 120);
    const leadRef = leadId
      ? `lead:${leadId}`
      : externalId
        ? `external:${externalId}`
        : `phone:${phone}`;

    const receivedValue = webhookReceivedValue(body.value, body.currency);
    const source = readWebhookValueSource(rule.defaultItems);
    const observed =
      conversionEventCarriesValue(eventName) &&
      source === "received" &&
      receivedValue.status === "valid"
        ? {
            valueCents: receivedValue.valueCents,
            currency: receivedValue.currency,
          }
        : { valueCents: null, currency: null };
    if (
      conversionEventRequiresValue(eventName) &&
      observed.valueCents === null &&
      !rule.defaultValueCents
    ) {
      return { ok: false, errorCode: KINBOX_VALUE_MISSING };
    }

    const now = Date.now();
    const arrival = Number.isFinite(receivedAt.getTime())
      ? Math.min(receivedAt.getTime(), now)
      : now;
    // Evento "uma vez por lead": so o lead; os demais: lead + janela de 24h.
    const window =
      conversionEventDedupeMode(eventName) === "lifetime"
        ? "lifetime"
        : `day:${Math.floor(arrival / DAY_MS)}`;

    return {
      ok: true,
      value: {
        provider: "kinbox",
        automation: "crm_automation",
        eventName,
        phone,
        phoneCandidates: [phone],
        phoneNumberId: null,
        // O lead + a janela identificam a ocorrencia (como o message_id).
        hasMessageId: true,
        receivedValue,
        ...observed,
        occurredAt: new Date(arrival),
        fingerprint: null,
        externalExecutionKey: `kinbox-automation:${digest([leadRef, window])}`,
        kinbox: {
          clientEventName: text(body.event_name, 120),
          hasCtwa: text(body.ctwa_clid, 2_048) !== null,
        },
      },
    };
  } catch {
    return { ok: false, errorCode: KINBOX_AUTOMATION_V1_INVALID };
  }
}
