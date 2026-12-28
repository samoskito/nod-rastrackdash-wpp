import type {
  InboundWebhookCapabilitiesDto,
  InboundWebhookChannelDto,
  InboundWebhookConnectionDto,
  InboundWebhookConnectionOverviewDto,
  InboundWebhookProviderDto,
  IntegrationHealthSummaryDto,
  IntegrationPipelineOverviewDto,
  MetaAssetsDto,
  MetaConnectionCapabilitiesDto,
  MetaConnectionDto,
  MetaManualConfigurationDto,
  ProviderConversionRuleDto,
  CurrentWorkspaceDto,
  WhatsappConnectionDto,
} from "@wpptrack/shared";
import Link from "next/link";
import { metaAssetsSchema, whatsappConnectionsSchema } from "@wpptrack/shared";
import { Activity } from "lucide-react";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Fragment } from "react";
import { SubmitButton } from "../../../components/submit-button";
import { PageBar } from "../../../components/page-bar";
import { PresentationMask } from "../../../components/presentation-mask";
import { displayTimeZone } from "../../../lib/date-time";
import {
  isLicenseLockedError,
  serverApiFetch,
} from "../../../lib/server-api";
import { getCurrentWorkspace } from "../../../lib/current-workspace";
import {
  fetchLicenseStatus,
  licenseLockReason,
} from "../../../lib/license-status";
import { KommoCrmManager } from "../settings/kommo-crm-manager";
import { PipedriveCrmManager } from "../settings/pipedrive-crm-manager";
import {
  listKommoConnectionsAction,
  type KommoConnectionDetailDto,
} from "./kommo-actions";
import {
  listPipedriveConnectionsAction,
  type PipedriveConnectionDetailDto,
} from "./pipedrive-actions";
import {
  ensureIntegrationEndpointAction,
  loadIntegrationEventPayloadAction,
  removeIntegrationEndpointAction,
  retryIntegrationEventAction,
  revealIntegrationEndpointAction,
  rotateIntegrationEndpointAction,
  setRulePublicUrlAction,
} from "./single-url/single-url-actions";
import { XmaxPayloadExample } from "../conversions/xmax-payload-example";
import { KinboxHubPanel } from "./kinbox/kinbox-hub-panel";
import { legacyUrlsFor } from "./single-url/single-url-copy";
import { loadSingleUrlData } from "./single-url/single-url-data";
import {
  AutomationEventUrlsPanel,
  PaytSingleUrlPanel,
  SalesPlatformSingleUrlPanel,
  type SingleUrlActions,
} from "./single-url/single-url-panels";
import { buildIntegrationCards } from "./hub/integration-cards";
import { integrationsHubInitialState } from "./hub/initial-state";
import { IntegrationsHub } from "./hub/integrations-hub";
import type { IntegrationProviderId } from "./hub/integration-registry";
import { MetaConversionDestinationForm } from "./meta-conversion-destination-form";
import {
  createInboundWebhookChannelAction,
  createInboundWebhookConnectionAction,
  eraseStevoReceivedEventAction,
  loadStevoReceivedEventPayloadAction,
  loadStevoReceivedEventsAction,
  removeInboundWebhookConnectionAction,
  rotateInboundWebhookSecretAction,
  saveInboundWebhookChannelRoutesAction,
  setInboundWebhookChannelStatusAction,
  setInboundWebhookConnectionStatusAction,
  updateInboundWebhookGoHighLevelTokenAction,
} from "./inbound-webhook-actions";
import {
  InboundWebhookPanel,
  type InboundWebhookConnectionView,
} from "./inbound-webhook-panel";
import {
  createWhatsappConnectionAction,
  configureWahaWebhookAction,
  deleteWhatsappConnectionAction,
  loadWhatsappConnectionForEditAction,
  rotateWhatsappWebhookTokenAction,
  testWhatsappConnectionAction,
  updateWhatsappConnectionAction,
} from "./whatsapp-provider-actions";
import {
  WhatsappProviderPanel,
  type WhatsappProviderId,
} from "./whatsapp-provider-panel";
import {
  completeMetaPalmupConnectAction,
  createMetaManualConnectionAction,
  createMetaManualCredentialAction,
  createMetaOAuthAdvancedConnectionAction,
  disconnectMetaOAuthAction,
  discoverMetaManualAssetsAction,
  discoverMetaOAuthAdvancedAssetsAction,
  getMetaManualAdRoutingAction,
  getMetaOAuthAdvancedAdRoutingAction,
  prepareMetaOAuthAdvancedCredentialAction,
  removeMetaManualConnectionAction,
  removeMetaOAuthAdvancedConnectionAction,
  rotateMetaManualCredentialAction,
  setMetaManualAccountDestinationAction,
  setMetaManualAdDestinationAction,
  setMetaManualConnectionStatusAction,
  setMetaOAuthAdvancedAccountDestinationAction,
  setMetaOAuthAdvancedAdDestinationAction,
  setMetaOAuthAdvancedConnectionStatusAction,
  setMetaOAuthAdvancedRoutingAction,
  simulateMetaAccountDeactivationAction,
  startMetaPalmupConnectAction,
  testMetaManualConnectionAction,
  testMetaOAuthAdvancedConnectionAction,
  syncMetaManualHistoryAction,
} from "./meta-manual-actions";
import { MetaLoginNotices } from "./meta-login-notices";
import { MetaManualConnectionPanel } from "./meta-manual-connection-panel";
import {
  metaAssetsRefreshSucceeded,
  resolveMetaStatus,
} from "./meta-connection-state";
import { MetaReportingAccountsForm } from "./meta-reporting-accounts-form";
import {
  whatsappInstanceActivityView,
  type WhatsappInstanceActivities,
} from "./whatsapp-instance-activity";
import { WorkspaceCurrencyProvider } from "../../../components/workspace-currency";
import { getWorkspaceCurrencySettings } from "../../../lib/currency-settings";

type ResourceResult<T> = {
  data: T;
  state: "real" | "empty" | "error";
};

type IntegrationsSearchParams = {
  aba?: string;
  abrir?: string;
  meta?: string;
  notice?: string;
};

type IntegrationsPageProps = {
  searchParams?: Promise<IntegrationsSearchParams>;
};

type AccountUserSummary = { id: string };

type PageNotice = {
  tone: "success" | "warn";
  title: string;
  message: string;
};

type LegacyWhatsappInstance = {
  id: string;
  name: string;
  provider: string;
  billingStatus: string;
  providerInstanceId: string | null;
  checkoutUrl: string | null;
  createdAt: string;
};

async function getHealth(): Promise<
  ResourceResult<IntegrationHealthSummaryDto | null>
> {
  try {
    const health = await serverApiFetch<IntegrationHealthSummaryDto>(
      "/integrations/health",
    );

    return {
      data: health,
      state: health.providers.length > 0 ? "real" : "empty",
    };
  } catch {
    return {
      data: null,
      state: "error",
    };
  }
}

async function getIntegrationPipeline(): Promise<
  ResourceResult<IntegrationPipelineOverviewDto | null>
> {
  try {
    const pipeline = await serverApiFetch<IntegrationPipelineOverviewDto>(
      "/integrations/pipeline",
    );

    return {
      data: pipeline,
      state: pipeline.stages.length > 0 ? "real" : "empty",
    };
  } catch {
    return {
      data: null,
      state: "error",
    };
  }
}

async function getCurrentWorkspaceResource(): Promise<
  ResourceResult<CurrentWorkspaceDto | null>
> {
  try {
    return {
      data: await getCurrentWorkspace(),
      state: "real",
    };
  } catch {
    return {
      data: null,
      state: "error",
    };
  }
}

async function getMetaConnection(): Promise<
  ResourceResult<MetaConnectionDto | null>
> {
  try {
    return {
      data: await serverApiFetch<MetaConnectionDto>(
        "/integrations/meta/connection",
      ),
      state: "real",
    };
  } catch {
    return {
      data: null,
      state: "error",
    };
  }
}

async function getMetaAssets(): Promise<ResourceResult<MetaAssetsDto | null>> {
  try {
    const response = await serverApiFetch<unknown>("/integrations/meta/assets");
    const parsed = metaAssetsSchema.safeParse(response);

    if (!parsed.success) {
      return { data: null, state: "error" };
    }

    return {
      data: parsed.data,
      state: "real",
    };
  } catch {
    return {
      data: null,
      state: "error",
    };
  }
}

async function getLegacyWhatsappInstances(): Promise<
  ResourceResult<LegacyWhatsappInstance[]>
> {
  try {
    const instances = await serverApiFetch<LegacyWhatsappInstance[]>(
      "/integrations/whatsapp/instances",
    );
    return {
      data: instances,
      state: instances.length > 0 ? "real" : "empty",
    };
  } catch {
    return { data: [], state: "error" };
  }
}

async function getMetaCapabilities(): Promise<
  ResourceResult<MetaConnectionCapabilitiesDto>
> {
  try {
    return {
      data: await serverApiFetch<MetaConnectionCapabilitiesDto>(
        "/integrations/meta/capabilities",
      ),
      state: "real",
    };
  } catch {
    return {
      data: {
        enabledModes: [],
        oauthEnabled: false,
        manualEnabled: false,
      },
      state: "error",
    };
  }
}

async function getMetaManualConfiguration(): Promise<
  ResourceResult<MetaManualConfigurationDto | null>
> {
  try {
    return {
      data: await serverApiFetch<MetaManualConfigurationDto>(
        "/integrations/meta/manual",
      ),
      state: "real",
    };
  } catch {
    return { data: null, state: "error" };
  }
}

async function getMetaOAuthAdvancedConfiguration(): Promise<
  ResourceResult<MetaManualConfigurationDto | null>
> {
  try {
    return {
      data: await serverApiFetch<MetaManualConfigurationDto>(
        "/integrations/meta/oauth/advanced",
      ),
      state: "real",
    };
  } catch {
    return { data: null, state: "error" };
  }
}

type InboundWebhookPageData = {
  capabilities: InboundWebhookCapabilitiesDto;
  connections: InboundWebhookConnectionView[];
  providerRules: ProviderConversionRuleDto[];
  providerRulesEnabled: boolean;
};

async function getInboundWebhookData(): Promise<
  ResourceResult<InboundWebhookPageData | null>
