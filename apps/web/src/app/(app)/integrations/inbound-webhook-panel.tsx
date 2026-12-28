"use client";

import type {
  InboundWebhookCapabilitiesDto,
  InboundWebhookChannelDto,
  InboundWebhookConnectionOverviewDto,
  InboundWebhookProviderDto,
  MetaManualConfigurationDto,
  ProviderConversionRuleDto,
} from "@wpptrack/shared";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  Copy,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { useState } from "react";
import { PresentationMask } from "../../../components/presentation-mask";
import { displayTimeZone } from "../../../lib/date-time";
import type {
  InboundWebhookActionResult,
  InboundWebhookOneTimeSecret,
} from "./inbound-webhook-actions";
import { InboundWebhookRouteEditor } from "./inbound-webhook-route-editor";
import {
  WhatsappInstanceActivitySummary,
  type WhatsappInstanceActivities,
} from "./whatsapp-instance-activity";
import { InboundWebhookRoutingMode } from "./inbound-webhook-routing-mode";
import { InboundRecoveryPanel } from "./inbound-recovery-panel";
import { MetaCloudAppCredentialsPanel } from "./meta-cloud-app-credentials";
import { MetaCloudWabaSubscriptionPanel } from "./meta-cloud-waba-subscription";
import { GoHighLevelTokenSection } from "./gohighlevel-token-section";
import {
  adUnavailableLabel,
  ctwaDestinationReasonLabel,
  unnichatRouteNotConfiguredLabel,
  unnichatRoutingSourceLabel,
} from "./inbound-webhook-labels";
import { UnnichatEntrySetupPanel } from "./unnichat-setup";
import { RoichatSetupPanel } from "./roichat-setup";
import { stevoDisconnectAlertText } from "./whatsapp-disconnect-alert";
import {
  StevoReceivedEvents,
  type StevoEventsActions,
} from "./stevo-received-events";

type InboundWebhookAction = (
  formData: FormData,
) => Promise<InboundWebhookActionResult>;

export type InboundWebhookConnectionView = {
  overview: InboundWebhookConnectionOverviewDto;
  channels: InboundWebhookChannelDto[];
  detailState?: "real" | "error";
  /**
   * GET /channels of this connection failed (porte do #165): `channels` is
   * empty because it could not be read, never because the connection has no
   * number.
   */
  channelsState?: "real" | "error";
};

export type InboundWebhookPanelProps = {
  capabilities: InboundWebhookCapabilitiesDto;
  connections: InboundWebhookConnectionView[];
  providerRules: ProviderConversionRuleDto[];
  providerRulesEnabled: boolean;
  metaConfiguration: MetaManualConfigurationDto | null;
  canManage: boolean;
  canRecover?: boolean;
  createAction: InboundWebhookAction;
  rotateSecretAction: InboundWebhookAction;
  setConnectionStatusAction: InboundWebhookAction;
  removeConnectionAction: InboundWebhookAction;
  createChannelAction: InboundWebhookAction;
  setChannelStatusAction: InboundWebhookAction;
  saveRoutesAction: InboundWebhookAction;
  /** GoHighLevel: salva/remove o token opcional (só escrita) da conexão. */
  updateGoHighLevelTokenAction?: InboundWebhookAction;
  /** Stevo: listar, ver e apagar os eventos recebidos na URL da conexão. */
  stevoEventsActions?: StevoEventsActions;
  /**
   * Scopes the panel to one platform (Integrations hub modal): only its
   * connections are listed and the create form is fixed to it.
   */
  provider?: InboundWebhookProviderDto;
  /** False hides the create form (e.g. connections bridged from Uazapi). */
  allowCreate?: boolean;
  /**
   * Fase 6.3b (porte do SaaS #126): atividade de cada conexão WhatsApp
   * (Uazapi BYO ou WAHA) por id, mostrada nas pontes das regras de frase.
   */
  instanceActivities?: WhatsappInstanceActivities;
  /** Whether the create form starts open (default: when nothing exists). */
  defaultCreateOpen?: boolean;
  /** Replaces the scoped heading's helper text. */
  scopeDescription?: string;
  /**
   * Client-side hint only (the API stays the authority with HTTP 423): while
   * the license is locked every write control is disabled.
   */
  licenseLocked?: boolean;
};

type PanelNotice = {
  tone: "success" | "error";
  message: string;
};

export function inboundWebhookProviderLabel(provider: string): string {
  const labels: Record<string, string> = {
    data_crazy: "Data Crazy",
    gupshup: "Gupshup",
    meta_cloud: "Meta WhatsApp (Cloud API)",
    umbler: "Umbler Talk",
    unnichat: "Unnichat",
    roichat: "ROI Chat",
    stevo: "Stevo",
    gohighlevel: "GoHighLevel",
    uazapi: "Uazapi",
  };

  return labels[provider] ?? provider;
}

const inboundPasteInstructions: Record<string, string> = {
  data_crazy:
    "No Data Crazy, crie uma automação de mensagem recebida com requisição HTTP POST (JSON) e cole esta URL.",
  gupshup: "Cole esta URL no painel/webhook da Gupshup.",
  meta_cloud:
    "Cole URL e token em App Meta → Configurar webhooks → Verificar e salvar.",
  umbler: "Cole esta URL no painel/webhook da Umbler Talk.",
  unnichat:
    "Cole esta URL na chamada HTTP do fluxo do Unnichat que recebe a conversa do anúncio.",
  roichat:
    "Cole esta URL no webhook deste número no ROI Chat: ela recebe a entrada do lead que veio do anúncio e a compra.",
  stevo:
    "Na Stevo, abra a instância → Configurações → Webhook, cole esta URL, marque MESSAGE, SEND_MESSAGE e LABEL e salve.",
  gohighlevel:
    "No GoHighLevel, crie um Workflow da localização (gatilho de contato/conversa) com a ação Webhook (POST) e cole esta URL: ela recebe a entrada do lead que veio do anúncio.",
};

/**
 * Regras que valem para esta conexão: as presas a ela e as de "Todos os
 * números (todas as conexões)" do mesmo provedor ancoradas em outra conexão
 * (Unnichat, Umbler e ROI Chat criam uma conexão por número).
 */
