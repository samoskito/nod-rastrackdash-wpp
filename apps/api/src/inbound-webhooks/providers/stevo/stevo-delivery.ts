import {
  boundedString,
  rawBodyDeliveryIdentity,
  type InboundWebhookDeliveryIdentity,
} from "../inbound-webhook-delivery-identity";
import { STEVO_HEADERS_KEY } from "./stevo-v1.parser";

export type StevoDeliveryHeaders = {
  eventId?: unknown;
  attempt?: unknown;
  timestamp?: unknown;
};

/** Credentials the Stevo envelope carries; never stored. */
const STRIPPED_KEYS = ["instanceToken", "apikey", "apiKey", "token"] as const;

/**
 * Prepares a Stevo delivery before it is stored:
 *  - removes the instance token of the envelope (a credential);
 *  - dedupes by `x-stevo-event-id` (a retry of the same event, attempt 2..5,
 *    lands on the same delivery); without it, by the sanitized body hash;
 *  - keeps the x-stevo-* headers next to the payload (`stevoHeaders`), so the
 *    received event shows them and the parser reads the event id.
 */
export function prepareStevoDelivery(
  rawBody: Buffer,
  headers: StevoDeliveryHeaders,
): { body: Buffer; identity: InboundWebhookDeliveryIdentity } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return { body: rawBody, identity: rawBodyDeliveryIdentity(rawBody) };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { body: rawBody, identity: rawBodyDeliveryIdentity(rawBody) };
  }
  const envelope = { ...(parsed as Record<string, unknown>) };
  for (const key of STRIPPED_KEYS) delete envelope[key];
  delete envelope[STEVO_HEADERS_KEY];
  const sanitized = Buffer.from(JSON.stringify(envelope), "utf8");
  const eventType = boundedString(envelope.event, 120);
  const eventId = boundedString(headers.eventId, 255);
  const identity: InboundWebhookDeliveryIdentity = eventId
    ? {
        ingressKey: `stevo:${eventId}`,
        externalDeliveryId: eventId,
        providerEventType: eventType,
        identitySource: "provider_event_id",
      }
    : rawBodyDeliveryIdentity(sanitized, eventType);
  const stevoHeaders = {
    eventId,
    attempt: boundedString(headers.attempt, 32),
    timestamp: boundedString(headers.timestamp, 64),
  };
  return {
    body: Buffer.from(
      JSON.stringify({ ...envelope, [STEVO_HEADERS_KEY]: stevoHeaders }),
      "utf8",
    ),
    identity,
  };
}