> {
  try {
    const [capabilities, connections, providerRulesResult] = await Promise.all([
      serverApiFetch<InboundWebhookCapabilitiesDto>(
        "/integrations/inbound-webhooks/capabilities",
      ),
      serverApiFetch<InboundWebhookConnectionDto[]>(
        "/integrations/inbound-webhooks",
      ),
      serverApiFetch<ProviderConversionRuleDto[]>(
        "/conversion-rules/providers",
      ).then(
        (providerRules) => ({ enabled: true as const, providerRules }),
        () => ({ enabled: false as const, providerRules: [] }),
      ),
    ]);
    let detailError = false;
    const views = await Promise.all(
      connections.map(async (connection) => {
        const [overviewResult, channelsResult] = await Promise.allSettled([
          serverApiFetch<InboundWebhookConnectionOverviewDto>(
            `/integrations/inbound-webhooks/${encodeURIComponent(connection.id)}/overview`,
          ),
          serverApiFetch<InboundWebhookChannelDto[]>(
            `/integrations/inbound-webhooks/${encodeURIComponent(connection.id)}/channels`,
          ),
        ]);

        if (
          overviewResult.status === "rejected" ||
          channelsResult.status === "rejected"
        ) {
          detailError = true;
        }

        return {
          overview:
            overviewResult.status === "fulfilled"
              ? overviewResult.value
              : {
                  connection,
                  counters: {
                    eligibleRouted: 0,
                    eligibleUnresolved: 0,
                    ignoredNoCtwa: 0,
                    duplicate: 0,
                    invalid: 0,
                  },
                },
          channels:
            channelsResult.status === "fulfilled" ? channelsResult.value : [],
          channelsState:
            channelsResult.status === "fulfilled"
              ? ("real" as const)
              : ("error" as const),
          detailState:
            overviewResult.status === "fulfilled" &&
            channelsResult.status === "fulfilled"
              ? ("real" as const)
              : ("error" as const),
        };
      }),
    );

    return {
      data: {
        capabilities,
        connections: views,
        providerRules: providerRulesResult.providerRules,
        providerRulesEnabled: providerRulesResult.enabled,
      },
      state: detailError ? "error" : connections.length > 0 ? "real" : "empty",
    };
  } catch {
    return {
      data: null,
      state: "error",
    };
  }
}

async function getWhatsappConnections(): Promise<
  ResourceResult<WhatsappConnectionDto[]>
> {
  try {
    const connections = await serverApiFetch<unknown>(
      "/integrations/whatsapp-connections",
    );
    const parsed = whatsappConnectionsSchema.safeParse(connections);
    if (!parsed.success) {
      return { data: [], state: "error" };
    }
    return {
      data: parsed.data.filter(
        (connection) => connection.status !== "suspended",
      ),
      state: "real",
    };
  } catch {
    return { data: [], state: "error" };
  }
}

/** Fase 6.3b (SaaS #125/#126): conexões com atividade por número. */
const activityProviders = new Set(["uazapi_byo", "waha"]);

function providerStatusTimeoutMs(): number {
  const configuredTimeout = Number(
    process.env.WPPTRACK_WEB_PROVIDER_STATUS_TIMEOUT_MS ?? 2000,
  );

  return Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? configuredTimeout
    : 2000;
}

/**
 * Fase 6.3b (porte do SaaS #126): uma leitura em paralelo por conexão Uazapi
 * BYO ou WAHA (um número cada). Falha vira "indisponível", nunca zero.
 */
async function getWhatsappConnectionActivities(
  connectionIds: Iterable<string>,
): Promise<WhatsappInstanceActivities> {
  const timeoutMs = providerStatusTimeoutMs();
  const entries = await Promise.all(
    [...new Set(connectionIds)].map(async (connectionId) => {
      try {
        const payload = await serverApiFetch<unknown>(
          `/integrations/whatsapp-connections/${encodeURIComponent(connectionId)}/activity`,
          { signal: AbortSignal.timeout(timeoutMs) },
        );

        return [
          connectionId,
          whatsappInstanceActivityView(payload, new Date()),
        ] as const;
      } catch {
        return [connectionId, { state: "unavailable" }] as const;
      }
    }),
  );

  return Object.fromEntries(entries);
}

async function getAccountUser(): Promise<AccountUserSummary | null> {
  try {
    const account = await serverApiFetch<{ user?: { id?: unknown } }>(
      "/auth/me",
    );

    return typeof account.user?.id === "string"
      ? { id: account.user.id }
      : null;
  } catch {
    return null;
  }
}

type KommoSettingsResult = {
  connections: KommoConnectionDetailDto[];
  // "forbidden"/"error" must never collapse into "empty": that would render
  // the "no connections yet" create form on top of a load failure, inviting
  // a duplicate connection against an account that may already have one.
  state: "real" | "empty" | "error" | "forbidden";
};

async function getKommoSettings(
  workspaceId: string | null,
  enabled: boolean,
): Promise<KommoSettingsResult> {
  if (!workspaceId || !enabled) {
    return { connections: [], state: "empty" };
  }

  try {
    const result = await listKommoConnectionsAction(workspaceId);

    if (result.ok) {
      return {
        connections: result.connections,
        state: result.connections.length > 0 ? "real" : "empty",
      };
    }

    return {
      connections: [],
      state: result.reason === "unauthorized" ? "forbidden" : "error",
    };
  } catch {
    return { connections: [], state: "error" };
  }
}

type PipedriveSettingsResult = {
  connections: PipedriveConnectionDetailDto[];
  // Same rule as Kommo: a failed load never collapses into "empty".
  state: "real" | "empty" | "error" | "forbidden";
};

async function getPipedriveSettings(
  workspaceId: string | null,
  enabled: boolean,
): Promise<PipedriveSettingsResult> {
  if (!workspaceId || !enabled) {
    return { connections: [], state: "empty" };
  }

  try {
    const result = await listPipedriveConnectionsAction(workspaceId);

    if (result.ok) {
      return {
        connections: result.connections,
        state: result.connections.length > 0 ? "real" : "empty",
      };
    }

    return {
      connections: [],
      state: result.reason === "unauthorized" ? "forbidden" : "error",
    };
  } catch {
    return { connections: [], state: "error" };
  }
}

async function refreshMetaAssets(formData: FormData) {
  "use server";

  const businessId = nullableFormText(formData, "businessId");
  let target = "/integrations?notice=meta-assets-refresh-error";

  try {
    const assets = await serverApiFetch<MetaAssetsDto>(
      "/integrations/meta/assets/refresh",
      {
        method: "POST",
        body: JSON.stringify({ businessId }),
      },
    );

    if (!metaAssetsRefreshSucceeded(assets)) {
      throw new Error("MetaAssetsRefreshNotConnected");
    }

    revalidatePath("/integrations");
    target = "/integrations?notice=meta-assets-refreshed";
  } catch (error) {
    target = isLicenseLockedError(error)
      ? "/integrations?notice=meta-license-locked"
      : "/integrations?notice=meta-assets-refresh-error";
  }

  redirect(target);
}

async function saveMetaConversionDestination(formData: FormData) {
  "use server";

  const businessId = formText(formData, "businessId");
  const pixelId = formText(formData, "pixelId");
  const pixelName = formText(formData, "pixelName");
  const pageId = formText(formData, "pageId");
  const pageName = formText(formData, "pageName");

  if (!businessId || !pixelId || !pixelName || !pageId || !pageName) {
    redirect("/integrations?notice=meta-destination-missing");
  }

  let target = "/integrations?notice=meta-destination-error";

  try {
    await serverApiFetch("/integrations/meta/conversion-destination", {
      method: "PUT",
      body: JSON.stringify({
        pixelId,
        pixelName,
        pageId,
        pageName,
      }),
    });
    revalidatePath("/integrations");
    target = "/integrations?notice=meta-destination-saved";
  } catch (error) {
    target = isLicenseLockedError(error)
      ? "/integrations?notice=meta-license-locked"
      : "/integrations?notice=meta-destination-error";
  }

  redirect(target);
}

async function loadMetaBusinessDestinationAssets(
  businessId: string,
): Promise<Pick<MetaAssetsDto, "pixels" | "pages">> {
  "use server";

  const normalizedBusinessId = businessId.trim();

  if (!normalizedBusinessId) {
    return { pixels: [], pages: [] };
  }

  try {
    const assets = await serverApiFetch<MetaAssetsDto>(
      "/integrations/meta/assets/refresh",
      {
        method: "POST",
        body: JSON.stringify({ businessId: normalizedBusinessId }),
      },
    );
    return {
      pixels: assets.pixels,
      pages: assets.pages ?? [],
    };
  } catch {
    return { pixels: [], pages: [] };
  }
}

async function saveMetaReportingAccount(formData: FormData) {
  "use server";

  const businessId = formText(formData, "businessId");
  const businessName = formText(formData, "businessName");
  const adAccountId = formText(formData, "adAccountId");
  const adAccountName = formText(formData, "adAccountName");
  const currency = nullableFormText(formData, "currency");
  const timezoneName = nullableFormText(formData, "timezoneName");

  if (!businessId || !businessName || !adAccountId || !adAccountName) {
    redirect("/integrations?notice=meta-reporting-missing");
  }

  let target = "/integrations?notice=meta-reporting-error";

  try {
    await serverApiFetch("/integrations/meta/reporting-accounts", {
      method: "POST",
      body: JSON.stringify({
        businessId,
        businessName,
        adAccountId,
        adAccountName,
        currency,
        timezoneName,
      }),
    });
    revalidatePath("/integrations");
    target = "/integrations?notice=meta-reporting-saved";
  } catch (error) {
    target = isLicenseLockedError(error)
      ? "/integrations?notice=meta-license-locked"
      : "/integrations?notice=meta-reporting-error";
  }

  redirect(target);
}

async function loadMetaBusinessReportingAssets(
  businessId: string,
): Promise<Pick<MetaAssetsDto, "adAccounts">> {
  "use server";

  const normalizedBusinessId = businessId.trim();

  if (!normalizedBusinessId) {
    return { adAccounts: [] };
  }

  try {
    const assets = await serverApiFetch<MetaAssetsDto>(
      "/integrations/meta/assets/refresh",
      {
        method: "POST",
        body: JSON.stringify({ businessId: normalizedBusinessId }),
      },
    );
    return {
      adAccounts: assets.adAccounts,
    };
  } catch {
    return { adAccounts: [] };
  }
}

