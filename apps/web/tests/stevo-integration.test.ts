// @vitest-environment jsdom
import type {
  InboundWebhookCapabilitiesDto,
  MetaManualConfigurationDto,
} from "@wpptrack/shared";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  InboundWebhookPanel,
  inboundWebhookProviderLabel,
  type InboundWebhookConnectionView,
} from "../src/app/(app)/integrations/inbound-webhook-panel";
import {
  buildIntegrationCards,
  cardsForTab,
  type IntegrationHubSnapshot,
} from "../src/app/(app)/integrations/hub/integration-cards";
import {
  integrationLogoPath,
  integrationProvider,
} from "../src/app/(app)/integrations/hub/integration-registry";
import {
  contactMessageProviders,
  hubProviderForInbound,
  providerDisplayName,
  ruleOriginDefinition,
} from "../src/app/(app)/conversions/conversion-origins";

/** Stevo (WhatsApp nao oficial). Dados ficticios. */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

afterEach(() => cleanup());

const capabilities = {
  enabled: true,
  productionEnabled: true,
  providers: [
    {
      provider: "stevo",
      parserVersion: "stevo/v1",
      parserReleaseStatus: "observation_only",
      creationEnabled: true,
    },
  ],
} satisfies InboundWebhookCapabilitiesDto;

const metaConfiguration = {
  workspaceId: "workspace_1",
  connectionMode: "manual",
  advancedRoutingEnabled: false,
  unmappedActiveAccountCount: 0,
  credentials: [],
  businessConnections: [],
  destinations: [],
  reportingAccounts: [],
} as unknown as MetaManualConfigurationDto;

function stevoView(): InboundWebhookConnectionView {
  return {
    overview: {
      connection: {
        id: "connection_stevo",
        workspaceId: "workspace_1",
        provider: "stevo",
        displayName: "Clínica Exemplo",
        parserVersion: "stevo/v1",
        parserReleaseStatus: "observation_only",
        status: "observation",
        productionActivatedAt: null,
        lastDeliveryAt: null,
        lastSuccessfulParseAt: null,
        stevo: {
          serverUrl: "https://clinica.stevo.chat",
          apiKeyConfigured: true,
          instanceNumber: "5511900000001",
          profileName: "Clínica Exemplo",
        },
        createdAt: "2026-12-14T12:00:00.000Z",
        updatedAt: "2026-12-14T12:00:00.000Z",
      },
      counters: {
        eligibleRouted: 0,
        eligibleUnresolved: 0,
        ignoredNoCtwa: 0,
        duplicate: 0,
        invalid: 0,
      },
    },
    channels: [],
  } as unknown as InboundWebhookConnectionView;
}

const noop = async () => ({ ok: true, message: "" });

function renderPanel(
  props: Partial<React.ComponentProps<typeof InboundWebhookPanel>> = {},
) {
  return render(
    React.createElement(InboundWebhookPanel, {
      capabilities,
      connections: [],
      providerRules: [],
      providerRulesEnabled: false,
      metaConfiguration,
      canManage: true,
      provider: "stevo",
      createAction: noop,
      createChannelAction: noop,
      rotateSecretAction: noop,
      setConnectionStatusAction: noop,
      removeConnectionAction: noop,
      setChannelStatusAction: noop,
      saveRoutesAction: noop,
      ...props,
    }),
  );
}

