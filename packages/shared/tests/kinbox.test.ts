import { describe, expect, it } from "vitest";
import {
  conversionEventCarriesValue,
  conversionEventNameSchema,
  inboundWebhookProviders,
  integrationReceiptReasonLabel,
  integrationReceiptReasons,
  isKinboxProvider,
  isWebhookFamilyProvider,
  kinboxEventNames,
  providerConversionRuleCreateInputSchema,
  providerConversionRuleOrigins,
  providerConversionRuleSchema,
  providerConversionRuleUpdateInputSchema,
} from "../src";

const base = {
  name: "Kinbox: Lead qualificado",
  scope: "all_numbers" as const,
  channelIds: [],
  mode: "observation" as const,
  triggerType: "provider_automation" as const,
  automationSource: "kinbox" as const,
  eventName: "QualifiedLead" as const,
};
const parse = (input: object) =>
  providerConversionRuleCreateInputSchema.safeParse(input).success;

describe("Kinbox rule contract (member of the Webhook / n8n family)", () => {
  it("is a provider, an origin and part of the webhook family", () => {
    expect(parse(base)).toBe(true);
    expect(isKinboxProvider("kinbox")).toBe(true);
    expect(isKinboxProvider("xmax")).toBe(false);
    expect(isWebhookFamilyProvider("kinbox")).toBe(true);
    expect(providerConversionRuleOrigins).toContain("automation_kinbox");
    expect(inboundWebhookProviders).toContain("kinbox");
  });

  it("offers only events that carry the webhook family contract", () => {
    for (const eventName of kinboxEventNames) {
      expect(conversionEventNameSchema.options).toContain(eventName);
    }
    expect(kinboxEventNames).toContain("QualifiedLead");
    expect(kinboxEventNames).toContain("Purchase");
  });

  it("Purchase: 'valor recebido' needs no fixed value; 'valor fixo' does", () => {
    const purchase = { ...base, eventName: "Purchase" as const };
    expect(conversionEventCarriesValue("Purchase")).toBe(true);
    expect(parse({ ...purchase, webhookValueSource: "received" })).toBe(true);
    // Absent source = "received".
    expect(parse(purchase)).toBe(true);
    expect(parse({ ...purchase, webhookValueSource: "fixed" })).toBe(false);
    expect(
      parse({
        ...purchase,
        webhookValueSource: "fixed",
        defaultValueCents: 150000,
      }),
    ).toBe(true);
  });

  it("refuses specific numbers, phrases, a closed URL and the source elsewhere", () => {
    const refused = [
      { ...base, scope: "specific_numbers", channelIds: ["channel_1"] },
      { ...base, triggerPhrases: ["comprou"] },
      { ...base, perRuleUrl: false },
      { ...base, eventName: "LeadSubmitted" },
      {
        ...base,
        automationSource: "payt",
        eventName: "Purchase",
        webhookValueSource: "received",
      },
    ];
    for (const input of refused) {
      expect(parse(input)).toBe(false);
    }
  });

  it("updates the value source and exposes it on the rule", () => {
    expect(
      providerConversionRuleUpdateInputSchema.safeParse({
        webhookValueSource: "fixed",
        defaultValueCents: 100,
      }).success,
    ).toBe(true);
    expect(
      providerConversionRuleSchema.shape.webhookValueSource.safeParse("received")
        .success,
    ).toBe(true);
  });

  it("explains the Kinbox receipt reasons", () => {
    expect(integrationReceiptReasons).toMatchObject({
      kinbox_automation_v1_invalid_payload: expect.any(String),
    });
    expect(integrationReceiptReasonLabel("kinbox_value_missing")).toMatch(
      /valor/u,
    );
    expect(integrationReceiptReasonLabel("kinbox_phone_missing")).toMatch(
      /telefone/u,
    );
  });
});