async function setMetaReportingAccountStatus(formData: FormData) {
  "use server";

  const id = formText(formData, "id");
  const active = formText(formData, "active") === "true";

  if (!id) {
    redirect("/integrations?notice=meta-reporting-status-error");
  }

  let target = "/integrations?notice=meta-reporting-status-error";

  try {
    await serverApiFetch(
      `/integrations/meta/reporting-accounts/${encodeURIComponent(id)}/status`,
      {
        method: "PUT",
        body: JSON.stringify({ active }),
      },
    );
    revalidatePath("/integrations");
    target = "/integrations?notice=meta-reporting-status-saved";
  } catch (error) {
    target = isLicenseLockedError(error)
      ? "/integrations?notice=meta-license-locked"
      : "/integrations?notice=meta-reporting-status-error";
  }

  redirect(target);
}

function money(cents: number | null | undefined) {
  if (!cents) {
    return "Aguardando preço";
  }

  return (cents / 100).toLocaleString("pt-BR", {
    currency: "BRL",
    style: "currency",
  });
}

function providerTitle(provider: string) {
  const titles: Record<string, string> = {
    // F5.2: health summary now reports the WhatsappProviderRegistry id
    // "uazapi_byo" instead of "uazapi" — keep the old key too in case an
    // older API build is still serving traffic during a rolling deploy.
    uazapi_byo: "WhatsApp (Uazapi BYO)",
    nod_api: "WhatsApp (NOD API / PalmUP)",
    waha: "WhatsApp (WAHA)",
    zapi: "WhatsApp (Z-API)",
    uazapi: "WhatsApp / NOD API",
    meta: "Meta OAuth",
    asaas: "Asaas",
  };

  return titles[provider] ?? "Provedor desconhecido";
}

function statusLabel(status: string) {
  const labels: Record<string, string> = {
    connected: "Configurado",
    disconnected: "Configurar",
    not_connected: "Não conectado",
    error: "Erro",
    pending_payment: "Aguardando ativação",
    active: "Ativa",
    needs_reconnect: "Reconectar",
    not_configured: "Não configurado",
    pending: "Aguardando",
    qr_required: "QR pendente",
    syncing: "Sincronizando",
    completed: "Sincronizado",
    failed: "Falha na sincronização",
    configured: "Configurado",
    needs_configuration: "Configurar",
  };

  return labels[status] ?? "Status desconhecido";
}

function sourceSyncLabel(value: string | null | undefined) {
  if (!value) {
    return "Aguardando primeira sincronização";
  }

  return new Date(value).toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: displayTimeZone,
  });
}

function formText(formData: FormData, key: string): string {
  return String(formData.get(key) ?? "").trim();
}

function nullableFormText(formData: FormData, key: string): string | null {
  const value = formText(formData, key);

  return value || null;
}

function integrationsNotice(
  searchParams: IntegrationsSearchParams,
): PageNotice | null {
  const notice = searchParams.notice;
  const meta = searchParams.meta;

  if (meta === "connected") {
    return {
      tone: "success",
      title: "Meta conectada",
      message:
        "A conexão foi salva. Selecione BM, Pixel, página e contas de relatório.",
    };
  }

  if (meta === "error") {
    return {
      tone: "warn",
      title: "Falha ao conectar Meta",
      message:
        "Tente conectar novamente ou revise o retorno do OAuth no diagnóstico.",
    };
  }

  const notices: Record<string, PageNotice> = {
    "meta-destination-saved": {
      tone: "success",
      title: "Destino salvo",
      message:
        "Pixel e página principal foram salvos para o envio de conversões.",
    },
    "meta-destination-error": {
      tone: "warn",
      title: "Destino não salvo",
      message: "Não foi possível salvar Pixel e página agora. Tente novamente.",
    },
    "meta-destination-missing": {
      tone: "warn",
      title: "Destino incompleto",
      message: "Selecione BM, Pixel e página antes de salvar.",
    },
    "meta-assets-refreshed": {
      tone: "success",
      title: "Ativos Meta atualizados",
      message:
        "BMs, contas, Pixels e páginas foram salvos para carregamento rápido.",
    },
    "meta-assets-refresh-error": {
      tone: "warn",
      title: "Ativos não atualizados",
      message:
        "Não foi possível sincronizar ativos Meta agora. Tente novamente.",
    },
    "meta-reporting-saved": {
      tone: "success",
      title: "Conta adicionada",
      message: "A conta de anúncio foi adicionada aos relatórios.",
    },
    "meta-reporting-error": {
      tone: "warn",
      title: "Conta não adicionada",
      message: "Não foi possível adicionar a conta aos relatórios agora.",
    },
    "meta-reporting-missing": {
      tone: "warn",
      title: "Conta incompleta",
      message: "Selecione BM e conta de anúncio antes de adicionar.",
    },
    "meta-reporting-status-saved": {
      tone: "success",
      title: "Status atualizado",
      message: "A conta de anúncio foi atualizada nos relatórios.",
    },
    "meta-reporting-status-error": {
      tone: "warn",
      title: "Status não atualizado",
      message: "Não foi possível alterar o status da conta agora.",
    },
    "meta-license-locked": {
      tone: "warn",
      title: "Licença bloqueada",
      message:
        "Alterações estão indisponíveis enquanto a licença estiver bloqueada. Verifique /backoffice/license.",
    },
  };

  return notice ? (notices[notice] ?? null) : null;
}

function metaConnectionTitle(
  status?: MetaAssetsDto["status"] | MetaConnectionDto["status"],
) {
  if (status === "connected") {
    return "Meta conectado";
  }

  if (status === "needs_reconnect") {
    return "Meta precisa reconectar";
  }

  if (status === "error") {
    return "Meta com erro";
  }

  if (status && status !== "not_connected") {
    return "Meta com status desconhecido";
  }

  return "Meta não conectado";
}

function metaAssetsDetail(
  metaAssets: MetaAssetsDto | null,
  state: ResourceResult<MetaAssetsDto | null>["state"],
) {
  if (!metaAssets) {
    return state === "error"
      ? "Não foi possível ler os ativos Meta agora."
      : "Conecte a conta Meta para carregar os ativos.";
  }

  if (metaAssets.status === "not_connected") {
    return "Conecte a conta Meta para carregar BMs, contas de anúncio e Pixels.";
  }

  if (metaAssets.syncError) {
    return metaAssets.syncError;
  }

  if (
    metaAssets.lastSyncedAt &&
    metaAssets.status === "connected" &&
    metaAssets.businesses.length === 0
  ) {
    return "A Meta não retornou nenhum BM para este usuário. Confirme o acesso ao Business Manager e conecte novamente.";
  }

  if (
    metaAssets.lastSyncedAt &&
    metaAssets.businesses.length > 0 &&
    metaAssets.adAccounts.length === 0 &&
    metaAssets.pixels.length === 0 &&
    (metaAssets.pages ?? []).length === 0
  ) {
    return "Os BMs foram carregados, mas o BM selecionado não retornou conta de anúncio, Pixel ou Página. Selecione outro BM ou revise as permissões Meta.";
  }

  if (
    metaAssets.businesses.length === 0 &&
    metaAssets.adAccounts.length === 0 &&
    metaAssets.pixels.length === 0
  ) {
    return "Conta conectada. Clique em Atualizar ativos Meta para buscar BMs, contas, Pixels e páginas.";
  }

  return "Ativos disponíveis para selecionar no próximo passo do fluxo operacional.";
}

function metaLastSyncedAt(metaAssets: MetaAssetsDto | null) {
  if (!metaAssets?.lastSyncedAt) {
    return "Ativos ainda não sincronizados neste workspace.";
  }

  return `Ativos atualizados em ${new Date(
    metaAssets.lastSyncedAt,
  ).toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  })}.`;
}

function pipelineWidth(value: number, maxValue: number) {
  if (maxValue <= 0 || value <= 0) {
    return "0%";
  }

  return `${Math.max(8, Math.round((value / maxValue) * 100))}%`;
}

