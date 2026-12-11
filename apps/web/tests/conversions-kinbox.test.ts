// @vitest-environment jsdom

import type {
  ProviderConversionRuleCapabilitiesDto,
  ProviderConversionRuleDto,
} from "@wpptrack/shared";
import { kinboxEventNames } from "@wpptrack/shared";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ineligibleNumbers,
  offeredRuleOrigins,
  providerRuleOrigin,
  triggerDetailForProviderRule,
} from "../src/app/(app)/conversions/conversion-rules-view";
import {
  buildRulePayload,
  emptyRuleDraft,
} from "../src/app/(app)/conversions/rule-draft";
import { ruleEditCapabilities } from "../src/app/(app)/conversions/rule-edit";
import { ruleManageTabs } from "../src/app/(app)/conversions/rule-manage";
import { RuleEndpoint } from "../src/app/(app)/conversions/rule-endpoint";
import { NewRuleFlow } from "../src/app/(app)/conversions/new-rule-flow";
import { ruleOriginDefinition } from "../src/app/(app)/conversions/conversion-origins";
import { setupUser } from "./user-shim";
import {
  firstFreeWebhookEvent,
  isObservationOnlyOrigin,
  isObservationOnlyProvider,
  isWebhookApiMessage,
  isWebhookFamilyOrigin,
  webhookRuleForEvent,
  webhookRuleName,
  webhookRulesOf,
  webhookSourceOfOrigin,
} from "../src/app/(app)/conversions/webhook-view";
import { executionReasonLabel } from "../src/app/(app)/settings/provider-conversion-labels";
import {
  capabilities,
  connections,
  numbers,
  providerRule,
} from "./conversions-fixtures";

/**
 * Kinbox na tela Conversões: mesmo modelo do Webhook / n8n (uma URL por regra
 * e evento, todos os números, a API escolhe a âncora, valor recebido ou
 * fixo), com o script pronto da ação de código no lugar do corpo de exemplo.
 * Dados fictícios.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

afterEach(() => {
  cleanup();
});

const whatsappProviders = [
  "umbler",
  "gupshup",
  "uazapi",
  "meta_cloud",
  "data_crazy",
  "unnichat",
  "waha",
  "roichat",
  "gohighlevel",
];

const freshUrl = "https://api.exemplo.test/webhooks/inbound/conversions/k?token=ficticio";

/** Mesma entrada que a API publica em GET providers/capabilities. */
const capabilitiesWithKinbox: ProviderConversionRuleCapabilitiesDto = {
  ...capabilities,
  origins: [
    ...capabilities.origins,
    {
      origin: "automation_kinbox",
      scopes: ["all_numbers"],
      channelProviders: whatsappProviders,
      authorChannelProviders: null,
      connectionBound: false,
      labelMatch: null,
      unifiable: false,
      eventNames: [...kinboxEventNames],
    },
  ],
};

function familyRule(input: {
  id: string;
  source: "webhook" | "kinbox";
  eventName: ProviderConversionRuleDto["conversionRule"]["eventName"];
  valueSource?: "received" | "fixed";
  valueCents?: number | null;
}): ProviderConversionRuleDto {
  const rule = providerRule({
    id: input.id,
    triggerType: "provider_automation",
    origin:
      input.source === "kinbox" ? "automation_kinbox" : "automation_webhook",
    eventName: input.eventName,
    connectionId: "conn_qr_a",
    scope: "all_numbers",
    phrases: [],
  });
  return {
    ...rule,
    mode: "observation",
    automationSource: input.source,
    webhookValueSource: input.valueSource ?? "received",
    conversionRule: {
      ...rule.conversionRule,
      defaultValueCents: input.valueCents ?? null,
      defaultCurrency: null,
    },
  };
}

const kinboxQualified = familyRule({
  id: "kb_qualified",
  source: "kinbox",
  eventName: "QualifiedLead",
});
const kinboxPurchase = familyRule({
  id: "kb_purchase",
  source: "kinbox",
  eventName: "Purchase",
  valueSource: "fixed",
  valueCents: 99000,
});
const n8nPurchase = familyRule({
  id: "wh_purchase",
  source: "webhook",
  eventName: "Purchase",
});
const context = {
  numbers,
  connections,
  capabilities: capabilitiesWithKinbox,
  webhookRules: [kinboxQualified, n8nPurchase],
};