export function rulesCoveringConnection(
  rules: readonly ProviderConversionRuleDto[],
  connection: { id: string; provider: string },
  connections: readonly { id: string; provider: string }[],
): ProviderConversionRuleDto[] {
  const providerOf = new Map(connections.map((item) => [item.id, item.provider]));
  return rules.filter(
    (rule) =>
      rule.connectionId === connection.id ||
      (rule.crossConnectionScope === true &&
        rule.scope === "all_numbers" &&
        rule.connectionId !== null &&
        providerOf.get(rule.connectionId) === connection.provider),
  );
}

export function inboundPasteInstruction(provider: string): string {
  return (
    inboundPasteInstructions[provider] ??
    `Cole esta URL no painel/webhook da ${inboundWebhookProviderLabel(provider)}.`
  );
}

// Data Crazy nao aceita cadastro manual de numero: o canal nasce do primeiro
// webhook recebido (a API bloqueia o canal provisorio para esse provider).
// Unnichat e ROI Chat tambem nao: o numero do cliente e informado ao criar a
// conexao (uma conexao = um numero = uma URL).
function allowsManualChannelRegistration(provider: string): boolean {
  return (
    provider !== "uazapi" &&
    provider !== "data_crazy" &&
    provider !== "unnichat" &&
    provider !== "roichat" &&
    provider !== "stevo" &&
    provider !== "gohighlevel"
  );
}

// Texto do formulário de criação da conexão, por provedor.
function createDescription(provider: string, allowCreate: boolean): string {
  if (provider === "unnichat") {
    return "Dê um nome e informe o número de WhatsApp atendido pelo Unnichat. A conexão já nasce presa a esse número; só conversas vindas de anúncio (CTWA) viram lead.";
  }
  if (provider === "roichat") {
    return "Dê um nome e informe o número de WhatsApp atendido pelo ROI Chat. Cada número tem a própria URL, que recebe a entrada do lead que veio do anúncio e a compra.";
  }
  if (provider === "stevo") {
    return "Na Stevo, abra Instâncias → o número deste cliente → Visão geral → Dados para integração. Copie o Servidor e a API Key de lá: cada número tem os seus.";
  }
  if (provider === "gohighlevel") {
    return "Dê um nome e informe o ID da localização do GoHighLevel e o WhatsApp do cliente atendido nela. Uma conexão por localização; só contatos vindos de anúncio (CTWA) viram lead.";
  }

  return allowCreate
    ? "Dê um nome e gere a URL desta conexão. Só mensagens vindas de anúncio (CTWA) viram lead."
    : "Confira as conexões e escolha quais canais enviam conversões.";
}

