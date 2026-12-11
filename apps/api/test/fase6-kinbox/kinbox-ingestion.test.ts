import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness, input } from "../fase4-payt/payt-ingestion-harness";

/**
 * Kinbox on the rule's own URL (one URL per event). Same model as Webhook /
 * n8n / XMAX: the rule is anchored on a WhatsApp connection of the student
 * (Kinbox creates no lead); its stored parser release is the Kinbox reader,
 * born certified. Fictitious data only.
 */
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(resolve(__dirname, "../fixtures/kinbox", name), "utf8"),
  ) as Record<string, unknown>;
const qualified = () => fixture("qualified-lead.synthetic.json");
const purchase = () => fixture("purchase.synthetic.json");

function kinboxHarness(
  eventName: "QualifiedLead" | "Purchase",
  cents: number | null = null,
  source: "received" | "fixed" = "received",
) {
  const harness = createHarness({ eventName });
  const providerRule = harness.endpoint.providerRule as any;
  providerRule.connection.provider = "meta_cloud";
  providerRule.connection.parserRelease.provider = "meta_cloud";
  providerRule.parserRelease.provider = "kinbox";
  providerRule.parserRelease.id = "inbound_parser_kinbox_automation_v1";
  providerRule.parserRelease.status = "certified";
  providerRule.parserReleaseId = "inbound_parser_kinbox_automation_v1";
  providerRule.mode = "observation";
  providerRule.conversionRule.name = "Kinbox: Compra";
  providerRule.conversionRule.defaultValueCents = cents;
  providerRule.conversionRule.defaultCurrency = null;
  providerRule.conversionRule.defaultItems = { webhookValueSource: source };
  return harness;
}
const send = (harness: ReturnType<typeof kinboxHarness>, body: unknown) =>
  harness.service.ingest(input(Buffer.from(JSON.stringify(body))));

describe("Kinbox on the rule's own URL", () => {
  it("takes the event from the rule, never from the client's event_name, and keeps no contact data in the summary", async () => {
    const harness = kinboxHarness("QualifiedLead");
    const first = await send(harness, qualified());
    expect(first).toMatchObject({ status: "accepted", duplicate: false });
    expect(harness.conversionObservation.observeAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        automation: expect.objectContaining({
          provider: "kinbox",
          eventName: "QualifiedLead",
          phone: "5511900000001",
          externalExecutionKey: expect.stringMatching(
            /^kinbox-automation:[0-9a-f]{64}$/u,
          ),
        }),
      }),
    );
    const stored = [...harness.deliveries.values()][0]!;
    expect(stored.normalizedSummary).toMatchObject({
      eventName: "QualifiedLead",
      kinboxEventName: "EnvioProposta",
      kinboxCtwaReceived: false,
    });
    const summary = JSON.stringify(stored.normalizedSummary);
    expect(summary).not.toContain("5511900000001");
    expect(summary).not.toContain("@");
  });

  it("a resend of the same lead and event is counted once", async () => {
    const harness = kinboxHarness("QualifiedLead");
    const first = await send(harness, qualified());
    const resend = await send(harness, qualified());
    expect(resend).toMatchObject({ deliveryId: first.deliveryId, duplicate: true });
    expect(harness.deliveries.size).toBe(1);
    // A resend is re-read on the SAME delivery and occurrence key, so the
    // decision (frozen per occurrence) never counts it twice.
    const keys = new Set(
      harness.conversionObservation.observeAutomation.mock.calls.map(
        (call: any) =>
          [call[0].deliveryId, call[0].automation.externalExecutionKey].join("|"),
      ),
    );
    expect(keys.size).toBe(1);
  });

  it("another lead is another occurrence", async () => {
    const harness = kinboxHarness("QualifiedLead");
    const first = await send(harness, qualified());
    const second = await send(harness, { ...qualified(), lead_id: "kb-lead-0099" });
    expect(second.duplicate).toBe(false);
    expect(second.deliveryId).not.toBe(first.deliveryId);
    expect(harness.deliveries.size).toBe(2);
  });

  it("a purchase sends the received value (reais -> cents)", async () => {
    const harness = kinboxHarness("Purchase", 150000);
    await send(harness, purchase());
    expect(harness.conversionObservation.observeAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        automation: expect.objectContaining({
          provider: "kinbox",
          eventName: "Purchase",
          valueCents: 200000,
          currency: "BRL",
        }),
      }),
    );
  });

  it.each([
    ["missing_phone", { phone: "" }, "kinbox_phone_missing"],
    ["not_a_kinbox_body", null, "kinbox_automation_v1_invalid_payload"],
  ])("a call with %s is recorded with a visible reason and never observed", async (_label, body, code) => {
    const harness = kinboxHarness("QualifiedLead");
    const result = await send(harness, body ? { ...qualified(), ...body } : { foo: "bar" });
    expect(result.observationStatus).toBe("invalid_payload");
    expect([...harness.deliveries.values()][0]).toMatchObject({
      parseErrorCode: code,
    });
    expect(harness.conversionObservation.observeAutomation).not.toHaveBeenCalled();
  });

  it("a purchase without value and without the rule's fixed value is recorded with a clear reason", async () => {
    const harness = kinboxHarness("Purchase", null);
    const { value: _value, currency: _currency, ...noValue } = purchase();
    const result = await send(harness, noValue);
    expect(result.observationStatus).toBe("invalid_payload");
    expect([...harness.deliveries.values()][0]).toMatchObject({
      parseErrorCode: "kinbox_value_missing",
    });
  });

  it("paid leads only: an organic contact is ignored and leaves no mark that dedupes", async () => {
    const harness = kinboxHarness("QualifiedLead");
    harness.conversionObservation.observeAutomation.mockResolvedValueOnce({
      decisionId: null,
      decisionCode: null,
      reasonCode: "contact_not_paid_lead",
      disposition: "ignored",
      executionId: null,
      eligibleExecutionId: null,
      reviewId: null,
      channelId: null,
      leadResolved: false,
    });
    const organic = await send(harness, qualified());
    expect(organic.observationStatus).toBe("ignored");
    const stored = [...harness.deliveries.values()].find(
      (delivery: any) => delivery.id === organic.deliveryId,
    )!;
    expect(stored.ingressKey).toBe(`kinbox-organic:${organic.deliveryId}`);
    expect(stored.normalizedSummary).toMatchObject({
      reasonCode: "contact_not_paid_lead",
    });
    // The same lead again (it became a paid lead): a first call.
    const again = await send(harness, qualified());
    expect(again.duplicate).toBe(false);
    expect(again.deliveryId).not.toBe(organic.deliveryId);
    expect(harness.conversionObservation.observeAutomation).toHaveBeenCalledTimes(2);
  });

  it("refuses a wrong token like every rule URL", async () => {
    const harness = kinboxHarness("QualifiedLead");
    await expect(
      harness.service.ingest(
        input(Buffer.from(JSON.stringify(qualified())), "wrong-token"),
      ),
    ).rejects.toThrow();
    expect(harness.deliveries.size).toBe(0);
  });
});
