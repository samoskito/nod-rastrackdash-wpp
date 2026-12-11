import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  KINBOX_AUTOMATION_V1_INVALID,
  KINBOX_PHONE_MISSING,
  KINBOX_VALUE_MISSING,
  parseKinboxForRule,
  unwrapKinboxBody,
} from "../src/inbound-webhooks/providers/kinbox/kinbox-automation-v1.parser";
import {
  readWebhookValueSource,
  webhookReceivedValue,
} from "../src/inbound-webhooks/providers/webhook/webhook-automation-v1.parser";

/** Fictitious fixtures (same shape as the real Kinbox calls). */
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(resolve(__dirname, "fixtures/kinbox", name), "utf8"),
  ) as Record<string, unknown>;
const qualified = fixture("qualified-lead.synthetic.json");
const purchase = fixture("purchase.synthetic.json");
const receivedAt = new Date("2026-10-20T15:00:00.000Z");

const qualifiedRule = {
  eventName: "QualifiedLead",
  defaultValueCents: null,
  defaultItems: { webhookValueSource: "received" as const },
};
const purchaseRule = (
  source: "received" | "fixed",
  defaultValueCents: number | null,
) => ({
  eventName: "Purchase",
  defaultValueCents,
  defaultItems: { webhookValueSource: source },
});

function key(body: unknown, at: Date, rule = purchaseRule("received", null)) {
  const parsed = parseKinboxForRule(body, at, rule);
  if (!parsed.ok) throw new Error("fixture");
  return parsed.value.externalExecutionKey;
}

describe("Kinbox automation-v1 parser", () => {
  it("reads the raw body: phone, client event_name (informative), no value on a lead event", () => {
    const parsed = parseKinboxForRule(qualified, receivedAt, qualifiedRule);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toMatchObject({
      provider: "kinbox",
      automation: "crm_automation",
      eventName: "QualifiedLead",
      phone: "5511900000001",
      phoneCandidates: ["5511900000001"],
      phoneNumberId: null,
      hasMessageId: true,
      fingerprint: null,
      receivedValue: { status: "missing" },
      occurredAt: receivedAt,
      kinbox: { clientEventName: "EnvioProposta", hasCtwa: false },
    });
    expect(parsed.value.externalExecutionKey).toMatch(
      /^kinbox-automation:[0-9a-f]{64}$/u,
    );
  });

  it("accepts the body wrapped like an n8n item", () => {
    const direct = parseKinboxForRule(
      purchase,
      receivedAt,
      purchaseRule("received", null),
    );
    for (const wrapped of [
      [{ headers: { "content-type": "application/json" }, body: purchase }],
      { body: purchase },
      [{ json: purchase }],
      [purchase],
    ]) {
      expect(
        parseKinboxForRule(wrapped, receivedAt, purchaseRule("received", null)),
      ).toEqual(direct);
    }
    expect(unwrapKinboxBody([purchase, purchase])).toBeNull();
    expect(unwrapKinboxBody({ hello: "world" })).toBeNull();
  });

  it("purchase value is in reais (2000 = R$ 2.000,00) with its currency", () => {
    const parsed = parseKinboxForRule(
      purchase,
      receivedAt,
      purchaseRule("received", null),
    );
    expect(parsed.ok && parsed.value.receivedValue).toEqual({
      status: "valid",
      valueCents: 200000,
      currency: "BRL",
    });
    expect(webhookReceivedValue("1500,50", "")).toEqual({
      status: "valid",
      valueCents: 150050,
      currency: null,
    });
    for (const invalid of [0, -5, "2.000,00", "abc", Number.NaN, {}, true]) {
      expect(webhookReceivedValue(invalid, "BRL").status).toBe("invalid");
    }
  });

  it("refuses a call without a usable phone or without a Kinbox body", () => {
    expect(
      parseKinboxForRule({ ...qualified, phone: "" }, receivedAt, qualifiedRule),
    ).toEqual({ ok: false, errorCode: KINBOX_PHONE_MISSING });
    expect(
      parseKinboxForRule(
        { ...qualified, phone: "123" },
        receivedAt,
        qualifiedRule,
      ),
    ).toEqual({ ok: false, errorCode: KINBOX_PHONE_MISSING });
    expect(parseKinboxForRule("texto", receivedAt, qualifiedRule)).toEqual({
      ok: false,
      errorCode: KINBOX_AUTOMATION_V1_INVALID,
    });
  });

  it("identity: lead_id, then external_id, then the phone (each gives its own key)", () => {
    const byLead = key(qualified, receivedAt, qualifiedRule);
    const byExternal = key({ ...qualified, lead_id: "" }, receivedAt, qualifiedRule);
    const byPhone = key(
      { ...qualified, lead_id: "", external_id: "" },
      receivedAt,
      qualifiedRule,
    );
    expect(new Set([byLead, byExternal, byPhone]).size).toBe(3);
    // The same identity gives the same key.
    expect(
      key({ ...qualified, lead_id: "" }, receivedAt, qualifiedRule),
    ).toBe(byExternal);
  });

  it("keys: once-per-lead events ignore the time; others use the 24h window of the arrival", () => {
    const later = new Date(receivedAt.getTime() + 3 * 24 * 60 * 60 * 1_000);
    // A resend never changes the key (also with another event_name text).
    expect(
      key({ ...qualified, event_name: "Outro" }, receivedAt, qualifiedRule),
    ).toBe(key(qualified, receivedAt, qualifiedRule));
    expect(key(qualified, later, qualifiedRule)).toBe(
      key(qualified, receivedAt, qualifiedRule),
    );
    expect(key(purchase, later)).not.toBe(key(purchase, receivedAt));
    expect(key(purchase, new Date(receivedAt.getTime() + 60_000))).toBe(
      key(purchase, receivedAt),
    );
    // Another lead is another occurrence.
    expect(
      key({ ...qualified, lead_id: "kb-lead-0009" }, receivedAt, qualifiedRule),
    ).not.toBe(key(qualified, receivedAt, qualifiedRule));
  });

  it("never dates the conversion in the future", () => {
    const future = new Date(Date.now() + 60 * 60 * 1_000);
    const parsed = parseKinboxForRule(qualified, future, qualifiedRule);
    expect(parsed.ok && parsed.value.occurredAt.getTime()).toBeLessThanOrEqual(
      Date.now(),
    );
  });

  it("ctwa_clid only counts when filled (the click itself is never kept)", () => {
    const parsed = parseKinboxForRule(
      { ...qualified, ctwa_clid: "clique-ficticio" },
      receivedAt,
      qualifiedRule,
    );
    expect(parsed.ok && parsed.value.kinbox?.hasCtwa).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain("clique-ficticio");
  });
});

