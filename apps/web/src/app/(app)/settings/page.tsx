import type {
  ConversionEventNameDto,
  CurrentWorkspaceDto,
  FunnelConfigurationDto,
  WorkspaceOpsAlertSettings,
  WorkspaceInviteDto,
  WorkspaceMemberDto,
} from "@wpptrack/shared";
import { workspaceOpsAlertSettingsSchema } from "@wpptrack/shared";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import {
  Bell,
  Building2,
  ChevronDown,
  Coins,
  Link2,
  ShieldCheck,
  UserPlus,
  UsersRound,
  Workflow,
} from "lucide-react";
import {
  BackofficeActionForm,
  type BackofficeActionState,
} from "../../../components/backoffice-action-form";
import { CopyLinkButton } from "../../../components/copy-link-button";
import { LinkResultActionForm } from "../../../components/link-result-action-form";
import { OpsAlertPhonesEditor } from "../../../components/ops-alert-phones-editor";
import { PendingSubmitButton } from "../../../components/pending-submit-button";
import { HelpTip } from "../../../components/help-tip";
import { PageBar } from "../../../components/page-bar";
import { PresentationMask } from "../../../components/presentation-mask";
import { TeamActionButton } from "../../../components/team-action-button";
import { displayTimeZone } from "../../../lib/date-time";
import { serverApiFetch } from "../../../lib/server-api";
import { getCurrentWorkspace } from "../../../lib/current-workspace";
import {
  getAdAccountCurrencies,
  getWorkspaceCurrencySettings,
} from "../../../lib/currency-settings";
import { CurrencySettingsSection } from "./currency-settings-section";
import {
  ReportLinkSettingsSection,
  getWorkspaceReportLinks,
} from "./report-link-settings-section";
import { saveOpsAlertSettingsAction } from "./ops-alert-settings-actions";
type AccountUserDto = {
  id: string;
  email: string;
  name: string | null;
  authProvider: string;
  emailVerifiedAt: string | null;
};

type AccountSettingsResult = {
  user: AccountUserDto | null;
  state: "real" | "error";
};

type WorkspaceOpsAlertSettingsDto = WorkspaceOpsAlertSettings;

type OpsAlertSettingsResult = {
  settings: WorkspaceOpsAlertSettingsDto | null;
  workspaceId: string | null;
  state: "real" | "forbidden" | "error";
};

const opsAlertSettingsDefaults: Pick<
  WorkspaceOpsAlertSettingsDto,
  | "enabled"
  | "alertPhonesE164"
  | "alertPhoneE164"
  | "disconnectAlerts"
  | "webhookSilenceAlerts"
  | "silenceThresholdHours"
  | "debounceHours"
> = {
  enabled: false,
  alertPhonesE164: [],
  alertPhoneE164: null,
  disconnectAlerts: true,
  webhookSilenceAlerts: true,
  silenceThresholdHours: 24,
  debounceHours: 6,
};

function defaultOpsAlertSettings(
  workspaceId: string,
): WorkspaceOpsAlertSettingsDto {
  return workspaceOpsAlertSettingsSchema.parse({
    id: null,
    workspaceId,
    ...opsAlertSettingsDefaults,
    createdAt: null,
    updatedAt: null,
  });
}

type FunnelConfigurationResult = {
  configuration: FunnelConfigurationDto;
  state: "real" | "error";
};

type WorkspaceSettingsResult = {
  workspace: CurrentWorkspaceDto | null;
  members: WorkspaceMemberDto[];
  invites: WorkspaceInviteDto[];
  state: "real" | "empty" | "error";
};

const eventsWithCommercialValue = new Set<ConversionEventNameDto>([
  "Purchase",
  "OrderCreated",
]);

function settingsActionState(
  status: BackofficeActionState["status"],
  message: string,
): BackofficeActionState {
  return {
    status,
    message,
    nonce: Date.now(),
  };
}

function eventSupportsCommercialValue(eventName: string): boolean {
  return eventsWithCommercialValue.has(eventName as ConversionEventNameDto);
}

function workspaceRoleLabel(role: WorkspaceMemberDto["role"]): string {
  if (role === "owner") {
    return "Owner";
  }

  if (role === "admin") {
    return "Administrador";
  }

  return "Analista";
}

function workspaceRoleDescription(
  role: WorkspaceMemberDto["role"],
  canManageMembers = false,
): string {
  if (role === "owner") {
    return "Equipe, integrações e cobrança";
  }

  if (role === "admin") {
    return canManageMembers
      ? "Operação, integrações e gestão da equipe"
      : "Operação e integrações";
  }

  return "Leads e relatórios";
}

function initials(name: string | null, email: string): string {
  const source = name?.trim() || email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);

  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

function parseMoneyToCents(value: FormDataEntryValue | null): number | null {
  const raw = String(value ?? "").trim();

  if (!raw) {
    return null;
  }

  const normalized = raw.includes(",")
    ? raw.replace(/\./g, "").replace(",", ".")
    : raw;
  const amount = Number(normalized);

  return Number.isFinite(amount) && amount > 0
    ? Math.round(amount * 100)
    : null;
}