export default async function IntegrationsPage({
  searchParams,
}: IntegrationsPageProps) {
  const resolvedSearchParams = searchParams ? await searchParams : {};
  const pageNotice = integrationsNotice(resolvedSearchParams);
  const [
    healthResult,
    metaConnectionResult,
    metaAssetsResult,
    pipelineResult,
    workspaceResult,
    metaCapabilitiesResult,
    accountUser,
    licenseStatus,
  ] = await Promise.all([
    getHealth(),
    getMetaConnection(),
    getMetaAssets(),
    getIntegrationPipeline(),
    getCurrentWorkspaceResource(),
    getMetaCapabilities(),
    getAccountUser(),
    fetchLicenseStatus(),
  ]);
  const usesExternalWhatsapp =
    pipelineResult.data?.whatsappSource?.mode === "external";
  const health = healthResult.data;
  const metaConnection = metaConnectionResult.data;
  const metaAssets = metaAssetsResult.data;
  const metaCapabilities = metaCapabilitiesResult.data;
  const legacyMetaConnected = metaConnection?.status === "connected";
  const oauthEnabled =
    metaCapabilitiesResult.state === "real" && metaCapabilities.oauthEnabled;
  const manualEnabled =
    metaCapabilitiesResult.state === "real" && metaCapabilities.manualEnabled;
  const oauthConnected = legacyMetaConnected && oauthEnabled;
  const workspace = workspaceResult.data;
  const isPlatformSupport = workspace?.accessMode === "platform_support";
  const isPlatformOwnerSupport = Boolean(
    isPlatformSupport && workspace?.platformRole === "platform_owner",
  );
  // The Kommo routes are owner-only on the API (members get 403), so the UI
  // only loads them for owners with integration permission.
  const canManageKommo = Boolean(
    workspace &&
      workspace.role === "owner" &&
      workspace.permissions?.canManageIntegrations &&
      (!isPlatformSupport || isPlatformOwnerSupport),
  );
  const kommoViewerId = accountUser?.id ?? null;
  const [
    metaManualResult,
    inboundWebhookResult,
    whatsappConnectionsResult,
    legacyWhatsappInstancesResult,
    kommoSettings,
    pipedriveSettings,
    singleUrlData,
  ] = await Promise.all([
    oauthConnected
      ? getMetaOAuthAdvancedConfiguration()
      : manualEnabled
        ? getMetaManualConfiguration()
        : Promise.resolve({ data: null, state: "empty" } as const),
    getInboundWebhookData(),
    getWhatsappConnections(),
    getLegacyWhatsappInstances(),
    getKommoSettings(
      workspace?.id ?? null,
      canManageKommo && Boolean(kommoViewerId),
    ),
    // Pipedrive routes share the owner-only guard of Kommo.
    getPipedriveSettings(
      workspace?.id ?? null,
      canManageKommo && Boolean(kommoViewerId),
    ),
    // Fase 5.3: cada leitura falha sozinha (uma API antiga não derruba a tela).
    loadSingleUrlData(),
  ]);
  const licenseLocked = Boolean(
    licenseStatus && licenseLockReason(licenseStatus) !== null,
  );
  const inboundWebhookData = inboundWebhookResult.data;
  // Fase 6.3b: atividade das conexões Uazapi BYO e WAHA (as listadas e as
  // pontes das regras de frase, que apontam para a mesma conexão).
  const whatsappConnectionActivities = await getWhatsappConnectionActivities([
    ...whatsappConnectionsResult.data
      .filter((connection) => activityProviders.has(connection.provider))
      .map((connection) => connection.id),
    ...(inboundWebhookData?.connections ?? []).flatMap(
      ({ overview, channels }) =>
        overview.connection.provider === "uazapi" ||
        overview.connection.provider === "waha"
          ? channels.flatMap((channel) =>
              channel.whatsappInstanceId ? [channel.whatsappInstanceId] : [],
            )
          : [],
    ),
  ]);
  const pipeline = pipelineResult.data;
  const isPlatformOperator = Boolean(workspace?.platformRole);
  const workspacePermissionsUnavailable = workspaceResult.state === "error";
  const canManageIntegrations = Boolean(
    workspace?.permissions?.canManageIntegrations,
  );
  const maxPipelineValue = Math.max(
    ...(pipeline?.stages ?? []).map((stage) => stage.value),
    0,
  );
  const hasIntegrationError = [
    healthResult.state,
    metaConnectionResult.state,
    metaAssetsResult.state,
    pipelineResult.state,
    workspaceResult.state,
    metaCapabilitiesResult.state,
    ...(oauthConnected || manualEnabled ? [metaManualResult.state] : []),
    ...(inboundWebhookData?.capabilities.enabled
      ? [inboundWebhookResult.state]
      : []),
  ].includes("error");

  const metaStatus = resolveMetaStatus(
    metaConnection?.status,
    metaAssets?.status,
  );
  const activeReportingAccounts = (metaAssets?.reportingAccounts ?? []).filter(
    (account) => account.active,
  ).length;
  const manualActiveConnections =
    metaManualResult.data?.businessConnections.filter(
      (connection) => connection.status === "active",
    ).length ?? 0;
  const manualActiveReportingAccounts =
    metaManualResult.data?.reportingAccounts.filter((account) => account.active)
      .length ?? 0;
  const manualConfigured = manualActiveConnections > 0;
  const oauthAdvancedEnabled = Boolean(
    oauthConnected && metaManualResult.data?.advancedRoutingEnabled,
  );
  const metaRefreshBusinessId =
    metaAssets?.selection?.businessId &&
    metaAssets.businesses.some(
      (business) => business.id === metaAssets.selection?.businessId,
    )
      ? metaAssets.selection.businessId
      : (metaAssets?.businesses?.[0]?.id ?? "");
  const integrations =
    health?.providers.map((item) => ({
      title: providerTitle(item.provider),
      status: statusLabel(item.status),
      tone: item.status === "connected" ? "" : "warn",
      description:
        item.message ??
        "Credenciais encontradas. Próxima etapa depende do fluxo operacional do provedor.",
      detail: `Verificado em ${new Date(item.checkedAt).toLocaleTimeString(
        "pt-BR",
        {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: displayTimeZone,
        },
      )}`,
    })) ?? [];
  const metaStatusLabel =
    metaAssetsResult.state === "error" && metaConnectionResult.state === "error"
      ? "API indisponível"
      : manualConfigured && metaManualResult.data?.connectionMode === "manual"
        ? "Conectado por token"
        : oauthAdvancedEnabled
          ? "OAuth com destinos por BM"
          : metaStatus
            ? statusLabel(metaStatus)
            : "Meta não conectado";
  const inboundConnectionCount =
    inboundWebhookData?.connections.filter(
      ({ overview }) => overview.connection.status !== "paused",
    ).length ?? 0;
  const legacyWhatsappInstances = legacyWhatsappInstancesResult.data;
  const inboundConnections = inboundWebhookData?.connections ?? [];
  const allInboundChannels = inboundConnections.flatMap(
    ({ channels }) => channels,
  );
  // Kommo/Pipedrive channel bindings (porte do #165): a failed numbers read is
  // "unknown", never "no number" (and must not let saving drop bindings).
  const inboundChannelsUnavailable =
    (inboundWebhookResult.state === "error" && inboundWebhookData === null) ||
    inboundConnections.some(({ channelsState }) => channelsState === "error");
  const inboundConnectionsFor = (provider: string) =>
    inboundConnections.filter(
      ({ overview }) => overview.connection.provider === provider,
    );
  const apiUnavailableForMeta =
    metaAssetsResult.state === "error" &&
    metaConnectionResult.state === "error";
  const metaConnected = !apiUnavailableForMeta && (manualConfigured || metaStatus === "connected");
  const metaNeedsAttention =
    apiUnavailableForMeta ||
    metaStatus === "needs_reconnect" ||
    metaStatus === "error";
  const metaCardLabel = apiUnavailableForMeta
    ? "Não foi possível verificar"
    : metaStatus === "needs_reconnect"
      ? "Reconectar"
      : metaStatus === "error"
        ? "Com erro"
        : metaConnected
          ? "Conectada"
          : "Disponível";
  // Kommo is owner-only on the API: for everyone else the card says so
  // instead of looking like an empty, connectable CRM.
  const kommoCardLoadState =
    workspace && !canManageKommo
      ? ("forbidden" as const)
      : kommoSettings.state;
  const pipedriveCardLoadState =
    workspace && !canManageKommo
      ? ("forbidden" as const)
      : pipedriveSettings.state;

  // Payt has no connection: its rules live in Conversões.
  const paytRules = (inboundWebhookData?.providerRules ?? []).filter(
    (rule) => rule.automationSource === "payt",
  );
  // Fase 6.5: Braip, same base as Payt (only through the single URL).
  const braipRules = (inboundWebhookData?.providerRules ?? []).filter(
    (rule) => rule.automationSource === "braip",
  );
  // Fase 6.7: Yampi, same base as Braip (only through the single URL). Open
  // to every workspace in the student edition (no private-integration gate).
  const yampiRules = (inboundWebhookData?.providerRules ?? []).filter(
    (rule) => rule.automationSource === "yampi",
  );

  // XMAX CRM: no connection, only rules in Conversões (one URL per rule).
  const xmaxRules = (inboundWebhookData?.providerRules ?? []).filter(
    (rule) =>
      rule.automationSource === "xmax" || rule.origin === "automation_xmax",
  );

  // Kinbox (CRM): same model as XMAX, no connection, one URL per rule.
  const kinboxRules = (inboundWebhookData?.providerRules ?? []).filter(
    (rule) =>
      rule.automationSource === "kinbox" || rule.origin === "automation_kinbox",
  );

  // Fase 5.3: URL única (Payt) e URLs por evento (Unnichat e Umbler).
  const singleUrlEnabled = Boolean(singleUrlData.endpoints?.enabled);
  const singleUrlEndpoints = singleUrlData.endpoints?.endpoints ?? [];
  const singleUrlLegacy = singleUrlData.endpoints?.legacyUrls ?? [];
  // A API é a fonte da permissão (membros só leem); a sessão confirma.
  const canManageSingleUrl =
    canManageIntegrations && (singleUrlData.endpoints?.canManage ?? true);
  const singleUrlActions: SingleUrlActions = {
    ensure: ensureIntegrationEndpointAction,
    reveal: revealIntegrationEndpointAction,
    rotate: rotateIntegrationEndpointAction,
    remove: removeIntegrationEndpointAction,
    retry: retryIntegrationEventAction,
    setPublicUrl: setRulePublicUrlAction,
    loadPayload: loadIntegrationEventPayloadAction,
  };
  const paytIntegrationUrl =
    singleUrlEndpoints.find((endpoint) => endpoint.provider === "payt") ??
    null;
  const braipIntegrationUrl =
    singleUrlEndpoints.find((endpoint) => endpoint.provider === "braip") ??
    null;
  const yampiIntegrationUrl =
    singleUrlEndpoints.find((endpoint) => endpoint.provider === "yampi") ??
    null;
  const ruleEventsFor = (origin: string) => [
    ...new Set(
      (inboundWebhookData?.providerRules ?? [])
        .filter(
          (rule) =>
            (rule.origin === origin ||
              (origin === "automation_payt" &&
                rule.automationSource === "payt") ||
              (origin === "automation_braip" &&
                rule.automationSource === "braip") ||
              (origin === "automation_yampi" &&
                rule.automationSource === "yampi")) &&
            rule.conversionRule.active,
        )
        .map((rule) => rule.conversionRule.eventName),
    ),
  ];
  const singleUrlNumberNames = Object.fromEntries(
    inboundConnections
      .flatMap(({ channels }) => channels)
      .map((channel) => [
        channel.id,
        channel.channelName ?? channel.connectedPhone ?? "Número",
      ]),
  );

  const cards = buildIntegrationCards({
    inbound: inboundWebhookData
      ? {
          enabled: inboundWebhookData.capabilities.enabled,
          providers: inboundWebhookData.capabilities.providers,
          connections: inboundConnections.map(({ overview }) => ({
            provider: overview.connection.provider,
            status: overview.connection.status,
          })),
        }
      : null,
    whatsapp: {
      loaded: whatsappConnectionsResult.state !== "error",
      connections: whatsappConnectionsResult.data.map((connection) => ({
        provider: connection.provider,
        status: connection.status,
      })),
      legacyUazapiInstances: usesExternalWhatsapp
        ? 0
        : legacyWhatsappInstances.length + inboundConnectionsFor("uazapi").length,
    },
    payt: {
      loaded:
        Boolean(inboundWebhookData) && inboundWebhookData!.providerRulesEnabled,
      ruleCount: paytRules.length,
      activeRuleCount: paytRules.filter((rule) => rule.conversionRule.active)
        .length,
      integrationUrl: Boolean(paytIntegrationUrl),
    },
    braip: {
      loaded:
        Boolean(inboundWebhookData) && inboundWebhookData!.providerRulesEnabled,
      ruleCount: braipRules.length,
      activeRuleCount: braipRules.filter((rule) => rule.conversionRule.active)
        .length,
      integrationUrl: Boolean(braipIntegrationUrl),
    },
    yampi: {
      loaded:
        Boolean(inboundWebhookData) && inboundWebhookData!.providerRulesEnabled,
      ruleCount: yampiRules.length,
      activeRuleCount: yampiRules.filter((rule) => rule.conversionRule.active)
        .length,
      integrationUrl: Boolean(yampiIntegrationUrl),
    },
    xmax: {
      loaded:
        Boolean(inboundWebhookData) && inboundWebhookData!.providerRulesEnabled,
      ruleCount: xmaxRules.length,
      activeRuleCount: xmaxRules.filter((rule) => rule.conversionRule.active)
        .length,
    },
    kinbox: {
      loaded:
        Boolean(inboundWebhookData) && inboundWebhookData!.providerRulesEnabled,
      ruleCount: kinboxRules.length,
      activeRuleCount: kinboxRules.filter((rule) => rule.conversionRule.active)
        .length,
    },
    crm: {
      kommo: {
        loadState: kommoCardLoadState,
        statuses: kommoSettings.connections.map((connection) => connection.status),
      },
      pipedrive: {
        loadState: pipedriveCardLoadState,
        statuses: pipedriveSettings.connections.map(
          (connection) => connection.status,
        ),
      },
    },
    meta: {
      connected: metaConnected,
      needsAttention: metaNeedsAttention,
      statusLabel: metaCardLabel,
    },
  });
  const initialHubState = integrationsHubInitialState(resolvedSearchParams);

  const rulesLink = {
    label: "Regras de conversão",
    href: "/conversions",
  };

  function whatsappProviderPanel(
    provider: WhatsappProviderId,
    allowCreate = true,
  ) {
    return (
      <WhatsappProviderPanel
        provider={provider}
        allowCreate={allowCreate}
        connections={whatsappConnectionsResult.data}
        canManage={canManageIntegrations}
        createAction={createWhatsappConnectionAction}
        testAction={testWhatsappConnectionAction}
        rotateAction={rotateWhatsappWebhookTokenAction}
        editAction={updateWhatsappConnectionAction}
        loadEditAction={loadWhatsappConnectionForEditAction}
        deleteAction={deleteWhatsappConnectionAction}
        configureWebhookAction={configureWahaWebhookAction}
        licenseLocked={licenseLocked}
        activities={whatsappConnectionActivities}
      />
    );
  }

  function inboundPanel(
    provider: InboundWebhookProviderDto,
    options: { allowCreate?: boolean; scopeDescription?: string } = {},
  ) {
    if (!inboundWebhookData) {
      return (
        <p className="feedback-banner warn" role="status">
          Não foi possível carregar as conexões agora. Atualize a página em
          instantes.
        </p>
      );
    }

    return (
      <InboundWebhookPanel
        provider={provider}
        allowCreate={options.allowCreate}
        scopeDescription={options.scopeDescription}
        canRecover={Boolean(
          workspace?.role === "owner" && workspace?.accessMode === "member",
        )}
        capabilities={inboundWebhookData.capabilities}
        connections={inboundWebhookData.connections}
        providerRules={inboundWebhookData.providerRules}
        providerRulesEnabled={inboundWebhookData.providerRulesEnabled}
        metaConfiguration={metaManualResult.data}
        canManage={canManageIntegrations}
        createAction={createInboundWebhookConnectionAction}
        rotateSecretAction={rotateInboundWebhookSecretAction}
        setConnectionStatusAction={setInboundWebhookConnectionStatusAction}
        removeConnectionAction={removeInboundWebhookConnectionAction}
        createChannelAction={createInboundWebhookChannelAction}
        setChannelStatusAction={setInboundWebhookChannelStatusAction}
        saveRoutesAction={saveInboundWebhookChannelRoutesAction}
        updateGoHighLevelTokenAction={
          updateInboundWebhookGoHighLevelTokenAction
        }
        stevoEventsActions={{
          load: loadStevoReceivedEventsAction,
          loadPayload: loadStevoReceivedEventPayloadAction,
          erase: eraseStevoReceivedEventAction,
        }}
        licenseLocked={licenseLocked}
        instanceActivities={whatsappConnectionActivities}
      />
    );
  }

  const hasWhatsappNumber = inboundConnections.length > 0;
  const automationUrlsPanel = (provider: "unnichat" | "umbler") =>
    singleUrlEnabled ? (
      <div className="integration-modal-stack">
        <AutomationEventUrlsPanel
          provider={provider}
          endpoints={singleUrlEndpoints.filter(
            (endpoint) => endpoint.provider === provider,
          )}
          unattributed={singleUrlData.unattributed[provider]}
          legacyUrls={legacyUrlsFor(singleUrlLegacy, provider)}
          ruleEvents={ruleEventsFor(`automation_${provider}`)}
          canManage={canManageSingleUrl}
          licenseLocked={licenseLocked}
          actions={singleUrlActions}
          numberNames={singleUrlNumberNames}
        />
        {inboundPanel(provider)}
      </div>
    ) : (
      inboundPanel(provider)
    );
  // Fase 6.8 (porte do #183): ROI Chat, uma conexão por número; a URL de
  // cada número recebe a entrada do lead E a compra (regra "Compra no ROI
  // Chat"). Produção direta: nasce enviando, sem passo de liberação.
  const roichatPanel = (
    <div className="integration-modal-stack">
      <div className="integration-modal-note">
        <strong>Uma URL por número, para a entrada e a compra</strong>
        <p className="muted">
          Crie uma conexão para cada número do ROI Chat e cadastre a URL dele
          no ROI Chat. A mesma URL recebe a entrada do lead que veio do anúncio
          e a compra (com <code>event_name: "Purchase"</code>, valor e moeda).
          A compra vira conversão pela regra “Compra no ROI Chat”, em
          Conversões. Com a rota Meta do número configurada, tudo já segue
          para a Meta.
        </p>
      </div>
      {inboundPanel("roichat", {
        scopeDescription:
          "Informe o nome e o número, gere a URL do número e cadastre-a no ROI Chat.",
      })}
    </div>
  );
  // Stevo (WhatsApp não oficial): URL do servidor + API Key. Começa em
  // observação; os leads aparecem em Leads e no CRM com o selo.
  const stevoPanel = (
    <div className="integration-modal-stack">
      <div className="integration-modal-note">
        <strong>Conecte pela URL do servidor e a API Key</strong>
        <p className="muted">
          Conferimos os dados na Stevo e mostramos o número conectado. A conexão
          começa em observação: os leads aparecem em Leads e no CRM com o selo
          “Em observação” e nada vai para a Meta nem para o Google até você
          clicar em “Ativar envio”.
        </p>
      </div>
      {inboundPanel("stevo")}
    </div>
  );
  // GoHighLevel (porte do SaaS e279af76): a conexão recebe a entrada do lead
  // (Workflow da localização); as etapas do Workflow enviam conversões pela
  // URL de cada regra "Etapa no GoHighLevel" (mesmo modelo do Unnichat).
  const goHighLevelPanel = (
    <div className="integration-modal-stack">
      <div className="integration-modal-note">
        <strong>Entrada do lead e conversões das etapas do Workflow</strong>
        <p className="muted">
          Crie uma conexão por localização do GoHighLevel, com o ID da
          localização e o WhatsApp do cliente. A URL da conexão recebe a
          entrada do lead que veio do anúncio. Para enviar as etapas do
          Workflow como conversão (Lead, lead qualificado ou compra), crie uma
          regra “Etapa no GoHighLevel” em Conversões: cada regra tem a própria
          URL, que você cola na ação Webhook (POST) do Workflow. Só conta o
          contato que veio de um anúncio. Com o token do GoHighLevel salvo na
          conexão, a regra também pode converter pela etapa do pipeline da
          oportunidade.
        </p>
      </div>
      {inboundPanel("gohighlevel")}
    </div>
  );
  const paytRulesBlock = (
    <div className="integration-modal-note">
      <strong>Regras de venda</strong>
      <p className="muted">
        Crie uma regra por evento (compra aprovada, Pix/boleto gerado,
        carrinho abandonado), para todos os números ou só para alguns, e, se
        quiser, só para certos produtos. A venda segue para a regra do número
        por onde o comprador chegou.
      </p>
      {hasWhatsappNumber ? (
        <Link
          className="button primary"
          href={
            paytRules.length > 0
              ? "/conversions"
              : "/conversions?nova=automation_payt"
          }
        >
          {paytRules.length > 0
            ? "Gerenciar regras da Payt"
            : "Criar regra de venda da Payt"}
        </Link>
      ) : (
        <>
          <p className="muted">
            Antes, conecte um número de WhatsApp para saber de qual anúncio veio
            cada comprador.
          </p>
          <a className="button" href="#integracao-whatsapp">
            Ir para WhatsApp
          </a>
        </>
      )}
    </div>
  );
  const paytPanel = singleUrlEnabled ? (
    <div className="integration-modal-stack">
      <PaytSingleUrlPanel
        endpoint={paytIntegrationUrl}
        products={singleUrlData.paytProducts}
        unattributed={singleUrlData.unattributed.payt}
        legacyUrls={legacyUrlsFor(singleUrlLegacy, "payt")}
        ruleEvents={ruleEventsFor("automation_payt")}
        canManage={canManageSingleUrl}
        licenseLocked={licenseLocked}
        actions={singleUrlActions}
        numberNames={singleUrlNumberNames}
      />
      {paytRulesBlock}
    </div>
  ) : (
    <div className="integration-modal-stack">
      <div className="integration-modal-note">
        <strong>
          {paytRules.length > 0
            ? `${paytRules.length} ${paytRules.length === 1 ? "regra de venda configurada" : "regras de venda configuradas"}`
            : "Como funciona"}
        </strong>
        <p className="muted">
          A Payt não tem conexão própria. Ela funciona por regra em Conversões:
          cada regra gera uma URL de postback, que você cola na Payt. Quando o
          comprador é um lead que chegou pelo WhatsApp, a venda vai para a Meta
          como conversão do anúncio de origem.
        </p>
        <ol className="integration-steps">
          <li>
            Em Conversões, crie uma regra de venda da Payt (compra aprovada,
            Pix/boleto gerado ou carrinho abandonado).
          </li>
          <li>
            Copie a URL gerada e cole na Payt, em Postback. Ela aparece uma
            única vez.
          </li>
          <li>
            A regra já começa enviando: cada venda reconhecida vai para a Meta
            pelo destino do número do comprador.
          </li>
        </ol>
        {hasWhatsappNumber ? (
          <Link
            className="button primary"
            href={
              paytRules.length > 0
                ? "/conversions"
                : "/conversions?nova=automation_payt"
            }
          >
            {paytRules.length > 0
              ? "Gerenciar regras da Payt"
              : "Criar regra de venda da Payt"}
          </Link>
        ) : (
          <>
            <p className="muted">
              Antes, conecte um número de WhatsApp para saber de qual anúncio
              veio cada comprador.
            </p>
            <a className="button" href="#integracao-whatsapp">
              Ir para WhatsApp
            </a>
          </>
        )}
      </div>
    </div>
  );

  // Fase 6.5: Braip, mesma base da Payt. Só pela URL única da conta (não há
  // URL por regra); o leitor já entra em uso, nada a liberar.
  const braipRulesLink = hasWhatsappNumber ? (
    <Link
      className="button primary"
      href={
        braipRules.length > 0
          ? "/conversions"
          : "/conversions?nova=automation_braip"
      }
    >
      {braipRules.length > 0
        ? "Gerenciar regras da Braip"
        : "Criar regra de venda da Braip"}
    </Link>
  ) : (
    <>
      <p className="muted">
        Antes, conecte um número de WhatsApp para saber de qual anúncio veio
        cada comprador.
      </p>
      <a className="button" href="#integracao-whatsapp">
        Ir para WhatsApp
      </a>
    </>
  );
  const braipPanel = singleUrlEnabled ? (
    <div className="integration-modal-stack">
      <SalesPlatformSingleUrlPanel
        provider="braip"
        endpoint={braipIntegrationUrl}
        products={singleUrlData.braipProducts}
        unattributed={singleUrlData.unattributed.braip}
        legacyUrls={legacyUrlsFor(singleUrlLegacy, "braip")}
        ruleEvents={ruleEventsFor("automation_braip")}
        canManage={canManageSingleUrl}
        licenseLocked={licenseLocked}
        actions={singleUrlActions}
        numberNames={singleUrlNumberNames}
      />
      <div className="integration-modal-note">
        <strong>Regras de venda</strong>
        <p className="muted">
          Crie uma regra por evento (compra aprovada, boleto/Pix gerado,
          checkout abandonado), para todos os números ou só para alguns, e, se
          quiser, só para certos produtos. A regra já começa enviando: a venda
          segue para a regra do número por onde o comprador chegou.
        </p>
        {braipRulesLink}
      </div>
    </div>
  ) : (
    <div className="integration-modal-stack">
      <div className="integration-modal-note">
        <strong>Como funciona</strong>
        <p className="muted">
          A Braip avisa cada venda numa URL única da conta. Essa URL só existe
          com os webhooks de entrada e as regras de conversão ligados nesta
          instalação; peça a quem administra a instalação para conferir.
        </p>
        {braipRulesLink}
      </div>
    </div>
  );

  // Fase 6.7: Yampi, mesma base da Braip. Só pela URL única da conta (não há
  // URL por regra); o leitor já entra em uso, nada a liberar. Liberada para
  // todos os workspaces.
  const yampiRulesLink = hasWhatsappNumber ? (
    <Link
      className="button primary"
      href={
        yampiRules.length > 0
          ? "/conversions"
          : "/conversions?nova=automation_yampi"
      }
    >
      {yampiRules.length > 0
        ? "Gerenciar regras da Yampi"
        : "Criar regra de venda da Yampi"}
    </Link>
  ) : (
    <>
      <p className="muted">
        Antes, conecte um número de WhatsApp para saber de qual anúncio veio
        cada comprador.
      </p>
      <a className="button" href="#integracao-whatsapp">
        Ir para WhatsApp
      </a>
    </>
  );
  const yampiPanel = singleUrlEnabled ? (
    <div className="integration-modal-stack">
      <SalesPlatformSingleUrlPanel
        provider="yampi"
        endpoint={yampiIntegrationUrl}
        products={singleUrlData.yampiProducts}
        unattributed={singleUrlData.unattributed.yampi}
        legacyUrls={legacyUrlsFor(singleUrlLegacy, "yampi")}
        ruleEvents={ruleEventsFor("automation_yampi")}
        canManage={canManageSingleUrl}
        licenseLocked={licenseLocked}
        actions={singleUrlActions}
        numberNames={singleUrlNumberNames}
      />
      <div className="integration-modal-note">
        <strong>Regras de venda</strong>
        <p className="muted">
          Crie uma regra por evento (pedido pago, pedido aguardando pagamento,
          carrinho abandonado), para todos os números ou só para alguns, e, se
          quiser, só para certos produtos. A regra já começa enviando: a venda
          segue para a regra do número por onde o comprador chegou.
        </p>
        {yampiRulesLink}
      </div>
    </div>
  ) : (
    <div className="integration-modal-stack">
      <div className="integration-modal-note">
        <strong>Como funciona</strong>
        <p className="muted">
          A Yampi avisa cada venda numa URL única da conta. Essa URL só existe
          com os webhooks de entrada e as regras de conversão ligados nesta
          instalação; peça a quem administra a instalação para conferir.
        </p>
        {yampiRulesLink}
      </div>
    </div>
  );

  // XMAX CRM: a regra (uma por evento) gera a URL que a automação da XMAX
  // chama. `?nova=automation_xmax` abre o fluxo de nova regra já na XMAX.
  const xmaxRulesHref =
    xmaxRules.length > 0 ? "/conversions" : "/conversions?nova=automation_xmax";
  const xmaxPanel = (
    <div className="integration-modal-stack">
      <div className="integration-modal-note">
        <strong>
          {xmaxRules.length > 0
            ? `${xmaxRules.length} ${xmaxRules.length === 1 ? "regra configurada" : "regras configuradas"}`
            : "Como funciona"}
        </strong>
        <p className="muted">
          A XMAX não tem conexão própria. Ela funciona por regra em Conversões:
          quando a oportunidade entra numa etapa, a automação da XMAX chama a
          URL da regra e o contato que veio do anúncio vira conversão.
        </p>
        <ol className="muted">
          <li>Crie uma regra por evento, em Conversões.</li>
          <li>Copie a URL da regra.</li>
          <li>
            No CRM da XMAX, na automação &ldquo;oportunidade entrou na
            etapa&rdquo;, chame essa URL (POST).
          </li>
        </ol>
        <XmaxPayloadExample />
        <Link className="button primary" href={xmaxRulesHref}>
          {xmaxRules.length > 0
            ? "Gerenciar regras da XMAX"
            : "Configurar regra da XMAX"}
        </Link>
      </div>
    </div>
  );

  // Kinbox (CRM): sem conexão própria; o painel leva à regra em Conversões.
  const kinboxRulesHref =
    kinboxRules.length > 0
      ? "/conversions"
      : "/conversions?nova=automation_kinbox";
  const kinboxPanel = <KinboxHubPanel ruleCount={kinboxRules.length} />;

  const uazapiPanel = (
    <div className="integration-modal-stack">
      {whatsappProviderPanel("uazapi_byo")}
      {!usesExternalWhatsapp ? (
        <div className="surface-panel whatsapp-instance-panel">
          <span className="eyebrow">Instância por variável de ambiente</span>
          <h2>Instância Uazapi (BYO)</h2>
          <p className="muted">
            Esta edição também lê uma instância Uazapi configurada pelo
            administrador na configuração da API. Não há marketplace de
            instâncias nem cobrança dentro do painel.
          </p>
          <div className="metric-grid compact">
            <div className="metric-card">
              <span className="micro-label">Status Uazapi</span>
              <strong>
                {statusLabel(
                  health?.providers.find(
                    (item) => item.provider === "uazapi_byo",
                  )?.status ?? "not_configured",
                )}
              </strong>
            </div>
            <div className="metric-card">
              <span className="micro-label">Webhooks recebidos</span>
              <strong>
                {inboundConnectionCount > 0
                  ? `${inboundConnectionCount} webhook${inboundConnectionCount === 1 ? "" : "s"}`
                  : "Nenhum webhook ativo"}
              </strong>
            </div>
          </div>
          {legacyWhatsappInstancesResult.state === "error" ? (
            <p className="muted">Não foi possível carregar instâncias.</p>
          ) : legacyWhatsappInstances.length > 0 ? (
            <div className="inbound-connection-list">
              {legacyWhatsappInstances.map((instance) => (
                <div className="inbound-connection-body" key={instance.id}>
                  <strong>{instance.name}</strong>
                  <span>{instance.providerInstanceId ?? instance.id}</span>
                  <span>{statusLabel(instance.billingStatus)}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {inboundConnectionsFor("uazapi").length > 0
        ? inboundPanel("uazapi", {
            allowCreate: false,
            scopeDescription:
              "Conexões recebidas da Uazapi: confira os números e escolha quais canais enviam conversões.",
          })
        : null}
    </div>
  );

  const crmUnavailableNote = (crmName: string) => (
    <div className="integration-modal-note">
      <strong>Não foi possível carregar o {crmName}</strong>
      <p className="muted">
        Não foi possível confirmar a sua conta agora. Atualize a página em
        instantes.
      </p>
    </div>
  );
  const crmOwnerOnlyNote = (
    <div className="integration-modal-note">
      <strong>Somente o dono da conta conecta CRMs</strong>
      <p className="muted">
        Peça ao dono da conta para conectar ou alterar o CRM. Depois de
        conectado, as conversões passam a valer para todos os números.
      </p>
    </div>
  );

  const metaPanel = (
    <div className="integration-modal-stack integration-meta-domain">
          {oauthEnabled ? (
            <div className="connection-callout integration-meta-oauth">
              <div>
                <span className="micro-label">Login social Facebook</span>
                <strong>
                  {metaStatus === "not_connected"
                    ? "Conectar conta Meta"
                    : metaConnectionTitle(metaStatus)}
                </strong>
                <p className="muted">
                  Use o OAuth oficial para autorizar BM, contas de anúncio e
                  Pixels. O token nasce no backend e fica criptografado.
                </p>
              </div>
              {canManageIntegrations || workspacePermissionsUnavailable ? (
                <div className="meta-connection-actions">
                  {canManageIntegrations ? (
                    <form action={refreshMetaAssets}>
                      <input
                        type="hidden"
                        name="businessId"
                        value={metaRefreshBusinessId}
                      />
                      <SubmitButton
                        disabled={metaStatus !== "connected"}
                        pendingLabel="Atualizando..."
                        statusText="Buscando ativos no Meta e salvando snapshot."
                      >
                        Atualizar ativos Meta
                      </SubmitButton>
                    </form>
                  ) : (
                    <span className="action-note warn">
                      Permissões temporariamente indisponíveis. A API validara a
                      ação ao continuar.
                    </span>
                  )}
                </div>
              ) : (
                <span className="event-chip warn">
                  {workspacePermissionsUnavailable
                    ? "permissões indisponíveis"
                    : "sem permissão"}
                </span>
              )}
            </div>
          ) : manualEnabled ? (
            <div className="connection-callout integration-meta-manual">
              <div>
                <span className="micro-label">Conexão manual Meta</span>
                <strong>Configure a estrutura Meta manualmente</strong>
                <p className="muted">
                  Use o App ID e o token permanente do usuário do sistema.
                  Depois informe manualmente o BM, Pixel, Página e conta de
                  anúncios.
                </p>
              </div>
            </div>
          ) : (
            <div className="connection-callout integration-meta-unavailable">
              <div>
                <span className="micro-label">
                  Configuração Meta indisponível
                </span>
                <strong>Não foi possível confirmar os modos de conexão</strong>
                <p className="muted">
                  Tente novamente quando a configuração da Meta estiver
                  disponível.
                </p>
              </div>
            </div>
          )}
          {oauthEnabled && legacyMetaConnected ? (
            <MetaLoginNotices connection={metaConnection} />
          ) : null}
          {legacyMetaConnected && workspacePermissionsUnavailable ? (
            <div className="connection-callout">
              <div>
                <span className="micro-label">Conta Meta</span>
                <strong>Trocar conta Meta</strong>
                <p className="muted">
                  Aguarde a confirmação das permissões para trocar a conta. A
                  API validara a ação antes de qualquer alteração.
                </p>
              </div>
            </div>
          ) : null}
          <MetaManualConnectionPanel
            workspaceId={metaConnection?.workspaceId ?? workspace?.id ?? ""}
            capabilities={metaCapabilities}
            initialConfiguration={metaManualResult.data}
            legacyConnected={oauthConnected}
            canManage={canManageIntegrations}
            disconnectOAuthAction={disconnectMetaOAuthAction}
            prepareOAuthCredentialAction={
              prepareMetaOAuthAdvancedCredentialAction
            }
            createCredentialAction={createMetaManualCredentialAction}
            discoverAssetsAction={
              oauthConnected
                ? discoverMetaOAuthAdvancedAssetsAction
                : discoverMetaManualAssetsAction
            }
            createConnectionAction={
              oauthConnected
                ? createMetaOAuthAdvancedConnectionAction
                : createMetaManualConnectionAction
            }
            rotateCredentialAction={rotateMetaManualCredentialAction}
            setConnectionStatusAction={
              oauthConnected
                ? setMetaOAuthAdvancedConnectionStatusAction
                : setMetaManualConnectionStatusAction
            }
            testConnectionAction={
              oauthConnected
                ? testMetaOAuthAdvancedConnectionAction
                : testMetaManualConnectionAction
            }
            removeConnectionAction={
              oauthConnected
                ? removeMetaOAuthAdvancedConnectionAction
                : removeMetaManualConnectionAction
            }
            syncHistoryAction={syncMetaManualHistoryAction}
            setAccountDestinationAction={
              oauthConnected
                ? setMetaOAuthAdvancedAccountDestinationAction
                : setMetaManualAccountDestinationAction
            }
            loadAdRoutingAction={
              oauthConnected
                ? getMetaOAuthAdvancedAdRoutingAction
                : getMetaManualAdRoutingAction
            }
            setAdDestinationAction={
              oauthConnected
                ? setMetaOAuthAdvancedAdDestinationAction
                : setMetaManualAdDestinationAction
            }
            setOAuthRoutingAction={setMetaOAuthAdvancedRoutingAction}
            canConnectPalmup={
              canManageIntegrations && workspace?.role === "owner"
            }
            startPalmupConnectAction={startMetaPalmupConnectAction}
            completePalmupConnectAction={completeMetaPalmupConnectAction}
          />
          <div className="metric-grid compact integration-meta-metrics">
            <div className="metric-card">
              <span className="micro-label">Status</span>
              <strong>{metaStatusLabel}</strong>
            </div>
            <div className="metric-card">
              <span className="micro-label">Destino CAPI</span>
              <strong>
                {manualConfigured &&
                metaManualResult.data?.connectionMode === "manual"
                  ? `${metaManualResult.data?.destinations.length ?? 0} configurado(s)`
                  : oauthAdvancedEnabled
                    ? `${metaManualResult.data?.destinations.length ?? 0} por BM`
                    : metaAssets?.conversionDestination
                      ? statusLabel(metaAssets.conversionDestination.status)
                      : "Não configurado"}
              </strong>
            </div>
            <div className="metric-card">
              <span className="micro-label">Contas em relatórios</span>
              <strong>
                {manualConfigured
                  ? manualActiveReportingAccounts
                  : activeReportingAccounts}
              </strong>
            </div>
          </div>
          {!manualConfigured ? (
            <>
              <p className="muted">
                {metaAssetsDetail(metaAssets, metaAssetsResult.state)}
              </p>
              <p className="muted">{metaLastSyncedAt(metaAssets)}</p>
            </>
          ) : null}
          {metaAssets &&
          (oauthConnected ||
            (!manualEnabled && metaCapabilitiesResult.state !== "error")) ? (
            <>
              <div className="meta-config-section">
                <div>
                  <span className="eyebrow">
                    {oauthAdvancedEnabled
                      ? "Rota de retorno"
                      : "Destino de conversão"}
                  </span>
                  <h2>
                    {oauthAdvancedEnabled
                      ? "Pixel e Página do destino principal"
                      : "Pixel e Página Facebook principal"}
                  </h2>
                </div>
                <div className="metric-grid compact">
                  <div className="metric-card">
                    <span className="micro-label">Pixel CAPI</span>
                    <strong>
                      <PresentationMask placeholder="Pixel oculto">
                        {metaAssets.conversionDestination?.pixelName ??
                          "Sem Pixel"}
                      </PresentationMask>
                    </strong>
                  </div>
                  <div className="metric-card">
                    <span className="micro-label">
                      Página Facebook principal
                    </span>
                    <strong>
                      <PresentationMask placeholder="Página oculta">
                        {metaAssets.conversionDestination?.pageName ??
                          "Sem Página"}
                      </PresentationMask>
                    </strong>
                  </div>
                  <div className="metric-card">
                    <span className="micro-label">Status destino</span>
                    <strong>
                      {metaAssets.conversionDestination
                        ? statusLabel(metaAssets.conversionDestination.status)
                        : "Não configurado"}
                    </strong>
                  </div>
                </div>
                {canManageIntegrations && !oauthAdvancedEnabled ? (
                  <MetaConversionDestinationForm
                    assets={metaAssets}
                    action={saveMetaConversionDestination}
                    loadBusinessAssetsAction={loadMetaBusinessDestinationAssets}
                  />
                ) : !oauthAdvancedEnabled ? (
                  <p className="muted">
                    {workspacePermissionsUnavailable
                      ? "Não foi possível confirmar as permissões agora."
                      : "Sem permissão para alterar destino Meta"}
                  </p>
                ) : (
                  <p className="muted">
                    O roteamento por BM está ativo. Este destino volta a ser
                    usado somente ao escolher Usar destino principal.
                  </p>
                )}
              </div>

              {!oauthAdvancedEnabled ? (
                <div className="meta-config-section">
                  <div>
                    <span className="eyebrow">Contas para relatórios</span>
                    <h2>Contas Meta sincronizadas nos relatórios</h2>
                  </div>
                  {canManageIntegrations ? (
                    <MetaReportingAccountsForm
                      assets={metaAssets}
                      action={saveMetaReportingAccount}
                      loadBusinessAssetsAction={loadMetaBusinessReportingAssets}
                      statusAction={setMetaReportingAccountStatus}
                      simulateDeactivationAction={
                        simulateMetaAccountDeactivationAction
                      }
                    />
                  ) : (
                    <p className="muted">
                      {workspacePermissionsUnavailable
                        ? "Não foi possível confirmar as permissões agora."
                        : "Sem permissão para alterar contas de relatório"}
                    </p>
                  )}
                </div>
              ) : null}
            </>
          ) : null}
          <p className="muted integration-domain-note">
            {oauthAdvancedEnabled
              ? "A conexão Meta fica protegida no backend. Cada conta ativa usa o Pixel e a Página vinculados a sua BM."
              : "A conexão Meta fica protegida no backend. Esta tela mostra apenas o destino principal e as contas ativas usadas nos relatórios."}
          </p>
    </div>
  );

  // Z-API and NOD API are "Em breve": no new connections, but a workspace
  // that already has one keeps managing it (existing data is never hidden).
  // WAHA (GoWS) is released: its panel mounts even without a connection.
  const comingSoonPanels: Partial<Record<IntegrationProviderId, ReactNode>> =
    {};
  for (const provider of ["zapi", "nod_api"] as const) {
    if (
      whatsappConnectionsResult.data.some(
        (connection) => connection.provider === provider,
      )
    ) {
      comingSoonPanels[provider] = whatsappProviderPanel(provider, false);
    }
  }

  const panels: Partial<Record<IntegrationProviderId, ReactNode>> = {
    uazapi_byo: uazapiPanel,
    waha: whatsappProviderPanel("waha"),
    ...comingSoonPanels,
    meta_cloud: inboundPanel("meta_cloud"),
    roichat: roichatPanel,
    stevo: stevoPanel,
    gohighlevel: goHighLevelPanel,
    umbler: automationUrlsPanel("umbler"),
    gupshup: inboundPanel("gupshup"),
    data_crazy: inboundPanel("data_crazy"),
    unnichat: automationUrlsPanel("unnichat"),
    payt: paytPanel,
    braip: braipPanel,
    yampi: yampiPanel,
    xmax: xmaxPanel,
    kinbox: kinboxPanel,
    meta: metaPanel,
    kommo:
      workspace && kommoViewerId && canManageKommo ? (
        <div className="integration-modal-stack">
          <KommoCrmManager
            workspaceId={workspace.id}
            viewerId={kommoViewerId}
            connections={kommoSettings.connections}
            loadState={kommoSettings.state}
            allChannels={allInboundChannels}
            channelsUnavailable={inboundChannelsUnavailable}
            canManage={canManageKommo}
            licenseLocked={licenseLocked}
          />
        </div>
      ) : canManageKommo || !workspace ? (
        crmUnavailableNote("Kommo")
      ) : (
        crmOwnerOnlyNote
      ),
    pipedrive:
      workspace && kommoViewerId && canManageKommo ? (
        <div className="integration-modal-stack">
          <PipedriveCrmManager
            workspaceId={workspace.id}
            viewerId={kommoViewerId}
            connections={pipedriveSettings.connections}
            loadState={pipedriveSettings.state}
            allChannels={allInboundChannels}
            channelsUnavailable={inboundChannelsUnavailable}
            canManage={canManageKommo}
            licenseLocked={licenseLocked}
          />
        </div>
      ) : canManageKommo || !workspace ? (
        crmUnavailableNote("Pipedrive")
      ) : (
        crmOwnerOnlyNote
      ),
  };

  // Each panel is rendered inside a Modal next to other children; a keyed
  // Fragment per provider keeps React from warning about an unkeyed list.
  const keyedPanels: typeof panels = Object.fromEntries(
    Object.entries(panels).map(([provider, panel]) => [
      provider,
      <Fragment key={provider}>{panel}</Fragment>,
    ]),
  );

  const inboundErrorBanner =
    inboundWebhookResult.state === "error" ? (
      <div className="feedback-banner warn" role="status">
        <strong>Algumas conexões não carregaram</strong>
        <span>
          Parte das informações está indisponível agora. Atualize a página em
          instantes.
        </span>
      </div>
    ) : null;

  const whatsappIntro = (
    <>
      {inboundErrorBanner}
      {usesExternalWhatsapp ? (
        <div className="surface-panel whatsapp-instance-panel">
          <span className="eyebrow">Integração externa MySQL</span>
          <h2>Dados recebidos por integração externa do MySQL</h2>
          <p className="muted">
            Esta fonte é monitorada pelo conector externo; não há instância ou
            cobrança para configurar neste painel.
          </p>
          <div className="metric-grid compact">
            <div className="metric-card">
              <span className="micro-label">Última sincronização</span>
              <strong>
                {sourceSyncLabel(pipeline?.whatsappSource?.lastSyncCompletedAt)}
              </strong>
            </div>
            <div className="metric-card">
              <span className="micro-label">Status</span>
              <strong>
                {statusLabel(
                  pipeline?.whatsappSource?.lastSyncStatus ?? "pending",
                )}
              </strong>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );

  // Formulários de regra oferecem "Padrão do workspace (X)" e as moedas padrão
  // dos CRMs. Lido por último para manter a ordem das requisições anteriores.
  const currencySettings = await getWorkspaceCurrencySettings();

  return (
    <WorkspaceCurrencyProvider currency={currencySettings?.conversionCurrency}>
    <section className="page-stack page-standard integrations-page">
      <PageBar
        title="Integrações"
        helpLabel="Sobre as integrações"
        help={
          usesExternalWhatsapp
            ? "Acompanhe a origem das conversas, as contas Meta, o CRM e o caminho dos eventos desta conta."
            : "Conecte seus números de WhatsApp, plataformas de atendimento, CRM e a conta de anúncios. Clique em um card para conectar ou gerenciar."
        }
      >
        {isPlatformOperator ? (
          <>
            <span
              className={`status-chip${hasIntegrationError ? " warn" : ""}`}
            >
              {hasIntegrationError ? "API indisponível" : "API conectada"}
            </span>
            <span className="status-chip">
              {integrations.length} provedores
            </span>
          </>
        ) : null}
      </PageBar>

      {workspacePermissionsUnavailable ? (
        <div className="feedback-banner warn" role="alert">
          <strong>Permissões temporariamente indisponíveis</strong>
          <span>
            Não foi possível confirmar as permissões agora. A API validara a
            ação ao continuar.
          </span>
          <a className="button" href="/integrations">
            Tentar novamente
          </a>
        </div>
      ) : null}

      {isPlatformOperator ? (
        <details className="integration-technical-health">
          <summary>
            <span>
              <Activity size={17} aria-hidden="true" />
              Saúde técnica dos provedores
            </span>
            <small>{integrations.length} provedores monitorados</small>
          </summary>
          <div className="integration-grid">
            {integrations.length > 0 ? (
              integrations.map((item) => (
                <article className="integration-card" key={item.title}>
                  <span
                    className={`status-chip${item.tone ? ` ${item.tone}` : ""}`}
                  >
                    {item.status}
                  </span>
                  <div>
                    <span className="micro-label">{item.title}</span>
                    <strong>{item.detail}</strong>
                  </div>
                  <p className="muted">{item.description}</p>
                  <button className="button" type="button">
                    Ver diagnóstico
                  </button>
                </article>
              ))
            ) : (
              <article className="integration-card">
                <span className="status-chip warn">
                  {healthResult.state === "error"
                    ? "API indisponível"
                    : "Sem provedores"}
                </span>
                <div>
                  <span className="micro-label">Integrações</span>
                  <strong>
                    {healthResult.state === "error"
                      ? "Não foi possível carregar integrações"
                      : "Nenhuma integração retornada"}
                  </strong>
                </div>
                <p className="muted">
                  A lista será preenchida somente com provedores retornados pelo
                  backend.
                </p>
              </article>
            )}
          </div>
        </details>
      ) : null}

      <IntegrationsHub
        cards={cards}
        panels={keyedPanels}
        quickLinks={{
          uazapi_byo: [rulesLink],
          nod_api: [rulesLink],
          waha: [rulesLink],
          zapi: [rulesLink],
          meta_cloud: [rulesLink],
          roichat: [rulesLink],
          stevo: [rulesLink],
          gohighlevel: [rulesLink],
          umbler: [rulesLink],
          gupshup: [rulesLink],
          data_crazy: [rulesLink],
          unnichat: [rulesLink],
          payt: [rulesLink],
          braip: [rulesLink],
          yampi: [rulesLink],
          xmax: [
            {
              label:
                xmaxRules.length > 0
                  ? "Gerenciar regras da XMAX"
                  : "Configurar regra da XMAX",
              href: xmaxRulesHref,
            },
          ],
          kinbox: [
            {
              label:
                kinboxRules.length > 0
                  ? "Gerenciar regras do Kinbox"
                  : "Configurar regra do Kinbox",
              href: kinboxRulesHref,
            },
          ],
        }}
        tabIntro={{
          whatsapp: whatsappIntro,
          attendance: inboundErrorBanner,
          crm: !workspace || canManageKommo ? undefined : crmOwnerOnlyNote,
        }}
        initialTab={initialHubState.tab}
        initialProvider={initialHubState.provider}
        notice={
          pageNotice ? (
            <div className={`feedback-banner ${pageNotice.tone}`} role="status">
              <strong>{pageNotice.title}</strong>
              <span>{pageNotice.message}</span>
            </div>
          ) : null
        }
        noticeProvider={initialHubState.provider}
      />

      <section
        className="integration-domain-section integration-flow-domain"
        id="integracao-fluxo"
        aria-labelledby="integration-flow-title"
      >
        <header className="integration-domain-heading">
          <div>
            <h2 id="integration-flow-title">
              Do clique no anúncio ao evento enviado
            </h2>
            <p>
              {pipeline
                ? `${pipeline.rangeLabel} com dados reais do workspace.`
                : "Não foi possível carregar o pipeline operacional agora."}
            </p>
          </div>
          <span className="status-chip">
            {pipeline?.stages.length
              ? `${pipeline.stages.length} etapas`
              : "Sem eventos"}
          </span>
        </header>
        <div className="integration-domain-content integration-flow-content">
          <p className="muted integration-flow-note">
            {pipeline
              ? `${pipeline.rangeLabel} com dados reais do workspace.`
              : "Não foi possível carregar o pipeline operacional agora."}
          </p>
          <div className="funnel-row" aria-label="Pipeline das integrações">
            {pipeline?.stages.length ? (
              pipeline.stages.map((stage) => (
                <div className="funnel-step" key={stage.key}>
                  <span>{stage.label}</span>
                  <strong>{stage.value}</strong>
                  <p>{stage.detail}</p>
                  <div className="signal-bar">
                    <i
                      style={{
                        width: pipelineWidth(stage.value, maxPipelineValue),
                      }}
                    />
                  </div>
                </div>
              ))
            ) : (
              <div className="funnel-step">
                <span>Pipeline</span>
                <strong>
                  {pipelineResult.state === "error"
                    ? "API indisponível"
                    : "Aguardando eventos reais"}
                </strong>
                <div className="signal-bar">
                  <i style={{ width: "0%" }} />
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </section>
    </WorkspaceCurrencyProvider>
  );
}