describe("Kinbox call read for its rule", () => {
  it("the event always comes from the rule, never from event_name", () => {
    const parsed = parseKinboxForRule(purchase, receivedAt, qualifiedRule);
    expect(parsed.ok && parsed.value.eventName).toBe("QualifiedLead");
    // Lead qualificado travels without value even when the call has one.
    expect(parsed.ok && parsed.value.valueCents).toBeNull();
  });

  it("'valor recebido' uses the received value and currency", () => {
    const parsed = parseKinboxForRule(
      purchase,
      receivedAt,
      purchaseRule("received", null),
    );
    expect(parsed.ok && parsed.value).toMatchObject({
      eventName: "Purchase",
      valueCents: 200000,
      currency: "BRL",
    });
  });

  it("'valor recebido' without a valid value falls back to the fixed value, else a clear error", () => {
    const fallback = parseKinboxForRule(
      { ...purchase, value: "" },
      receivedAt,
      purchaseRule("received", 150000),
    );
    // No observed value: the decision engine applies the rule value.
    expect(fallback.ok && fallback.value.valueCents).toBeNull();
    expect(
      parseKinboxForRule(
        { ...purchase, value: "dois mil" },
        receivedAt,
        purchaseRule("received", null),
      ),
    ).toEqual({ ok: false, errorCode: KINBOX_VALUE_MISSING });
  });

  it("'valor fixo' never sends the received value", () => {
    const parsed = parseKinboxForRule(
      purchase,
      receivedAt,
      purchaseRule("fixed", 99000),
    );
    expect(parsed.ok && parsed.value).toMatchObject({
      valueCents: null,
      currency: null,
    });
  });

  it("value source defaults to 'received'", () => {
    expect(readWebhookValueSource(null)).toBe("received");
    expect(readWebhookValueSource({ webhookValueSource: "fixed" })).toBe(
      "fixed",
    );
  });
});