function moneyInputValue(valueCents: number | null | undefined): string {
  return valueCents == null
    ? ""
    : (valueCents / 100).toFixed(2).replace(".", ",");
}

async function getAccountSettings(): Promise<AccountSettingsResult> {
  try {
    const account = await serverApiFetch<{ user: AccountUserDto }>("/auth/me");

    return {
      user: account.user,
      state: "real",
    };
  } catch {
    return {
      user: null,
      state: "error",
    };
  }
}

async function getOpsAlertSettings(): Promise<OpsAlertSettingsResult> {
  let workspaceId: string | null = null;

  try {
    const workspace = await getCurrentWorkspace();
    workspaceId = workspace.id;

    if (!workspace.permissions.canManageWorkspaceSettings) {
      return { settings: null, state: "forbidden", workspaceId: workspace.id };
    }

    const payload = await serverApiFetch<unknown>(
      `/workspaces/${encodeURIComponent(workspace.id)}/ops-alerts/settings`,
    );
    const parsed = workspaceOpsAlertSettingsSchema.safeParse(payload);
    const settings = parsed.success
      ? parsed.data
      : defaultOpsAlertSettings(workspace.id);

    return { settings, state: "real", workspaceId: workspace.id };
  } catch {
    return { settings: null, state: "error", workspaceId };
  }
}

async function getFunnelConfiguration(): Promise<FunnelConfigurationResult> {
  try {
    const configuration = await serverApiFetch<FunnelConfigurationDto>(
      "/conversion-rules/funnel",
    );

    return {
      configuration,
      state: "real",
    };
  } catch {
    return {
      configuration: { stages: [] },
      state: "error",
    };
  }
}

async function getWorkspaceSettings(): Promise<WorkspaceSettingsResult> {
  try {
    const [workspace, members, invites] = await Promise.all([
      getCurrentWorkspace(),
      serverApiFetch<WorkspaceMemberDto[]>("/workspaces/current/members"),
      serverApiFetch<WorkspaceInviteDto[]>("/workspaces/current/invites"),
    ]);

    return {
      workspace,
      members,
      invites,
      state: members.length > 0 ? "real" : "empty",
    };
  } catch {
    return {
      workspace: null,
      members: [],
      invites: [],
      state: "error",
    };
  }
}

function shortDate(value: string): string {
  return new Date(value).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    timeZone: displayTimeZone,
    year: "numeric",
  });
}

function inviteStatusLabel(status: WorkspaceInviteDto["status"]): string {
  if (status === "sent") {
    return "Enviado";
  }

  if (status === "failed") {
    return "Falha no envio";
  }

  if (status === "accepted") {
    return "Aceito";
  }

  if (status === "revoked") {
    return "Revogado";
  }

  if (status === "expired") {
    return "Expirado";
  }

  return "Pendente";
}

async function saveFunnelConfiguration(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  "use server";

  const eventNames = formData
    .getAll("stageEventName")
    .map((value) => String(value).trim())
    .filter(Boolean);

  if (eventNames.length === 0) {
    return settingsActionState(
      "error",
      "Nenhuma etapa de funil foi encontrada.",
    );
  }

  const stages = eventNames.map((eventName, index) => ({
    eventName,
    label: String(formData.get(`stageLabel:${eventName}`) ?? "").trim(),
    position:
      Number(formData.get(`stagePosition:${eventName}`) ?? index + 1) ||
      index + 1,
    visible: formData.get(`stageVisible:${eventName}`) === "on",
    defaultValueCents: eventSupportsCommercialValue(eventName)
      ? parseMoneyToCents(formData.get(`stageValue:${eventName}`))
      : null,
    defaultCurrency: eventSupportsCommercialValue(eventName)
      ? // "" = padrão do workspace (null: herda a moeda das conversões).
        String(formData.get(`stageCurrency:${eventName}`) ?? "")
          .trim()
          .toUpperCase() || null
      : null,
    defaultContentName: eventSupportsCommercialValue(eventName)
      ? String(formData.get(`stageProduct:${eventName}`) ?? "").trim() || null
      : null,
  }));

  try {
    await serverApiFetch("/conversion-rules/funnel", {
      method: "PUT",
      body: JSON.stringify({ stages }),
    });
    revalidatePath("/settings");
    revalidatePath("/overview");
    revalidatePath("/reports");
    revalidatePath("/events");

    return settingsActionState("success", "Jornada do funil atualizada.");
  } catch {
    return settingsActionState("error", "Não foi possível salvar o funil.");
  }
}

async function createWorkspaceInvite(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  "use server";

  const email = String(formData.get("email") ?? "").trim();
  const role = String(formData.get("role") ?? "member");

  if (!email) {
    return settingsActionState("error", "Informe o email do novo membro.");
  }

  try {
    const invite = await serverApiFetch<WorkspaceInviteDto>(
      "/workspaces/current/invites",
      {
        method: "POST",
        body: JSON.stringify({ email, role }),
      },
    );
    revalidatePath("/settings");

    return {
      status: "success",
      message: "Convite criado para a equipe.",
      nonce: Date.now(),
      acceptUrl: invite.acceptUrl,
    };
  } catch {
    return settingsActionState("error", "Não foi possível criar o convite.");
  }
}