describe("Kinbox in Conversões", () => {
  const crm = { kommo: false, pipedrive: false };

  it("is offered with any WhatsApp connection of the student (API says so)", () => {
    expect(
      offeredRuleOrigins({
        numbers,
        connections,
        capabilities: capabilitiesWithKinbox,
        crm,
      }),
    ).toContain("automation_kinbox");
    expect(
      offeredRuleOrigins({ numbers, connections, capabilities, crm }),
    ).not.toContain("automation_kinbox");
    expect(ruleOriginDefinition("automation_kinbox")).toMatchObject({
      label: "Automação no Kinbox",
      // The rule cards use the Kinbox logo of the Integrations hub.
      logoProvider: "kinbox",
    });
    expect(
      [...(ruleOriginDefinition("automation_kinbox").allowedEvents ?? [])].sort(),
    ).toEqual([...kinboxEventNames].sort());
  });

  it("belongs to the webhook family, with its own source", () => {
    expect(isWebhookFamilyOrigin("automation_kinbox")).toBe(true);
    expect(webhookSourceOfOrigin("automation_kinbox")).toBe("kinbox");
    expect(webhookRuleName("Purchase", "kinbox")).toBe("Kinbox: Compra realizada");
    // Certified reader: not "observation only" like the XMAX.
    expect(isObservationOnlyOrigin("automation_kinbox")).toBe(false);
    expect(isObservationOnlyProvider("kinbox")).toBe(false);
  });

  it("a Kinbox rule never turns a number into 'not evaluated' (any WhatsApp)", () => {
    expect(
      ineligibleNumbers(numbers, capabilitiesWithKinbox, "automation_kinbox"),
    ).toEqual([]);
  });

  it("reads the origin from automationSource and describes the value", () => {
    const { origin: _origin, ...withoutOrigin } = kinboxPurchase;
    expect(providerRuleOrigin(withoutOrigin, new Map())).toBe(
      "automation_kinbox",
    );
    expect(
      triggerDetailForProviderRule(kinboxPurchase, "automation_kinbox"),
    ).toMatch(/^Valor fixo de/u);
    expect(
      triggerDetailForProviderRule(
        familyRule({
          id: "kb_received",
          source: "kinbox",
          eventName: "Purchase",
        }),
        "automation_kinbox",
      ),
    ).toBe("Valor recebido do Kinbox");
    expect(
      triggerDetailForProviderRule(kinboxQualified, "automation_kinbox"),
    ).toBe("Automação do Kinbox chama a URL da regra");
  });

  it("one rule per event of the Kinbox, separate from the n8n rules", () => {
    const family = webhookRulesOf(
      [kinboxQualified, n8nPurchase],
      ["webhook", "kinbox"],
    );
    expect(family.map((rule) => rule.id).sort()).toEqual(
      ["kb_qualified", "wh_purchase"].sort(),
    );
    expect(webhookRuleForEvent(family, "Purchase", "kinbox")).toBeNull();
    expect(webhookRuleForEvent(family, "QualifiedLead", "kinbox")?.id).toBe(
      "kb_qualified",
    );
    expect(firstFreeWebhookEvent(family, "kinbox")).toBe("Purchase");
  });

  it("Nova regra payload: every number, no connection, received or fixed value", () => {
    const draft = {
      ...emptyRuleDraft("automation_kinbox"),
      name: "Kinbox: Compra realizada",
      eventName: "Purchase" as const,
      scope: "all_numbers" as const,
    };
    // Received value (default): the rule value is only an optional fallback.
    expect(buildRulePayload(draft, context)).toEqual({
      ok: true,
      value: {
        name: "Kinbox: Compra realizada",
        scope: "all_numbers",
        channelIds: [],
        mode: "observation",
        triggerType: "provider_automation",
        automationSource: "kinbox",
        eventName: "Purchase",
        webhookValueSource: "received",
      },
    });
    // Fixed value: required for a purchase.
    expect(
      buildRulePayload({ ...draft, webhookValueSource: "fixed" }, context),
    ).toMatchObject({
      ok: false,
      message: "Informe o valor da conversão.",
    });
    expect(
      buildRulePayload(
        { ...draft, webhookValueSource: "fixed", averageValue: "990,00" },
        context,
      ),
    ).toMatchObject({
      ok: true,
      value: {
        automationSource: "kinbox",
        webhookValueSource: "fixed",
        defaultValueCents: 99000,
      },
    });
    // The Kinbox event already has its URL.
    expect(
      buildRulePayload({ ...draft, eventName: "QualifiedLead" }, context),
    ).toMatchObject({ ok: false });
  });

  it("Gerenciar: URL tab and received events; value source switch", () => {
    expect(
      ruleManageTabs("automation_kinbox", kinboxPurchase).map((tab) => tab.id),
    ).toEqual(["edit", "endpoint", "received"]);
    expect(
      ruleEditCapabilities(kinboxPurchase, "automation_kinbox"),
    ).toMatchObject({ value: true, webhookValueSource: true });
    expect(
      ruleEditCapabilities(kinboxQualified, "automation_kinbox"),
    ).toMatchObject({ value: false, webhookValueSource: false });
  });

  it("API refusals and receipt reasons are written for the screen", () => {
    expect(
      isWebhookApiMessage("Este evento já tem uma regra do Kinbox; use a URL dela"),
    ).toBe(true);
    expect(executionReasonLabel("kinbox_phone_missing")).toBe(
      "Automação do Kinbox sem telefone do lead",
    );
    expect(executionReasonLabel("kinbox_value_missing")).toBe(
      "Evento sem valor (value) e sem valor fixo na regra",
    );
    expect(executionReasonLabel("kinbox_automation_v1_invalid_payload")).toBe(
      "Formato da automação do Kinbox não reconhecido",
    );
  });

  function renderEndpoint(
    rule: ProviderConversionRuleDto,
    freshUrlProp: string | null = null,
  ) {
    return render(
      createElement(RuleEndpoint as never, {
        rule: {
          ...rule,
          endpoint: {
            id: "endpoint_1",
            lastDeliveryAt: null,
            lastSuccessfulParseAt: null,
            rotatedAt: null,
            removedAt: null,
            publicUrlDisabledAt: null,
          },
        },
        origin: "automation_kinbox",
        canManage: true,
        freshUrl: freshUrlProp,
        rotateAction: vi.fn(),
        onRotated: vi.fn(),
        onDismiss: vi.fn(),
      }),
    );
  }

  it("URL tab shows 'Como configurar no Kinbox' with the script of the rule event", () => {
    const { container } = renderEndpoint(kinboxPurchase);
    expect(screen.getByText("Como configurar no Kinbox")).toBeTruthy();
    const script = screen.getByLabelText("Script para colar no Kinbox");
    expect(script.textContent).toContain('event_name: "Purchase"');
    expect(script.textContent).toContain("WEBHOOK_RASTRACKDASH");
    expect(script.textContent).toContain("API_TOKEN_KINBOX");
    expect(screen.getByRole("button", { name: /Copiar script/ })).toBeTruthy();
    expect(container.textContent).not.toMatch(/QR|n8n/u);
  });

  it("a rule without value gets a script without token, and a fresh URL fills it", () => {
    renderEndpoint(kinboxQualified, freshUrl);
    const script = screen.getByLabelText("Script para colar no Kinbox");
    expect(script.textContent).toContain('event_name: "QualifiedLead"');
    expect(script.textContent).toContain(freshUrl);
    expect(script.textContent).not.toContain("WEBHOOK_RASTRACKDASH");
    expect(script.textContent).not.toContain("API_TOKEN_KINBOX");
  });
});