describe("Stevo", () => {
  it("has a hub card gated by the inbound provider, with its own logo", () => {
    const stevo = integrationProvider("stevo");
    expect(stevo.name).toBe("Stevo");
    expect(stevo.gate).toEqual({ kind: "inbound_provider", provider: "stevo" });
    expect(integrationLogoPath("stevo")).toContain("stevo.svg");
    expect(inboundWebhookProviderLabel("stevo")).toBe("Stevo");
    expect(hubProviderForInbound("stevo")).toBe("stevo");

    const snapshot = {
      inbound: {
        enabled: true,
        providers: [{ provider: "stevo", creationEnabled: true }],
        connections: [],
      },
      whatsapp: { loaded: true, connections: [], legacyUazapiInstances: 0 },
      payt: { loaded: true, ruleCount: 0, activeRuleCount: 0 },
      crm: {
        kommo: { loadState: "real", statuses: [] },
        pipedrive: { loadState: "real", statuses: [] },
      },
      meta: { connected: false, needsAttention: false, statusLabel: "Não conectada" },
    } as unknown as IntegrationHubSnapshot;
    expect(
      cardsForTab(buildIntegrationCards(snapshot), "whatsapp").available.map(
        (card) => card.id,
      ),
    ).toContain("stevo");
    expect(
      existsSync(resolve(__dirname, "../public", integrationLogoPath("stevo").slice(1))),
    ).toBe(true);
  });

  it("asks for server URL and API Key, with an optional name", () => {
    renderPanel();

    const url = screen.getByLabelText("Servidor") as HTMLInputElement;
    const key = screen.getByLabelText("API Key") as HTMLInputElement;
    const name = screen.getByLabelText(/Nome da conexão \(opcional\)/) as HTMLInputElement;
    // Texto: o painel da Stevo mostra só o host, sem https://.
    expect(url.type).toBe("text");
    expect(url.required).toBe(true);
    expect(key.type).toBe("password");
    expect(key.autocomplete).toBe("off");
    expect(key.required).toBe(true);
    expect(name.required).toBe(false);
    expect(
      screen.getByText(/não a chave geral \(stevo_sk_…\)/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Validar e conectar/ })).toBeTruthy();
  });

  it("after creating shows the connected number, the webhook URL and the guide", async () => {
    const createAction = vi.fn(async () => ({
      ok: true,
      message: "ok",
      oneTimeSecret: {
        connectionId: "connection_stevo",
        provider: "stevo" as const,
        webhookUrl: "https://api.wpptrack.test/webhooks/inbound/x?token=abc",
        stevo: { profileName: "Clínica Exemplo", instanceNumber: "5511900000001" },
      },
    }));
    renderPanel({ createAction });

    fireEvent.change(screen.getByLabelText("Servidor"), {
      target: { value: "https://clinica.stevo.chat" },
    });
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "chave-ficticia" },
    });
    fireEvent.submit(
      screen.getByRole("button", { name: /Validar e conectar/ }).closest("form")!,
    );

    await waitFor(() =>
      expect(screen.getByText(/Conectado: Clínica Exemplo · 5511900000001/)).toBeTruthy(),
    );
    expect(screen.getByText("Marque MESSAGE, SEND_MESSAGE e LABEL.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Copiar URL/ })).toBeTruthy();
  });

  it("lists received events, filters them, shows and erases the data", async () => {
    const actions = {
      load: vi.fn(async () => ({
        ok: true as const,
        data: {
          connectionId: "connection_stevo",
          observation: true,
          items: [
            {
              deliveryId: "d1",
              receivedAt: "2026-12-14T12:00:00.000Z",
              attemptCount: 1,
              eventType: "Message",
              status: "processed" as const,
              classification: null,
              outcome: "Lead de anúncio registrado em observação",
              hasCtwa: true,
            },
            {
              deliveryId: "d2",
              receivedAt: "2026-12-14T12:05:00.000Z",
              attemptCount: 1,
              eventType: "LabelEdit",
              status: "processed" as const,
              classification: null,
              outcome: "Etiqueta atualizada",
              hasCtwa: false,
            },
          ],
        },
      })),
      loadPayload: vi.fn(async () => ({
        ok: true as const,
        data: { deliveryId: "d1", payload: { event: "Message" }, message: null },
      })),
      erase: vi.fn(async () => ({ ok: true, message: "Evento apagado." })),
    };
    renderPanel({
      connections: [stevoView()],
      stevoEventsActions: actions,
      defaultCreateOpen: false,
    });

    await waitFor(() =>
      expect(screen.getByText("Lead de anúncio registrado em observação")).toBeTruthy(),
    );
    expect(screen.getAllByText("Em observação").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Buscar nos eventos recebidos"), {
      target: { value: "etiqueta" },
    });
    expect(screen.queryByText("Lead de anúncio registrado em observação")).toBeNull();
    expect(screen.getByText("Etiqueta atualizada")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Buscar nos eventos recebidos"), {
      target: { value: "" },
    });

    fireEvent.click(screen.getAllByRole("button", { name: /Ver dados recebidos/ })[0]!);
    await waitFor(() => expect(actions.loadPayload).toHaveBeenCalledWith("connection_stevo", "d1"));
    await waitFor(() => expect(screen.getByText(/"event": "Message"/)).toBeTruthy());

    fireEvent.click(screen.getAllByRole("button", { name: /Apagar evento/ })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Apagar" }));
    await waitFor(() =>
      expect(screen.queryByText("Lead de anúncio registrado em observação")).toBeNull(),
    );
    expect(actions.erase).toHaveBeenCalledWith("connection_stevo", "d1");
  });

  it("activates sending only by the owner's click, and resumes to observation if never activated", async () => {
    const setStatus = vi.fn(async () => ({ ok: true, message: "ok" }));
    const paused = stevoView();
    paused.overview.connection.status = "paused";
    renderPanel({
      connections: [paused],
      setConnectionStatusAction: setStatus,
      defaultCreateOpen: false,
    });

    fireEvent.click(screen.getByRole("button", { name: /Retomar conexão/ }));
    await waitFor(() => expect(setStatus).toHaveBeenCalled());
    const sent = (setStatus.mock.calls[0] as unknown as [FormData])[0];
    expect(sent.get("status")).toBe("observation");
    cleanup();

    renderPanel({ connections: [stevoView()], defaultCreateOpen: false });
    expect(screen.getByRole("button", { name: /Ativar envio/ })).toBeTruthy();
  });

  it("accepts Stevo numbers in phrase and label rules", () => {
    expect(ruleOriginDefinition("message_phrase").fallbackChannelProviders).toContain("stevo");
    expect(ruleOriginDefinition("whatsapp_label").fallbackChannelProviders).toContain("stevo");
    expect(contactMessageProviders(null)).toContain("stevo");
    expect(providerDisplayName("stevo")).toBe("Stevo");
  });
});