async function updateWorkspaceMemberRole(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  "use server";

  const memberId = String(formData.get("memberId") ?? "").trim();
  const role = String(formData.get("role") ?? "member");

  if (!memberId) {
    return settingsActionState("error", "Membro não identificado.");
  }

  try {
    await serverApiFetch(`/workspaces/current/members/${memberId}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    });
    revalidatePath("/settings");
    return settingsActionState("success", "Nível de acesso atualizado.");
  } catch {
    return settingsActionState("error", "Não foi possível alterar o acesso.");
  }
}

async function updateWorkspaceMemberManager(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  "use server";

  const memberId = String(formData.get("memberId") ?? "").trim();
  const canManageMembers = formData.get("canManageMembers") === "on";

  if (!memberId) {
    return settingsActionState("error", "Membro não identificado.");
  }

  try {
    await serverApiFetch(
      `/workspaces/current/members/${memberId}/member-manager`,
      {
        method: "PATCH",
        body: JSON.stringify({ canManageMembers }),
      },
    );
    revalidatePath("/settings");
    return settingsActionState("success", "Gestão da equipe atualizada.");
  } catch {
    return settingsActionState(
      "error",
      "Não foi possível alterar a gestão da equipe.",
    );
  }
}

async function removeWorkspaceMember(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  "use server";

  const memberId = String(formData.get("memberId") ?? "").trim();

  if (!memberId) {
    return settingsActionState("error", "Membro não identificado.");
  }

  try {
    await serverApiFetch(`/workspaces/current/members/${memberId}`, {
      method: "DELETE",
    });
    revalidatePath("/settings");
    return settingsActionState("success", "Membro removido do workspace.");
  } catch {
    return settingsActionState("error", "Não foi possível remover o membro.");
  }
}

async function resendWorkspaceInvite(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  "use server";

  const inviteId = String(formData.get("inviteId") ?? "").trim();

  if (!inviteId) {
    return settingsActionState("error", "Convite não identificado.");
  }

  try {
    const invite = await serverApiFetch<WorkspaceInviteDto>(
      `/workspaces/current/invites/${inviteId}/resend`,
      { method: "POST" },
    );
    revalidatePath("/settings");

    return {
      status: "success",
      message: "Convite renovado.",
      nonce: Date.now(),
      acceptUrl: invite.acceptUrl,
    };
  } catch {
    return settingsActionState("error", "Não foi possível renovar o convite.");
  }
}

async function revokeWorkspaceInvite(
  _previousState: BackofficeActionState,
  formData: FormData,
): Promise<BackofficeActionState> {
  "use server";

  const inviteId = String(formData.get("inviteId") ?? "").trim();

  if (!inviteId) {
    return settingsActionState("error", "Convite não identificado.");
  }

  try {
    await serverApiFetch(`/workspaces/current/invites/${inviteId}`, {
      method: "DELETE",
    });
    revalidatePath("/settings");
    return settingsActionState("success", "Convite revogado.");
  } catch {
    return settingsActionState("error", "Não foi possível revogar o convite.");
  }
}

async function updateWorkspaceProfile(formData: FormData) {
  "use server";

  const name = String(formData.get("workspaceName") ?? "").trim();

  if (!name) {
    return;
  }

  try {
    await serverApiFetch("/workspaces/current", {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
    revalidatePath("/settings");
  } catch {
    return;
  }
}

async function requestEmailVerification() {
  "use server";

  try {
    await serverApiFetch("/auth/email/verification/start", {
      method: "POST",
    });
    revalidatePath("/settings");
  } catch {
    return;
  }
}

export default async function SettingsPage() {
  const [
    workspaceSettings,
    funnelConfiguration,
    accountSettings,
    opsAlertSettings,
    currencySettings,
    adAccountCurrencies,
    reportLinks,
  ] = await Promise.all([
    getWorkspaceSettings(),
    getFunnelConfiguration(),
    getAccountSettings(),
    getOpsAlertSettings(),
    getWorkspaceCurrencySettings(),
    getAdAccountCurrencies(),
    getWorkspaceReportLinks(),
  ]);
  const workspaceConversionCurrency =
    currencySettings?.conversionCurrency ?? "BRL";
  const { workspace, members, invites } = workspaceSettings;
  const accountUser = accountSettings.user;
  const funnelStages = funnelConfiguration.configuration.stages;
  const canManageConversionRules = Boolean(
    workspace?.permissions.canManageIntegrations,
  );
  const isPlatformSupport = workspace?.accessMode === "platform_support";
  const isPlatformOwnerSupport = Boolean(
    isPlatformSupport && workspace?.platformRole === "platform_owner",
  );
  const canManageTeam = Boolean(
    workspace?.permissions.canManageMembers &&
    (!isPlatformSupport || isPlatformOwnerSupport),
  );
  const canGrantMemberManager = Boolean(
    workspace?.permissions.canGrantMemberManager &&
    (!isPlatformSupport || isPlatformOwnerSupport),
  );
  const opsAlertFormValues =
    opsAlertSettings.settings ?? opsAlertSettingsDefaults;
  const opsAlertStatusLabel =
    opsAlertSettings.state === "forbidden"
      ? "Sem permissão"
      : opsAlertSettings.state === "error"
        ? "Indisponível"
        : opsAlertFormValues.enabled
          ? "Ativado"
          : "Desativado";
  const pendingInviteCount = invites.filter((invite) =>
    ["pending", "sent", "failed"].includes(invite.status),
  ).length;
  const visibleFunnelStageCount = funnelStages.filter(
    (stage) => stage.visible,
  ).length;
  const currentAccessLabel = isPlatformSupport
    ? "Suporte da plataforma"
    : workspace
      ? workspaceRoleLabel(workspace.role)
      : "Acesso indisponível";
  const currentAccessDescription = isPlatformSupport
    ? "Acesso interno ao workspace do cliente"
    : workspace
      ? workspaceRoleDescription(
          workspace.role,
          workspace.permissions.canManageMembers,
        )
      : "Não foi possível consultar as permissões";

  return (
    <section className="page-stack page-standard settings-page">
      <PageBar
        title="Configurações"
        helpLabel="Sobre as configurações"
        help="Central de configurações: identidade, equipe e automações organizadas por responsabilidade."
      >
        <span
          className={`status-chip${workspaceSettings.state === "error" || funnelConfiguration.state === "error" ? " warn" : ""}`}
        >
          {workspaceSettings.state === "error" ||
          funnelConfiguration.state === "error"
            ? "API indisponível"
            : "API conectada"}
        </span>
      </PageBar>

      <section
        className="settings-overview"
        aria-labelledby="settings-overview-title"
      >
        <div className="settings-overview-heading">
          <div>
            <h2 id="settings-overview-title">Mapa das configurações</h2>
          </div>
          <span
            className={`status-chip${workspaceSettings.state === "error" ? " warn" : ""}`}
          >
            {workspaceSettings.state === "error"
              ? "Dados indisponíveis"
              : "Acessos protegidos"}
          </span>
        </div>
        <div className="settings-overview-grid">
          <article>
            <span className="settings-overview-icon account" aria-hidden="true">
              <ShieldCheck size={19} />
            </span>
            <span>
              <small>Acesso atual</small>
              <strong>{currentAccessLabel}</strong>
              <span>{currentAccessDescription}</span>
            </span>
          </article>
          <article>
            <span className="settings-overview-icon team" aria-hidden="true">
              <UsersRound size={19} />
            </span>
            <span>
              <small>Equipe</small>
              <strong>
                {members.length} membro{members.length === 1 ? "" : "s"}
              </strong>
              <span>
                {canManageTeam ? "Gestão disponível" : "Somente leitura"}
              </span>
            </span>
          </article>
          <article>
            <span className="settings-overview-icon invite" aria-hidden="true">
              <UserPlus size={19} />
            </span>
            <span>
              <small>Convites</small>
              <strong>
                {pendingInviteCount} pendente
                {pendingInviteCount === 1 ? "" : "s"}
              </strong>
              <span>Envio e reenvio por email</span>
            </span>
          </article>
          <article>
            <span
              className="settings-overview-icon automation"
              aria-hidden="true"
            >
              <Workflow size={19} />
            </span>
            <span>
              <small>Jornada</small>
              <strong>{visibleFunnelStageCount} etapas visíveis</strong>
              <span>As regras de conversão ficam em Conversões</span>
            </span>
          </article>
        </div>
      </section>

      <nav
        className="settings-domain-nav"
        aria-label="Atalhos das configurações"
      >
        <a href="#configuracao-conta">
          <Building2 size={16} aria-hidden="true" />
          Conta
        </a>
        <a href="#configuracao-equipe">
          <UsersRound size={16} aria-hidden="true" />
          Equipe
        </a>
        <a href="#configuracao-conversoes">
          <Workflow size={16} aria-hidden="true" />
          Jornada
        </a>
        <a href="#configuracao-moeda">
          <Coins size={16} aria-hidden="true" />
          Moeda
        </a>
        {reportLinks?.canManage ? (
          <a href="#configuracao-links-relatorio">
            <Link2 size={16} aria-hidden="true" />
            Links de relatório
          </a>
        ) : null}
        <a href="#configuracao-operacao">
          <Bell size={16} aria-hidden="true" />
          Operação
        </a>
      </nav>

      <section
        className="settings-domain-section settings-account-domain"
        id="configuracao-conta"
        aria-labelledby="settings-account-title"
      >
        <div className="settings-domain-heading">
          <span className="settings-domain-number" aria-hidden="true">
            01
          </span>
          <div className="settings-domain-title">
            <h2 id="settings-account-title">Identidade e acesso</h2>
            <HelpTip label="Sobre identidade e acesso">
              Confira a identidade pública do workspace e o acesso da conta
              atual.
            </HelpTip>
          </div>
          <span className={`status-chip${isPlatformSupport ? " neutral" : ""}`}>
            {currentAccessLabel}
          </span>
        </div>

        <div className="surface-panel settings-profile-panel">
          <div className="settings-profile-grid">
            <div className="workspace-profile-section">
              <div className="settings-section-heading">
                <span className="micro-label">Workspace</span>
                <strong>
                  <PresentationMask placeholder="Workspace demonstrativo">
                    {workspace?.name ?? "Workspace indisponível"}
                  </PresentationMask>
                </strong>
                <small>
                  <PresentationMask placeholder="workspace-demonstrativo">
                    {workspace ? workspace.slug : "Dados indisponíveis"}
                  </PresentationMask>
                </small>
              </div>
              <form
                className="workspace-name-form"
                action={updateWorkspaceProfile}
                data-presentation-sensitive-action="true"
              >
                <label>
                  <span>Nome público</span>
                  <input
                    defaultValue={workspace?.name ?? ""}
                    name="workspaceName"
                    data-presentation-sensitive-field="true"
                  />
                </label>
                <button
                  className="button primary"
                  disabled={!workspace?.permissions.canManageWorkspaceSettings}
                  type="submit"
                >
                  Salvar nome
                </button>
              </form>
              <div className="access-summary">
                <span>{currentAccessLabel}</span>
                <small>{currentAccessDescription}</small>
              </div>
            </div>

            <div className="account-profile-section">
              <div className="account-identity">
                <span className="member-avatar" aria-hidden="true">
                  <PresentationMask placeholder="--">
                    {accountUser
                      ? initials(accountUser.name, accountUser.email)
                      : "--"}
                  </PresentationMask>
                </span>
                <span>
                  <strong>
                    <PresentationMask placeholder="Usuário oculto">
                      {accountUser?.name ?? "Conta do usuário"}
                    </PresentationMask>
                  </strong>
                  <small>
                    <PresentationMask placeholder="usuário@exemplo.com">
                      {accountUser?.email ?? "Conta indisponível"}
                    </PresentationMask>
                  </small>
                </span>
              </div>
              <dl className="account-facts">
                <div>
                  <dt>Acesso</dt>
                  <dd>
                    {accountUser?.authProvider === "email"
                      ? "Email e senha"
                      : (accountUser?.authProvider ?? "Indisponível")}
                  </dd>
                </div>
                <div>
                  <dt>Status</dt>
                  <dd>
                    {accountUser?.emailVerifiedAt
                      ? "Email verificado"
                      : "Email pendente"}
                  </dd>
                </div>
              </dl>
              {!accountUser?.emailVerifiedAt ? (
                <form
                  action={requestEmailVerification}
                  data-presentation-sensitive-action="true"
                >
                  <button
                    className="button"
                    disabled={!accountUser}
                    type="submit"
                  >
                    Enviar verificação
                  </button>
                </form>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      <section
        className="settings-domain-section settings-team-domain"
        id="configuracao-equipe"
        aria-labelledby="settings-team-title"
      >
        <div className="settings-domain-heading">
          <span className="settings-domain-number" aria-hidden="true">
            02
          </span>
          <div>
            <h2 id="settings-team-title">Membros e acessos</h2>
            <p>
              {workspaceSettings.state === "error"
                ? "Não foi possível carregar a equipe."
                : `${members.length} usuário${members.length === 1 ? "" : "s"} ativo${members.length === 1 ? "" : "s"}`}
            </p>
          </div>
          <span className={`status-chip${canManageTeam ? "" : " neutral"}`}>
            {canManageTeam ? "Gestão da equipe" : "Somente leitura"}
          </span>
        </div>

        <div className="surface-panel team-settings-panel">
          <div className="team-settings-layout">
            <div className="member-list" aria-label="Membros do workspace">
              {members.length > 0 ? (
                members.map((member) => {
                  const isSelf = member.userId === accountUser?.id;
                  const canManageTarget =
                    canManageTeam &&
                    member.role !== "owner" &&
                    (canGrantMemberManager ||
                      !member.canManageMembers ||
                      isSelf);

                  return (
                    <div className="member-row" key={member.id}>
                      <span className="member-avatar" aria-hidden="true">
                        <PresentationMask placeholder="--">
                          {initials(member.name, member.email)}
                        </PresentationMask>
                      </span>
                      <span className="member-identity">
                        <strong>
                          <PresentationMask placeholder="Usuário oculto">
                            {member.name ?? "Usuário sem nome"}
                          </PresentationMask>
                        </strong>
                        <small>
                          <PresentationMask placeholder="usuário@exemplo.com">
                            {member.email}
                          </PresentationMask>
                        </small>
                      </span>
                      <span className="member-role">
                        <strong>{workspaceRoleLabel(member.role)}</strong>
                        <small>
                          {workspaceRoleDescription(
                            member.role,
                            member.canManageMembers,
                          )}
                        </small>
                        {member.canManageMembers ? (
                          <span className="member-manager-label">
                            Gerencia equipe
                          </span>
                        ) : null}
                      </span>
                      {canManageTarget ? (
                        <div
                          className="member-controls"
                          data-presentation-sensitive-action="true"
                        >
                          <BackofficeActionForm
                            action={updateWorkspaceMemberRole}
                            className="member-role-form"
                          >
                            <input
                              name="memberId"
                              type="hidden"
                              value={member.id}
                            />
                            <label>
                              <span className="sr-only">
                                Nível de acesso de {member.email}
                              </span>
                              <select
                                aria-label={`Nível de acesso de ${member.email}`}
                                defaultValue={member.role}
                                name="role"
                              >
                                <option value="member">Analista</option>
                                <option value="admin">Administrador</option>
                              </select>
                            </label>
                            <TeamActionButton
                              kind="save"
                              label={`Salvar nível de ${member.email}`}
                            />
                          </BackofficeActionForm>
                          {canGrantMemberManager && member.role === "admin" ? (
                            <BackofficeActionForm
                              action={updateWorkspaceMemberManager}
                              className="member-manager-form"
                            >
                              <input
                                name="memberId"
                                type="hidden"
                                value={member.id}
                              />
                              <label className="member-manager-toggle">
                                <input
                                  defaultChecked={member.canManageMembers}
                                  name="canManageMembers"
                                  type="checkbox"
                                />
                                <span>Gerenciar equipe</span>
                              </label>
                              <TeamActionButton
                                kind="shield"
                                label={`Salvar gestão de equipe de ${member.email}`}
                              />
                            </BackofficeActionForm>
                          ) : null}
                          <BackofficeActionForm
                            action={removeWorkspaceMember}
                            className="member-remove-form"
                          >
                            <input
                              name="memberId"
                              type="hidden"
                              value={member.id}
                            />
                            <TeamActionButton
                              confirmMessage={`Remover ${member.email} deste workspace?`}
                              danger
                              kind="remove"
                              label={`Remover ${member.email}`}
                            />
                          </BackofficeActionForm>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              ) : (
                <p className="muted">Nenhum membro retornado pela API.</p>
              )}
            </div>

            <aside className="invite-panel">
              <div>
                <span className="micro-label">Novo acesso</span>
                <strong>Convidar membro</strong>
              </div>
              {canManageTeam ? (
                <div data-presentation-sensitive-action="true">
                  <LinkResultActionForm
                    action={createWorkspaceInvite}
                    className="invite-form"
                    linkField="acceptUrl"
                    resetOnSuccess
                  >
                    <label>
                      <span>Email</span>
                      <input
                        name="email"
                        type="email"
                        placeholder="pessoa@empresa.com"
                        data-presentation-sensitive-field="true"
                      />
                    </label>
                    <label>
                      <span>Nível de acesso</span>
                      <select name="role" defaultValue="member">
                        <option value="member">Analista</option>
                        <option value="admin">Administrador</option>
                      </select>
                    </label>
                    <button className="button primary" type="submit">
                      <UserPlus aria-hidden="true" size={16} strokeWidth={2} />
                      Enviar convite
                    </button>
                  </LinkResultActionForm>
                </div>
              ) : (
                <p className="muted">
                  Apenas gestores da equipe podem convidar.
                </p>
              )}
              <div className="pending-invites">
                <span className="micro-label">Convites</span>
                {invites.length > 0 ? (
                  invites.map((invite) => (
                    <div key={invite.id}>
                      <span>
                        <strong>
                          <PresentationMask placeholder="usuário@exemplo.com">
                            {invite.email}
                          </PresentationMask>
                        </strong>
                        <small>
                          {inviteStatusLabel(invite.status)} |{" "}
                          {workspaceRoleLabel(invite.role)}
                          {["pending", "sent", "failed"].includes(invite.status)
                            ? ` | expira em ${shortDate(invite.expiresAt)}`
                            : ""}
                        </small>
                      </span>
                      {canManageTeam && invite.status !== "accepted" ? (
                        <div
                          className="invite-actions"
                          data-presentation-sensitive-action="true"
                        >
                          <LinkResultActionForm
                            action={resendWorkspaceInvite}
                            linkField="acceptUrl"
                          >
                            <input
                              name="inviteId"
                              type="hidden"
                              value={invite.id}
                            />
                            <PendingSubmitButton
                              className="button ghost compact-button"
                              label="Reenviar"
                              pendingLabel="Enviando..."
                            />
                          </LinkResultActionForm>
                          {invite.acceptUrl ? (
                            <CopyLinkButton url={invite.acceptUrl} />
                          ) : null}
                          {["pending", "sent", "failed"].includes(
                            invite.status,
                          ) ? (
                            <BackofficeActionForm
                              action={revokeWorkspaceInvite}
                            >
                              <input
                                name="inviteId"
                                type="hidden"
                                value={invite.id}
                              />
                              <TeamActionButton
                                confirmMessage={`Revogar o convite de ${invite.email}?`}
                                danger
                                kind="revoke"
                                label={`Revogar convite de ${invite.email}`}
                              />
                            </BackofficeActionForm>
                          ) : null}
                        </div>
                      ) : (
                        <span className="status-chip neutral">
                          {inviteStatusLabel(invite.status)}
                        </span>
                      )}
                    </div>
                  ))
                ) : (
                  <small>Nenhum convite registrado</small>
                )}
              </div>
            </aside>
          </div>
        </div>
      </section>

      <section
        className="settings-domain-section settings-conversion-domain"
        id="configuracao-conversoes"
        aria-labelledby="settings-conversion-title"
      >
        <div className="settings-domain-heading">
          <span className="settings-domain-number" aria-hidden="true">
            03
          </span>
          <div className="settings-domain-title">
            <h2 id="settings-conversion-title">Jornada</h2>
            <HelpTip label="Sobre a jornada">
              Controle a ordem e o nome das etapas do funil. As regras de
              conversão ficam em <Link href="/conversions">Conversões</Link>.
            </HelpTip>
          </div>
          <span className="status-chip">
            {visibleFunnelStageCount} etapa
            {visibleFunnelStageCount === 1 ? "" : "s"} visíve
            {visibleFunnelStageCount === 1 ? "l" : "is"}
          </span>
        </div>

        <div className="settings-automation-list">
          <details
            className="surface-panel settings-automation-details funnel-settings-panel"
            open={funnelConfiguration.state === "error"}
          >
            <summary>
              <span className="settings-automation-icon" aria-hidden="true">
                <Workflow size={19} />
              </span>
              <span className="settings-automation-copy">
                <span className="eyebrow">Jornada do funil</span>
                <strong>Etapas exibidas nos indicadores</strong>
                <small>
                  Defina a ordem e o nome que o cliente ve em Visão geral e
                  Relatórios.
                </small>
              </span>
              <span
                className={`status-chip${funnelConfiguration.state === "error" ? " warn" : ""}`}
              >
                {funnelConfiguration.state === "error"
                  ? "Configuração indisponível"
                  : `${visibleFunnelStageCount} etapas visíveis`}
              </span>
              <span className="settings-automation-action">
                Configurar
                <ChevronDown size={16} aria-hidden="true" />
              </span>
            </summary>
            <div className="settings-automation-body">
              {canManageConversionRules && funnelStages.length > 0 ? (
                <BackofficeActionForm
                  action={saveFunnelConfiguration}
                  className="funnel-config-form"
                >
                  <div className="funnel-config-list">
                    {funnelStages.map((stage) => (
                      <div className="funnel-stage-row" key={stage.eventName}>
                        <input
                          type="hidden"
                          name="stageEventName"
                          value={stage.eventName}
                        />
                        <label className="funnel-stage-order">
                          <span>Etapa</span>
                          <input
                            aria-label={`Ordem de ${stage.label}`}
                            defaultValue={stage.position}
                            min={1}
                            name={`stagePosition:${stage.eventName}`}
                            type="number"
                          />
                        </label>
                        <label className="funnel-stage-name">
                          <span>Nome exibido</span>
                          <input
                            aria-label={`Nome exibido de ${stage.eventName}`}
                            defaultValue={stage.label}
                            maxLength={80}
                            name={`stageLabel:${stage.eventName}`}
                          />
                          <small className="funnel-event-code">
                            {stage.eventName}
                          </small>
                        </label>
                        {eventSupportsCommercialValue(stage.eventName) ? (
                          <div className="funnel-commercial-fields">
                            <label>
                              <span>Produto ou serviço</span>
                              <input
                                defaultValue={stage.defaultContentName ?? ""}
                                name={`stageProduct:${stage.eventName}`}
                                placeholder="Opcional"
                              />
                            </label>
                            <label>
                              <span>Valor médio</span>
                              <input
                                defaultValue={moneyInputValue(
                                  stage.defaultValueCents,
                                )}
                                inputMode="decimal"
                                name={`stageValue:${stage.eventName}`}
                                placeholder="0,00"
                              />
                            </label>
                            <label>
                              <span>Moeda</span>
                              <select
                                defaultValue={stage.defaultCurrency ?? ""}
                                name={`stageCurrency:${stage.eventName}`}
                              >
                                <option value="">
                                  {`Padrão do workspace (${workspaceConversionCurrency})`}
                                </option>
                                <option value="BRL">BRL</option>
                                <option value="USD">USD</option>
                                <option value="EUR">EUR</option>
                              </select>
                            </label>
                          </div>
                        ) : (
                          <span className="funnel-stage-type">
                            Evento de relacionamento
                          </span>
                        )}
                        <label className="funnel-stage-visible">
                          <input
                            defaultChecked={stage.visible}
                            name={`stageVisible:${stage.eventName}`}
                            type="checkbox"
                          />
                          <span>Visível</span>
                        </label>
                      </div>
                    ))}
                  </div>
                  <div className="form-command-row">
                    <span>
                      As alterações atualizam os indicadores do workspace.
                    </span>
                    <PendingSubmitButton
                      className="button primary"
                      label="Salvar jornada"
                      pendingLabel="Salvando jornada..."
                    />
                  </div>
                </BackofficeActionForm>
              ) : (
                <p className="muted">
                  {canManageConversionRules
                    ? "Não foi possível carregar as etapas do funil."
                    : "Sem permissão para editar a jornada."}
                </p>
              )}
            </div>
          </details>

        </div>
      </section>

      <CurrencySettingsSection
        accounts={adAccountCurrencies}
        sectionNumber="04"
        settings={currencySettings}
      />

      <ReportLinkSettingsSection list={reportLinks} sectionNumber="05" />

      <section
        className="settings-domain-section settings-ops-alerts-domain"
        id="configuracao-operacao"
        aria-labelledby="settings-ops-alerts-title"
      >
        <div className="settings-domain-heading">
          <span className="settings-domain-number" aria-hidden="true">
            {reportLinks?.canManage ? "06" : "05"}
          </span>
          <div className="settings-domain-title">
            <h2 id="settings-ops-alerts-title">Alertas WhatsApp</h2>
            <HelpTip label="Sobre os alertas WhatsApp">
              Aviso no celular se um número da Uazapi, da WAHA ou da Stevo
              desconectar, ou se o webhook ficar sem entrega.
            </HelpTip>
          </div>
          <span
            className={`status-chip${
              opsAlertSettings.state === "real" && opsAlertFormValues.enabled
                ? ""
                : " neutral"
            }`}
          >
            {opsAlertStatusLabel}
          </span>
        </div>

        <div className="surface-panel ops-alert-settings-panel">
          {opsAlertSettings.state === "forbidden" ? (
            <p className="muted">
              Sem permissão para gerenciar alertas operacionais.
            </p>
          ) : opsAlertSettings.state === "error" ||
            !opsAlertSettings.workspaceId ? (
            <p className="muted">
              Não foi possível carregar as configurações de alerta.
            </p>
          ) : (
            <div data-presentation-sensitive-action="true">
              <BackofficeActionForm
                action={saveOpsAlertSettingsAction}
                className="ops-alert-settings-form"
              >
                <input
                  name="workspaceId"
                  type="hidden"
                  value={opsAlertSettings.workspaceId}
                />
                {opsAlertSettings.settings?.senderConfigured === false ? (
                  <p className="action-note warn">
                    Falta configurar na API o número que envia o aviso. Até lá,
                    a desconexão aparece só em Integrações.
                  </p>
                ) : null}
                <label className="ops-alert-toggle">
                  <span className="ops-alert-toggle-copy">
                    <span className="field-label">Ativar alertas</span>
                    <small>Envia aviso no telefone cadastrado abaixo.</small>
                  </span>
                  <input
                    defaultChecked={opsAlertFormValues.enabled}
                    name="enabled"
                    type="checkbox"
                  />
                </label>
                <OpsAlertPhonesEditor
                  initialPhones={opsAlertFormValues.alertPhonesE164}
                  name="alertPhones"
                />
                <div className="ops-alert-checks-group">
                  <span className="field-label">O que monitorar</span>
                  <div className="ops-alert-checks">
                    <label>
                      <input
                        defaultChecked={opsAlertFormValues.disconnectAlerts}
                        name="disconnectAlerts"
                        type="checkbox"
                      />
                      <span>Desconexão da instância WhatsApp</span>
                    </label>
                    <label>
                      <input
                        defaultChecked={opsAlertFormValues.webhookSilenceAlerts}
                        name="webhookSilenceAlerts"
                        type="checkbox"
                      />
                      <span>Silêncio de webhook</span>
                    </label>
                  </div>
                </div>
                <details className="ops-alert-advanced">
                  <summary>Configurações avançadas</summary>
                  <div className="ops-alert-advanced-fields">
                    <label>
                      <span className="field-label">Horas de silêncio</span>
                      <input
                        defaultValue={opsAlertFormValues.silenceThresholdHours}
                        min={1}
                        name="silenceThresholdHours"
                        type="number"
                      />
                    </label>
                    <label>
                      <span className="field-label">Horas de debounce</span>
                      <input
                        defaultValue={opsAlertFormValues.debounceHours}
                        min={1}
                        name="debounceHours"
                        type="number"
                      />
                    </label>
                  </div>
                </details>
                <div className="form-command-row">
                  <span>
                    Silêncio padrão 24h. Não dispara se o telefone estiver vazio
                    ou os alertas estiverem desligados.
                  </span>
                  <PendingSubmitButton
                    className="button primary"
                    label="Salvar alertas"
                    pendingLabel="Salvando..."
                  />
                </div>
              </BackofficeActionForm>
            </div>
          )}
        </div>
      </section>
    </section>
  );
}