describe("Kinbox Nova regra flow", () => {
  it("skips Alcance, picks the first free Kinbox event and shows the URL and script once", async () => {
    const user = setupUser();
    const createAction = vi.fn(async (_formData: FormData) => ({
      ok: true as const,
      ruleId: "rule_kinbox",
      ruleMode: "observation" as const,
      webhookUrl: freshUrl,
      message: "Regra criada em observação.",
    }));
    const { container } = render(
      createElement(NewRuleFlow, {
        offeredOrigins: ["automation_kinbox"],
        initialOrigin: "automation_kinbox",
        numbers,
        connections,
        capabilities: capabilitiesWithKinbox,
        createAction,
        confirmAction: vi.fn(),
        onFinished: () => undefined,
        // The n8n Purchase rule does not block the Kinbox Purchase.
        webhookRules: [kinboxQualified, n8nPurchase],
      }),
    );
    expect(screen.queryByText("Alcance")).toBeNull();
    const select = screen.getByLabelText("Evento") as HTMLSelectElement;
    expect(select.value).toBe("Purchase");
    expect(
      (select.querySelector("option[value=QualifiedLead]") as HTMLOptionElement)
        .disabled,
    ).toBe(true);
    expect(container.textContent).toContain(
      "Uma automação do Kinbox chama a URL desta regra",
    );
    expect(container.textContent).not.toMatch(/n8n|robô/u);
    await user.click(screen.getByRole("button", { name: /Continuar/ }));
    expect(
      (screen.getByLabelText("Nome da regra") as HTMLInputElement).value,
    ).toBe("Kinbox: Compra realizada");
    // Same choice as the Webhook / n8n: received value or fixed value.
    expect(screen.getByText("Usar o valor recebido")).toBeTruthy();
    expect(screen.getByText("Valor fixo (ticket médio)")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Criar regra" }));
    await screen.findByText("Regra criada");
    const payload = JSON.parse(
      String(createAction.mock.calls[0]![0].get("payload")),
    );
    expect(payload).toMatchObject({
      automationSource: "kinbox",
      eventName: "Purchase",
      scope: "all_numbers",
      mode: "observation",
      webhookValueSource: "received",
    });
    expect(payload.connectionId).toBeUndefined();
    expect(screen.getByText("URL da regra (exibida uma única vez)")).toBeTruthy();
    // The just-created URL is already inside the ready-made script.
    expect(
      screen.getByLabelText("Script para colar no Kinbox").textContent,
    ).toContain(freshUrl);
    expect(container.textContent).not.toMatch(/QR/u);
  });
});