export function InboundWebhookPanel({
  capabilities,
  connections: allConnections,
  providerRules,
  providerRulesEnabled,
  metaConfiguration,
  canManage,
  canRecover = false,
  createAction,
  rotateSecretAction,
  setConnectionStatusAction,
  removeConnectionAction,
  createChannelAction,
  setChannelStatusAction,
  saveRoutesAction,
  updateGoHighLevelTokenAction,
  stevoEventsActions,
  provider: scopedProvider,
  allowCreate = true,
  defaultCreateOpen,
  scopeDescription,
  licenseLocked = false,
  instanceActivities = {},
}: InboundWebhookPanelProps) {
  const router = useRouter();
  const connections = scopedProvider
    ? allConnections.filter(
        ({ overview }) => overview.connection.provider === scopedProvider,
      )
    : allConnections;
  const [createOpen, setCreateOpen] = useState(
    defaultCreateOpen ?? connections.length === 0,
  );
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  const [oneTimeSecret, setOneTimeSecret] =
    useState<InboundWebhookOneTimeSecret | null>(null);
  const [copied, setCopied] = useState(false);
  const [pickedProvider, setPickedProvider] = useState<string | null>(null);
  const creatableProviders = allowCreate
    ? capabilities.providers.filter(
        (provider) =>
          provider.creationEnabled &&
          (!scopedProvider || provider.provider === scopedProvider),
      )
    : [];
  const canCreate =
    canManage && capabilities.enabled && creatableProviders.length > 0;
  const selectedCreateProvider =
    scopedProvider ??
    (creatableProviders.some((item) => item.provider === pickedProvider)
      ? pickedProvider
      : (creatableProviders[0]?.provider ?? null));
  // Inside a hub modal the form is the main content while nothing exists
  // yet: no inner "close" next to the modal's own X.
  const showCreateToggle =
    canCreate && !(scopedProvider && createOpen && connections.length === 0);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (pendingAction) {
      return;
    }

    const form = event.currentTarget;
    setPendingAction("create");
    setNotice(null);
    const result = await createAction(new FormData(form));
    applyResult(result);

    if (result.ok && result.oneTimeSecret) {
      form.reset();
      setOneTimeSecret(result.oneTimeSecret);
      setCopied(false);
      setCreateOpen(false);
      router.refresh();
    }

    setPendingAction(null);
  }

  async function runConnectionAction(
    key: string,
    action: InboundWebhookAction,
    values: Record<string, string>,
  ) {
    if (pendingAction) {
      return;
    }

    const formData = new FormData();
    for (const [name, value] of Object.entries(values)) {
      formData.set(name, value);
    }

    setPendingAction(key);
    setNotice(null);
    const result = await action(formData);
    applyResult(result);

    if (result.ok) {
      if (result.oneTimeSecret) {
        setOneTimeSecret(result.oneTimeSecret);
        setCopied(false);
      }
      router.refresh();
    }

    setPendingAction(null);
  }

  function onRoutesUpdated(result: InboundWebhookActionResult) {
    applyResult(result);
    if (result.ok) {
      router.refresh();
    }
  }

  function applyResult(result: InboundWebhookActionResult) {
    setNotice({
      tone: result.ok ? "success" : "error",
      message: result.message,
    });
  }

  async function copyWebhookUrl() {
    if (!oneTimeSecret) {
      return;
    }

    try {
      await navigator.clipboard.writeText(oneTimeSecret.webhookUrl);
      setCopied(true);
      setNotice({
        tone: "success",
        message: `URL copiada. ${inboundPasteInstruction(oneTimeSecret.provider)}`,
      });
    } catch {
      setNotice({
        tone: "error",
        message: "Não foi possível copiar automaticamente. Selecione a URL.",
      });
    }
  }

  async function copyVerifyToken() {
    if (!oneTimeSecret) {
      return;
    }

    try {
      await navigator.clipboard.writeText(oneTimeSecret.verifyToken ?? "");
      setNotice({
        tone: "success",
        message: "Token de verificação copiado.",
      });
    } catch {
      setNotice({
        tone: "error",
        message: "Não foi possível copiar automaticamente. Selecione o token.",
      });
    }
  }

  return (
    <section className="surface-panel inbound-webhook-panel">
      <div className="inbound-webhook-heading">
        {scopedProvider ? (
          <div>
            <span className="eyebrow">Conexões</span>
            <h2>
              {connections.length > 0
                ? `Suas conexões ${inboundWebhookProviderLabel(scopedProvider)}`
                : `Conectar ${inboundWebhookProviderLabel(scopedProvider)}`}
            </h2>
            <p className="muted">
              {scopeDescription ??
                createDescription(scopedProvider, allowCreate)}
            </p>
          </div>
        ) : (
          <div>
            <span className="eyebrow">Fontes de mensagens</span>
            <h2>Webhooks de entrada</h2>
            <p className="muted">
              Configure Umbler Talk, Gupshup, Data Crazy ou Meta WhatsApp (Cloud
              API). Cada conexão gera uma URL própria; só mensagens vindas de
              anúncio (CTWA) viram lead.
            </p>
          </div>
        )}
        {showCreateToggle ? (
          <button
            className="button"
            type="button"
            onClick={() => setCreateOpen((current) => !current)}
            aria-expanded={createOpen}
          >
            {createOpen ? (
              <X size={16} aria-hidden="true" />
            ) : (
              <Plus size={16} aria-hidden="true" />
            )}
            {createOpen
              ? scopedProvider
                ? "Cancelar"
                : "Fechar"
              : "Adicionar conexão"}
          </button>
        ) : canCreate ? null : (
          <span className="status-chip">
            {!capabilities.enabled
              ? "Indisponível"
              : canManage && !allowCreate
                ? "Gerenciar"
                : "Somente leitura"}
          </span>
        )}
      </div>

      <fieldset className="license-lock-scope" disabled={licenseLocked}>
      {licenseLocked && canManage ? (
        <p className="action-note warn" role="status">
          Licença bloqueada: criar, alterar e remover conexões está
          indisponível. Verifique /backoffice/license.
        </p>
      ) : null}
      {createOpen && canCreate ? (
        <form
          className={`inbound-webhook-create${selectedCreateProvider === "unnichat" || selectedCreateProvider === "roichat" || selectedCreateProvider === "gohighlevel" || selectedCreateProvider === "stevo" ? " has-phone" : ""}`}
          onSubmit={handleCreate}
        >
          {scopedProvider ? (
            <input type="hidden" name="provider" value={scopedProvider} />
          ) : (
            <label>
              <span className="field-label">Plataforma</span>
              <select
                name="provider"
                value={selectedCreateProvider ?? ""}
                onChange={(event) => setPickedProvider(event.target.value)}
                disabled={
                  pendingAction === "create" || creatableProviders.length === 0
                }
              >
                {creatableProviders.map((provider) => (
                  <option key={provider.provider} value={provider.provider}>
                    {inboundWebhookProviderLabel(provider.provider)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span className="field-label">
              {selectedCreateProvider === "stevo"
                ? "Nome da conexão (opcional)"
                : "Nome da conexão"}
            </span>
            <input
              name="displayName"
              minLength={2}
              maxLength={120}
              placeholder={
                selectedCreateProvider === "stevo"
                  ? "Em branco, usamos o nome do WhatsApp"
                  : "Ex.: Comercial - unidade 1"
              }
              required={selectedCreateProvider !== "stevo"}
              disabled={pendingAction === "create"}
            />
          </label>
          {selectedCreateProvider === "unnichat" ? (
            <label>
              <span className="field-label">Número de WhatsApp do cliente</span>
              <input
                name="connectedPhone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                minLength={8}
                maxLength={32}
                placeholder="Ex.: +55 11 99999-0001"
                required
                aria-describedby="unnichat-whatsapp-help"
                disabled={pendingAction === "create"}
              />
              <span id="unnichat-whatsapp-help" className="field-help muted">
                É o número atendido pelo Unnichat (o seu), com DDI e DDD. Nunca
                o telefone do lead. Para dois números, crie duas conexões.
              </span>
            </label>
          ) : null}
          {selectedCreateProvider === "stevo" ? (
            <>
              <label>
                <span className="field-label">Servidor</span>
                <input
                  name="serverUrl"
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={255}
                  placeholder="Ex.: sm-exemplo.stevo.chat"
                  required
                  disabled={pendingAction === "create"}
                />
              </label>
              <label>
                <span className="field-label">API Key</span>
                <input
                  name="apiKey"
                  aria-label="API Key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={512}
                  required
                  aria-describedby="stevo-api-key-help"
                  disabled={pendingAction === "create"}
                />
                <span id="stevo-api-key-help" className="field-help muted">
                  É a chave deste número, não a chave geral (stevo_sk_…). Fica
                  guardada com criptografia e não volta a aparecer.
                </span>
              </label>
            </>
          ) : null}
          {selectedCreateProvider === "roichat" ? (
            <label>
              <span className="field-label">Número de WhatsApp do cliente</span>
              <input
                name="connectedPhone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                minLength={8}
                maxLength={32}
                placeholder="Ex.: +55 11 99999-0001"
                required
                aria-describedby="roichat-whatsapp-help"
                disabled={pendingAction === "create"}
              />
              <span id="roichat-whatsapp-help" className="field-help muted">
                É o número atendido pelo ROI Chat (o seu), com DDI e DDD. Nunca
                o telefone do lead. Um número por conexão: cada número recebe a
                própria URL.
              </span>
            </label>
          ) : null}
          {selectedCreateProvider === "gohighlevel" ? (
            <>
              <label>
                <span className="field-label">
                  ID da localização (Location ID)
                </span>
                <input
                  name="providerChannelId"
                  autoComplete="off"
                  minLength={1}
                  maxLength={255}
                  required
                  aria-describedby="gohighlevel-location-help"
                  disabled={pendingAction === "create"}
                />
                <span id="gohighlevel-location-help" className="field-help muted">
                  No GoHighLevel, em Settings → Business Profile (Location
                  ID). É o location.id que o Workflow envia.
                </span>
              </label>
              <label>
                <span className="field-label">Número de WhatsApp do cliente</span>
                <input
                  name="connectedPhone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  minLength={8}
                  maxLength={32}
                  placeholder="Ex.: +55 11 99999-0001"
                  required
                  aria-describedby="gohighlevel-whatsapp-help"
                  disabled={pendingAction === "create"}
                />
                <span id="gohighlevel-whatsapp-help" className="field-help muted">
                  É o WhatsApp atendido nesta localização (o seu), com DDI e
                  DDD. Nunca o telefone do lead. Para outra localização, crie
                  outra conexão.
                </span>
              </label>
            </>
          ) : null}
          <button
            className="button primary"
            type="submit"
            disabled={
              licenseLocked ||
              pendingAction === "create" ||
              creatableProviders.length === 0
            }
          >
            <Webhook size={16} aria-hidden="true" />
            {selectedCreateProvider === "stevo"
              ? pendingAction === "create"
                ? "Validando..."
                : "Validar e conectar"
              : pendingAction === "create"
                ? "Criando..."
                : "Gerar webhook"}
          </button>
        </form>
      ) : null}

      {oneTimeSecret ? (
        <InboundWebhookOneTimeSecretPanel
          secret={oneTimeSecret}
          urlCopied={copied}
          onCopyUrl={copyWebhookUrl}
          onCopyVerifyToken={copyVerifyToken}
          onDismiss={() => setOneTimeSecret(null)}
        />
      ) : null}
      {oneTimeSecret?.provider === "unnichat" ? (
        <UnnichatEntrySetupPanel />
      ) : null}
      {oneTimeSecret?.provider === "roichat" ? <RoichatSetupPanel /> : null}

      {notice ? (
        <div
          className={`feedback-banner ${notice.tone}`}
          role={notice.tone === "error" ? "alert" : "status"}
        >
          <span>{notice.message}</span>
        </div>
      ) : null}

      <div className="inbound-connection-list">
        {connections.length === 0 ? (
          <div className="inbound-empty-state">
            <Webhook size={20} aria-hidden="true" />
            <div>
              <strong>Nenhum webhook configurado</strong>
              <p className="muted">
                Crie uma conexão para começar a receber os eventos.
              </p>
            </div>
          </div>
        ) : (
          connections.map(({ overview, channels, detailState, channelsState }) => {
            const connection = overview.connection;
            const connectionPending = pendingAction?.includes(connection.id);
            // Fase 6.3b (SaaS #126): a ponte da Uazapi/WAHA só leva as regras
            // de frase; o lead de anúncio entra direto pela conexão WhatsApp,
            // então os contadores de entrada desta conexão não são medidos.
            const isBridged =
              connection.provider === "uazapi" ||
              connection.provider === "waha";
            const bridgedInstanceIds = isBridged
              ? [
                  ...new Set(
                    channels.flatMap((channel) =>
                      channel.whatsappInstanceId
                        ? [channel.whatsappInstanceId]
                        : [],
                    ),
                  ),
                ]
              : [];

            return (
              <details className="inbound-connection" key={connection.id}>
                <summary>
                  <div className="inbound-connection-identity">
                    <span
                      className={`status-dot ${connection.status !== "paused" ? "active" : ""}`}
                      aria-hidden="true"
                    />
                    <div>
                      <strong>
                        <PresentationMask placeholder="Conexão WhatsApp">
                          {connection.displayName}
                        </PresentationMask>
                      </strong>
                      <span>
                        {inboundWebhookProviderLabel(connection.provider)}
                        {/* Stevo em observação: o selo ao lado já diz. */}
                        {connection.provider === "stevo" &&
                        connection.status === "observation"
                          ? null
                          : ` - ${connectionStatusLabel(connection.status)}`}
                        {connection.stevo &&
                        (connection.stevo.profileName ||
                          connection.stevo.instanceNumber) ? (
                          <PresentationMask placeholder="Número oculto">
                            {` - ${[
                              connection.stevo.profileName,
                              connection.stevo.instanceNumber,
                            ]
                              .filter(Boolean)
                              .join(" · ")}`}
                          </PresentationMask>
                        ) : null}
                      </span>
                    </div>
                  </div>
                  <div className="inbound-connection-health">
                    {connection.disconnectAlert ? (
                      <span className="event-chip bad">Desconectado</span>
                    ) : null}
                    {connection.provider === "stevo" &&
                    connection.status === "observation" ? (
                      <span className="event-chip neutral">Em observação</span>
                    ) : null}
                    <span className="inbound-connection-signal">
                      {overview.counters.eligibleRouted} roteados
                    </span>
                    {overview.counters.eligibleUnresolved > 0 ? (
                      <span className="inbound-connection-signal warn">
                        {overview.counters.eligibleUnresolved} pendentes
                      </span>
                    ) : null}
                    <span>{channels.length} canal(is)</span>
                    <span>
                      Última entrega:{" "}
                      {formatDateTime(connection.lastDeliveryAt)}
                    </span>
                  </div>
                </summary>

                <div className="inbound-connection-body">
                  {stevoDisconnectAlertText(connection.disconnectAlert) ? (
                    <p
                      className="action-note warn whatsapp-disconnect-alert"
                      role="alert"
                    >
                      {stevoDisconnectAlertText(connection.disconnectAlert)}
                    </p>
                  ) : null}
                  {connection.status === "production" ? (
                    <div className="feedback-banner success" role="status">
                      <Send size={16} aria-hidden="true" />
                      <span>
                        Envio automático ativo somente nos canais habilitados.
                      </span>
                    </div>
                  ) : null}
                  {detailState === "error" ? (
                    <p className="action-note warn">
                      Parte dos dados desta conexão está temporariamente
                      indisponível.
                    </p>
                  ) : null}
                  <div className="inbound-counter-grid">
                    <ObservationCounter
                      label="CTWA roteado"
                      value={overview.counters.eligibleRouted}
                      tone="success"
                    />
                    <ObservationCounter
                      label="CTWA pendente"
                      value={
                        isBridged ? null : overview.counters.eligibleUnresolved
                      }
                      tone="warn"
                    />
                    <ObservationCounter
                      label="Sem CTWA"
                      value={isBridged ? null : overview.counters.ignoredNoCtwa}
                    />
                    <ObservationCounter
                      label="Duplicados"
                      value={isBridged ? null : overview.counters.duplicate}
                    />
                    <ObservationCounter
                      label="Inválidos"
                      value={isBridged ? null : overview.counters.invalid}
                      tone="error"
                    />
                  </div>
                  {isBridged ? (
                    <p className="muted inbound-counter-note">
                      O lead de anúncio entra pela conexão WhatsApp; pendentes,
                      sem CTWA, duplicados e inválidos não são medidos nesta
                      conexão.
                    </p>
                  ) : null}
                  {bridgedInstanceIds.map((whatsappInstanceId) => (
                    <section
                      className="inbound-instance-activity"
                      aria-label="Atividade do número WhatsApp"
                      key={whatsappInstanceId}
                    >
                      <span className="micro-label">Atividade do número</span>
                      <WhatsappInstanceActivitySummary
                        view={instanceActivities[whatsappInstanceId]}
                        whatsappInstanceId={whatsappInstanceId}
                      />
                    </section>
                  ))}

                  {connection.provider === "meta_cloud" ? <p>Com a conexão enviando, cada novo CTWA de um canal ativo e com rota válida vai para a Meta. CTWA roteado não significa enviado. O histórico anterior não é reenviado automaticamente.</p> : null}
                  {connection.provider === "meta_cloud" ? (
                    <MetaCloudAppCredentialsPanel
                      connectionId={connection.id}
                      metaApp={connection.metaApp}
                      canManage={canManage}
                      licenseLocked={licenseLocked}
                    />
                  ) : null}
                  {connection.provider === "meta_cloud" ? (
                    <MetaCloudWabaSubscriptionPanel
                      connectionId={connection.id}
                      canManage={canManage}
                      licenseLocked={licenseLocked}
                    />
                  ) : null}
                  {connection.provider === "gohighlevel" &&
                  updateGoHighLevelTokenAction ? (
                    <GoHighLevelTokenSection
                      configured={
                        connection.goHighLevel?.tokenConfigured === true
                      }
                      canManage={canManage && !licenseLocked}
                      pending={pendingAction === `ghl-token-${connection.id}`}
                      onSave={(token) =>
                        runConnectionAction(
                          `ghl-token-${connection.id}`,
                          updateGoHighLevelTokenAction,
                          { connectionId: connection.id, token },
                        )
                      }
                      onRemove={() =>
                        runConnectionAction(
                          `ghl-token-${connection.id}`,
                          updateGoHighLevelTokenAction,
                          { connectionId: connection.id, remove: "1" },
                        )
                      }
                    />
                  ) : null}
                  {canManage ? (
                    <div className="inbound-connection-actions">
                      {connection.status === "observation" &&
                      capabilities.productionEnabled ? (
                        <button
                          className="button primary"
                          type="button"
                          disabled={Boolean(connectionPending)}
                          onClick={() => {
                            if (
                              window.confirm(
                                connection.provider === "stevo"
                                  ? "Ativar esta conexão? Os próximos leads do anúncio serão enviados assim que a Meta estiver conectada."
                                  : "Ativar o envio desta conexão? Apenas canais ativos e com rota válida enviarão novos eventos.",
                              )
                            ) {
                              void runConnectionAction(
                                `production-${connection.id}`,
                                setConnectionStatusAction,
                                {
                                  connectionId: connection.id,
                                  status: "production",
                                },
                              );
                            }
                          }}
                        >
                          <Send size={15} aria-hidden="true" />
                          Ativar envio
                        </button>
                      ) : null}
                      {/* Fase 6.1c (produção direta): sem "voltar para
                          observação"; para parar o envio, Pausar conexão. */}
                      <button
                        className="button"
                        type="button"
                        disabled={Boolean(connectionPending)}
                        onClick={() =>
                          runConnectionAction(
                            `status-${connection.id}`,
                            setConnectionStatusAction,
                            {
                              connectionId: connection.id,
                              // Fase 6.1c: retomar volta a enviar.
                              status:
                                connection.status === "paused"
                                  ? capabilities.productionEnabled &&
                                    // Stevo que o dono nunca ativou volta
                                    // para observação, sem enviar.
                                    (connection.provider !== "stevo" ||
                                      connection.productionActivatedAt !== null)
                                    ? "production"
                                    : "observation"
                                  : "paused",
                            },
                          )
                        }
                      >
                        {connection.status === "paused" ? (
                          <Play size={15} aria-hidden="true" />
                        ) : (
                          <Pause size={15} aria-hidden="true" />
                        )}
                        {connection.status === "paused"
                          ? "Retomar conexão"
                          : "Pausar conexão"}
                      </button>
                      {connection.provider === "uazapi" ||
                      connection.provider === "waha" ? (
                        // Porte do #105 do SaaS (com a ponte WAHA): a ponte
                        // recebe pelo webhook da conexão WhatsApp.
                        <span className="muted">
                          Esta conexão recebe pelo webhook da conexão
                          WhatsApp; gerar URL aqui não se aplica.
                        </span>
                      ) : (
                        <button
                          className="button"
                          type="button"
                          disabled={Boolean(connectionPending)}
                          onClick={() => {
                            if (
                              window.confirm(
                                "Gerar uma nova URL inválida a URL atual. Continuar?",
                              )
                            ) {
                              void runConnectionAction(
                                `rotate-${connection.id}`,
                                rotateSecretAction,
                                { connectionId: connection.id },
                              );
                            }
                          }}
                        >
                          <RefreshCw size={15} aria-hidden="true" />
                          Gerar nova URL
                        </button>
                      )}
                      <button
                        className="button danger"
                        type="button"
                        disabled={Boolean(connectionPending)}
                        onClick={() => {
                          if (
                            window.confirm(
                              "Remover a conexão? O histórico observado será preservado.",
                            )
                          ) {
                            void runConnectionAction(
                              `remove-${connection.id}`,
                              removeConnectionAction,
                              { connectionId: connection.id },
                            );
                          }
                        }}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                        Remover
                      </button>
                    </div>
                  ) : null}

                  <div className="inbound-channel-list">
                    <div className="inbound-channel-heading">
                      <span>Canal</span>
                      <span>Número conectado</span>
                      <span>Prontidão</span>
                      <span>Último evento</span>
                    </div>
                    {canManage &&
                    allowsManualChannelRegistration(connection.provider) ? (
                      <ChannelCreateForm
                        connectionId={connection.id}
                        pending={
                          pendingAction === `create-channel-${connection.id}`
                        }
                        onCreate={(values) =>
                          runConnectionAction(
                            `create-channel-${connection.id}`,
                            createChannelAction,
                            values,
                          )
                        }
                      />
                    ) : null}
                    {channels.length === 0 && channelsState === "error" ? (
                      <p className="action-note warn inbound-channel-empty">
                        Não foi possível carregar os números desta conexão
                        agora. Recarregue a página em instantes.
                      </p>
                    ) : channels.length === 0 ? (
                      <p className="muted inbound-channel-empty">
                        {connection.provider === "data_crazy"
                          ? "O canal aparece sozinho quando o primeiro webhook do Data Crazy chegar; a partir daí ele já envia e pode receber regras."
                          : connection.provider === "stevo"
                            ? "O número aparece aqui depois que a conexão é conferida na Stevo. Se não aparecer, remova a conexão e conecte de novo."
                            : connection.provider === "unnichat"
                            ? "Esta conexão ainda não tem o número do cliente. Remova-a e crie de novo informando o número de WhatsApp atendido pelo Unnichat."
                            : connection.provider === "roichat"
                              ? "Esta conexão ainda não tem o número do cliente. Remova-a e crie de novo informando o número de WhatsApp atendido pelo ROI Chat."
                              : "Nenhum canal cadastrado ainda. Cadastre o número conectado para criar as regras de conversão antes do primeiro lead chegar."}
                      </p>
                    ) : (
                      channels.map((channel) => {
                        const readiness = channel.readiness;

                        return (
                          <details className="inbound-channel" key={channel.id}>
                            <summary>
                              <strong>
                                <PresentationMask placeholder="Canal oculto">
                                  {channel.channelName ?? "Canal sem nome"}
                                </PresentationMask>
                              </strong>
                              <span>
                                <PresentationMask placeholder="Número oculto">
                                  {channel.connectedPhone}
                                </PresentationMask>
                              </span>
                              <div className="inbound-readiness-summary">
                                <span
                                  className={`event-chip ${waitingForMeta(connection.provider, readiness) ? "warn" : readinessChipTone(readiness.state)}`}
                                >
                                  {waitingForMeta(connection.provider, readiness)
                                    ? "Aguardando a Meta"
                                    : readinessStateLabel(readiness.state)}
                                </span>
                                <small>
                                  Canal {channelStatusLabel(channel.status)}
                                </small>
                              </div>
                              <span>{formatDateTime(channel.lastSeenAt)}</span>
                            </summary>
                            <div className="inbound-channel-body">
                              <ChannelReadiness readiness={readiness} />
                              {canManage ? (
                                <div className="inbound-channel-actions">
                                  <button
                                    className="button"
                                    type="button"
                                    disabled={Boolean(
                                      pendingAction?.includes(channel.id),
                                    )}
                                    onClick={() => {
                                      const activating =
                                        channel.status !== "active";

                                      if (
                                        activating &&
                                        connection.status === "production" &&
                                        !window.confirm(
                                          "Ativar o envio deste canal? Novos CTWA com rota válida poderão ser enviados automaticamente.",
                                        )
                                      ) {
                                        return;
                                      }

                                      void runConnectionAction(
                                        `channel-${channel.id}`,
                                        setChannelStatusAction,
                                        {
                                          channelId: channel.id,
                                          status:
                                            channel.status === "active"
                                              ? "paused"
                                              : "active",
                                        },
                                      );
                                    }}
                                  >
                                    {channel.status === "active" ? (
                                      <Pause size={15} aria-hidden="true" />
                                    ) : (
                                      <Play size={15} aria-hidden="true" />
                                    )}
                                    {channel.status === "active"
                                      ? "Pausar envio"
                                      : "Ativar envio"}
                                  </button>
                                </div>
                              ) : null}
                              {canRecover && connection.provider === "meta_cloud" ? <InboundRecoveryPanel connectionId={connection.id} channelId={channel.id} connectionName={connection.displayName} /> : null}
                              {connection.provider === "unnichat" ? (
                                <InboundWebhookRoutingMode
                                  channel={channel}
                                  metaConfiguration={metaConfiguration}
                                  canManage={canManage}
                                  saveAction={saveRoutesAction}
                                  onUpdated={onRoutesUpdated}
                                />
                              ) : (
                                <InboundWebhookRouteEditor
                                  channel={channel}
                                  metaConfiguration={metaConfiguration}
                                  canManage={canManage}
                                  saveAction={saveRoutesAction}
                                  onUpdated={onRoutesUpdated}
                                />
                              )}
                            </div>
                          </details>
                        );
                      })
                    )}
                  </div>

                  {connection.provider === "umbler" ||
                  connection.provider === "unnichat" ||
                  connection.provider === "roichat" ? (
                    <section className="provider-conversion-summary">
                      <div className="provider-conversion-summary-icon">
                        <Settings2 size={18} aria-hidden="true" />
                      </div>
                      <div className="provider-conversion-summary-copy">
                        <span className="eyebrow">Gatilhos de conversão</span>
                        <strong>
                          {
                            rulesCoveringConnection(
                              providerRules,
                              connection,
                              allConnections.map(
                                (item) => item.overview.connection,
                              ),
                            ).length
                          }{" "}
                          regra(s) nesta conexão
                        </strong>
                        <span>
                          Crie e revise as regras na tela Conversões.
                        </span>
                      </div>
                      <span
                        className={`event-chip ${
                          providerRulesEnabled ? "success" : "warn"
                        }`}
                      >
                        {providerRulesEnabled
                          ? "Regras disponíveis"
                          : "Regras indisponíveis"}
                      </span>
                      <Link
                        className="button"
                        href="/conversions"
                      >
                        <Settings2 size={15} aria-hidden="true" />
                        Abrir Conversões
                      </Link>
                    </section>
                  ) : null}
                  {connection.provider === "stevo" && stevoEventsActions ? (
                    <StevoReceivedEvents
                      connectionId={connection.id}
                      canManage={canManage}
                      actions={stevoEventsActions}
                    />
                  ) : null}
                </div>
              </details>
            );
          })
        )}
      </div>
      </fieldset>
    </section>
  );
}

export function InboundWebhookOneTimeSecretPanel({
  secret,
  urlCopied,
  onCopyUrl,
  onCopyVerifyToken,
  onDismiss,
}: {
  secret: InboundWebhookOneTimeSecret;
  urlCopied: boolean;
  onCopyUrl: () => void;
  onCopyVerifyToken: () => void;
  onDismiss: () => void;
}) {
  const providerLabel = inboundWebhookProviderLabel(secret.provider);
  const providerPreposition = secret.provider === "data_crazy" ||
    secret.provider === "unnichat" ||
    secret.provider === "roichat"
      ? "no"
      : "na";
  const showVerifyToken = secret.provider === "meta_cloud";

  return (
    <div
      className="inbound-webhook-secret"
      data-presentation-sensitive-action="true"
    >
      <div className="inbound-webhook-secret-heading">
        <div>
          <span className="micro-label">
            {showVerifyToken
              ? "URL e token exibidos uma única vez"
              : "URL exibida uma única vez"}
          </span>
          {secret.stevo &&
          (secret.stevo.profileName || secret.stevo.instanceNumber) ? (
            <span className="status-chip success">
              Conectado:{" "}
              {[secret.stevo.profileName, secret.stevo.instanceNumber]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : null}
          <strong>
            {secret.provider === "stevo"
              ? "Cadastre esta URL nos Webhooks da sua instância agora"
              : `Cadastre este webhook ${providerPreposition} ${providerLabel} agora`}
          </strong>
          {secret.provider === "stevo" ? (
            <ol className="provider-conversion-payload-steps">
              <li>Na Stevo, abra a instância → Configurações → Webhook.</li>
              <li>Cole a URL abaixo.</li>
              <li>Marque MESSAGE, SEND_MESSAGE e LABEL.</li>
              <li>Salve.</li>
            </ol>
          ) : (
            <p className="muted">{inboundPasteInstruction(secret.provider)}</p>
          )}
        </div>
        <button
          className="icon-button"
          type="button"
          title={showVerifyToken ? "Ocultar URL e token" : "Ocultar URL"}
          aria-label={showVerifyToken ? "Ocultar URL e token" : "Ocultar URL"}
          onClick={onDismiss}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="inbound-webhook-secret-field">
        <span className="micro-label">URL de callback</span>
        <div className="inbound-webhook-secret-field-row">
          <input
            readOnly
            value={secret.webhookUrl}
            aria-label={`URL privada do webhook ${providerLabel}`}
            data-presentation-sensitive-field="true"
          />
          <button className="button" type="button" onClick={onCopyUrl}>
            {urlCopied ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            {urlCopied ? "Copiada" : "Copiar URL"}
          </button>
        </div>
      </div>

      {showVerifyToken ? (
        <div className="inbound-webhook-secret-field">
          <span className="micro-label">
            Verify token (token de verificação)
          </span>
          <div className="inbound-webhook-secret-field-row">
            <input
              readOnly
              value={secret.verifyToken ?? ""}
              aria-label="Token de verificação Meta"
              data-presentation-sensitive-field="true"
            />
            <button
              className="button"
              type="button"
              onClick={onCopyVerifyToken}
            >
              <Copy size={16} aria-hidden="true" />
              Copiar token
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ChannelCreateForm({
  connectionId,
  pending,
  onCreate,
}: {
  connectionId: string;
  pending: boolean;
  onCreate: (values: Record<string, string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [connectedPhone, setConnectedPhone] = useState("");
  const [channelName, setChannelName] = useState("");

  if (!open) {
    return (
      <button
        className="button inbound-channel-create-toggle"
        type="button"
        onClick={() => setOpen(true)}
      >
        <Plus size={15} aria-hidden="true" />
        Cadastrar canal/número
      </button>
    );
  }

  return (
    <form
      className="inbound-channel-create-form"
      onSubmit={(event) => {
        event.preventDefault();
        onCreate({ connectionId, connectedPhone, channelName });
        setConnectedPhone("");
        setChannelName("");
        setOpen(false);
      }}
    >
      <label>
        <span className="field-label">Número conectado</span>
        <input
          value={connectedPhone}
          onChange={(event) => setConnectedPhone(event.target.value)}
          placeholder="Ex.: (11) 99999-8888"
          inputMode="tel"
          minLength={8}
          maxLength={32}
          required
          disabled={pending}
        />
      </label>
      <label>
        <span className="field-label">Nome do canal (opcional)</span>
        <input
          value={channelName}
          onChange={(event) => setChannelName(event.target.value)}
          maxLength={160}
          placeholder="Ex.: Comercial - unidade 1"
          disabled={pending}
        />
      </label>
      <button className="button primary" type="submit" disabled={pending}>
        <Plus size={15} aria-hidden="true" />
        {pending ? "Cadastrando..." : "Cadastrar canal"}
      </button>
      <button
        className="button"
        type="button"
        onClick={() => setOpen(false)}
        disabled={pending}
      >
        Cancelar
      </button>
    </form>
  );
}

function ObservationCounter({
  label,
  tone = "",
  value,
}: {
  label: string;
  tone?: "" | "success" | "warn" | "error";
  /** `null` = the provider does not measure this counter. */
  value: number | null;
}) {
  if (value === null) {
    return (
      <div className="inbound-counter unmeasured" data-measured="false">
        <span>{label}</span>
        <strong>Não medido</strong>
      </div>
    );
  }

  return (
    <div className={`inbound-counter${tone ? ` ${tone}` : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function ChannelReadiness({
  readiness,
}: {
  readiness: InboundWebhookChannelDto["readiness"];
}) {
  const ready = readiness.state === "ready" || readiness.state === "complete";
  const destination = readiness.routingSource
    ? readiness.ctwaDestinationReadiness
    : undefined;

  return (
    <section
      className="inbound-readiness"
      aria-label="Prontidão operacional do canal"
    >
      <div className="inbound-readiness-heading">
        <div className="inbound-readiness-title">
          {ready ? (
            <ShieldCheck className="success" size={18} aria-hidden="true" />
          ) : (
            <AlertTriangle className="warn" size={18} aria-hidden="true" />
          )}
          <div>
            <span className="micro-label">Prontidão do canal</span>
            <strong>{readinessStateLabel(readiness.state)}</strong>
          </div>
        </div>
        {readiness.nextPayloadExpiresAt ? (
          <span className="inbound-readiness-expiry">
            Próxima expiração:{" "}
            <strong>{formatDateTime(readiness.nextPayloadExpiresAt)}</strong>
          </span>
        ) : null}
      </div>

      <div className="inbound-readiness-metrics">
        <ReadinessMetric
          label="Rotas válidas"
          value={`${readiness.validRouteCount}/${readiness.routeCount}`}
        />
        <ReadinessMetric label="CTWA observados" value={readiness.totalCtwa} />
        <ReadinessMetric
          label="Roteados preservados"
          value={readiness.retainedRoutedCtwa}
          tone={readiness.retainedRoutedCtwa > 0 ? "success" : ""}
        />
        <ReadinessMetric
          label="CTWA pendentes"
          value={readiness.unresolvedCtwa}
          tone={readiness.unresolvedCtwa > 0 ? "warn" : ""}
        />
      </div>

      {readiness.routingSource ? (
        <p className="muted inbound-readiness-routing">
          Roteamento Meta:{" "}
          <strong>
            {unnichatRoutingSourceLabel(readiness.routingSource)}
          </strong>
        </p>
      ) : null}
      {destination?.status === "verified" ? (
        <p className="inbound-readiness-clear inbound-readiness-destination">
          <Check size={14} aria-hidden="true" /> Destino Meta verificado: um
          único par de página e pixel para a conversa sem ID do anúncio.
        </p>
      ) : null}
      {destination?.status === "not_ready" ? (
        <p className="action-note warn inbound-readiness-destination">
          {ctwaDestinationReasonLabel(destination.reason)}
        </p>
      ) : null}

      {readiness.blockers.length > 0 ? (
        <ul className="inbound-readiness-blockers">
          {readiness.blockers.map((blocker) => (
            <li key={blocker}>{readinessBlockerLabel(blocker, readiness)}</li>
          ))}
        </ul>
      ) : (
        <p className="inbound-readiness-clear">
          Rota e payload preservado prontos para a revisão operacional.
        </p>
      )}
      <p className="muted">
        Com a conexão e o canal enviando, cada novo CTWA com rota pronta vai
        para a Meta. CTWA anteriores à ativação não são enviados
        automaticamente.
      </p>

      {readiness.alreadyMaterializedCtwa > 0 ? (
        <p className="muted inbound-readiness-materialized">
          {readiness.alreadyMaterializedCtwa} CTWA já materializado(s).
        </p>
      ) : null}
    </section>
  );
}

function ReadinessMetric({
  label,
  tone = "",
  value,
}: {
  label: string;
  tone?: "" | "success" | "warn";
  value: number | string;
}) {
  return (
    <div className={`inbound-readiness-metric${tone ? ` ${tone}` : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

/** Stevo receives before the Meta is connected: not a blocked number. */
function waitingForMeta(
  provider: string,
  readiness: InboundWebhookChannelDto["readiness"],
) {
  return (
    provider === "stevo" &&
    readiness.state === "blocked" &&
    readiness.blockers.includes("route_not_configured") &&
    !readiness.blockers.includes("connection_paused") &&
    !readiness.blockers.includes("channel_paused")
  );
}

function readinessStateLabel(
  state: InboundWebhookChannelDto["readiness"]["state"],
) {
  const labels = {
    waiting: "Aguardando CTWA",
    blocked: "Bloqueado",
    partial: "Prontidão parcial",
    ready: "Rota pronta",
    complete: "Concluído",
  } as const;

  return labels[state];
}

function readinessChipTone(
  state: InboundWebhookChannelDto["readiness"]["state"],
) {
  if (state === "ready" || state === "complete") {
    return "";
  }

  return state === "blocked" ? "bad" : "warn";
}

function readinessBlockerLabel(
  blocker: InboundWebhookChannelDto["readiness"]["blockers"][number],
  readiness: InboundWebhookChannelDto["readiness"],
) {
  const labels = {
    connection_paused: "A conexão de webhook está pausada.",
    channel_paused: "Este canal está pausado.",
    route_not_configured: readiness.routingSource
      ? unnichatRouteNotConfiguredLabel(readiness)
      : "Configure ao menos uma rota Meta para este canal.",
    route_not_valid: "Existe uma rota Meta que precisa ser validada novamente.",
    ctwa_not_observed: "Nenhum CTWA foi observado neste canal.",
    ctwa_unresolved: readiness.unresolvedCtwa === 1
      ? "1 CTWA aguarda uma rota Meta exata."
      : `${readiness.unresolvedCtwa} CTWA aguardam uma rota Meta exata.`,
    ctwa_ad_unavailable: adUnavailableLabel(readiness.adUnavailableCtwa ?? 0),
    payload_unavailable: `${readiness.payloadUnavailableCtwa} CTWA não possuem mais payload disponível.`,
    payload_expiring_soon:
      "O payload preservado mais próximo expira em menos de 48 horas.",
    // Porte do #179: "Bloqueado" sempre com motivo.
    ctwa_send_failed: `${readiness.sendFailedCtwa ?? 0} CTWA falharam ou foram ignorados no envio e não entram em um novo envio automático.`,
    ctwa_in_progress: `${readiness.inProgressCtwa ?? 0} CTWA estão sendo processados agora. Aguarde alguns minutos e atualize a página.`,
    ctwa_not_eligible: `${readiness.notEligibleCtwa ?? 0} CTWA foram descartados pela triagem (por exemplo, mensagem enviada pelo próprio número ou lead fora do rastreamento) e não serão enviados à Meta. Nenhuma ação é necessária.`,
  } as const;

  return labels[blocker];
}

function channelStatusLabel(status: InboundWebhookChannelDto["status"]) {
  if (status === "active") {
    return "habilitado";
  }

  if (status === "paused") {
    return "pausado";
  }

  return "descoberto";
}

function connectionStatusLabel(
  status: InboundWebhookConnectionOverviewDto["connection"]["status"],
) {
  if (status === "production") {
    return "Envio automático";
  }

  if (status === "observation") {
    return "Envio desligado";
  }

  return "Pausada";
}

function formatDateTime(value: string | null): string {
  if (!value) {
    return "Ainda não recebida";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Data indisponível";
  }

  return date.toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: displayTimeZone,
  });
}
