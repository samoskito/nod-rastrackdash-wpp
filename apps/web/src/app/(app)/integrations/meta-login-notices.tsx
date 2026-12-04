import {
  META_DATA_ACCESS_WARNING_DAYS,
  metaDataAccessDaysLeft,
  type MetaReconnectReportDto,
} from "@wpptrack/shared";
import type { ReactNode } from "react";

/** The reconnect report stays visible for two weeks after the login. */
const RECONNECT_REPORT_VISIBLE_DAYS = 14;

const dateFormatter = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "America/Sao_Paulo",
});

function names(items: string[], max = 3): string {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  const list =
    shown.length > 1
      ? `${shown.slice(0, -1).join(", ")} e ${shown.at(-1)}`
      : (shown[0] ?? "");

  return rest > 0 ? `${list} e mais ${rest}` : list;
}

/**
 * Conexão Meta vista pelos avisos: o login social legado (MetaIntegration,
 * status "connected") ou uma credencial do painel (status "active").
 */
export type MetaLoginNoticeSource = {
  status: string;
  dataAccessExpiresAt?: string | null;
  reconnectReport?: MetaReconnectReportDto | null;
};

/**
 * O que para quando o acesso a Página/BM (90 dias) vence. Pela Meta,
 * ads_read/ads_management não vencem: relatórios, métricas, criativos e
 * conversões (CAPI) continuam (mesma regra do SaaS depois do PR 344).
 */
export const META_DATA_ACCESS_DEPENDENT_FEATURE =
  "buscar novas BMs, páginas e pixels";

export type MetaDataAccessWarning = {
  tone: "warn" | "error";
  title: string;
  message: string;
};

/**
 * Aviso do acesso a Página/BM (data_access_expires_at, 90 dias). Só no
 * painel, sem WhatsApp nem e-mail. Token de usuário do sistema não tem essa
 * janela (a Meta não devolve a data) e nunca recebe o aviso.
 */
export function metaDataAccessWarning(
  connection: Pick<MetaLoginNoticeSource, "status" | "dataAccessExpiresAt">,
  now: Date = new Date(),
): MetaDataAccessWarning | null {
  const daysLeft = metaDataAccessDaysLeft(
    connection.dataAccessExpiresAt ?? null,
    now,
  );

  if (
    (connection.status !== "connected" && connection.status !== "active") ||
    daysLeft === null ||
    daysLeft > META_DATA_ACCESS_WARNING_DAYS ||
    !connection.dataAccessExpiresAt
  ) {
    return null;
  }

  const date = dateFormatter.format(new Date(connection.dataAccessExpiresAt));

  if (daysLeft <= 0) {
    return {
      tone: "warn",
      title: `O acesso da Meta às BMs e Páginas venceu em ${date}.`,
      message: `Parou só: ${META_DATA_ACCESS_DEPENDENT_FEATURE}. Relatórios, métricas e conversões continuam normais. Reconecte quando precisar.`,
    };
  }

  return {
    tone: "warn",
    title:
      daysLeft === 1
        ? `O acesso da Meta às BMs e Páginas vence amanhã (${date}).`
        : `O acesso da Meta às BMs e Páginas vence em ${daysLeft} dias (${date}).`,
    message: `Só para de funcionar: ${META_DATA_ACCESS_DEPENDENT_FEATURE}. Relatórios, métricas e conversões continuam normais.`,
  };
}

export type MetaReconnectNotice = {
  title: string;
  message: string;
};

export function metaReconnectNotice(
  connection: Pick<MetaLoginNoticeSource, "reconnectReport">,
  now: Date = new Date(),
): MetaReconnectNotice | null {
  const report = connection.reconnectReport;

  if (!report?.checked) {
    return null;
  }

  const ageDays = (now.getTime() - Date.parse(report.at)) / 86_400_000;
  const lostAccountNames = report.lostAccounts.map(
    (account) => account.adAccountName,
  );
  const lostBusinessNames = report.lostBusinesses.map(
    (business) => business.businessManagerName,
  );

  if (
    !Number.isFinite(ageDays) ||
    ageDays > RECONNECT_REPORT_VISIBLE_DAYS ||
    (!report.changedUser && lostAccountNames.length === 0)
  ) {
    return null;
  }

  const lostText =
    lostAccountNames.length > 0
      ? `${lostAccountNames.length === 1 ? "A conta" : "As contas"} ${names(lostAccountNames)} ${lostAccountNames.length === 1 ? "ficou" : "ficaram"} sem acesso${lostBusinessNames.length > 0 ? ` (BM ${names(lostBusinessNames, 2)} sem nenhuma conta)` : ""}.`
      : "Todas as contas continuam com acesso.";
  const fix =
    lostAccountNames.length === 0
      ? ""
      : report.changedUser && report.previousUserName
        ? ` Reconecte com ${report.previousUserName} ou peça acesso para ${report.userName ?? "o novo usuário"} no Gerenciador de Negócios.`
        : " Peça acesso no Gerenciador de Negócios ou reconecte com quem tem acesso.";

  if (report.changedUser) {
    return {
      title: `Este login é de outra pessoa: ${report.userName ?? "outro usuário"}${report.previousUserName ? ` (antes: ${report.previousUserName})` : ""}.`,
      message: `${lostText}${fix}`,
    };
  }

  return {
    title: `O novo login não acessa ${lostAccountNames.length} conta(s).`,
    message: `${lostText}${fix}`,
  };
}

/** Avisos da conexão Meta (acesso a BM/Página, outro usuário, contas perdidas). */
export function MetaLoginNotices({
  connection,
  reconnectButton,
}: {
  connection: MetaLoginNoticeSource | null | undefined;
  reconnectButton?: ReactNode;
}) {
  if (!connection) {
    return null;
  }

  const dataAccess = metaDataAccessWarning(connection);
  const reconnect = metaReconnectNotice(connection);

  if (!dataAccess && !reconnect) {
    return null;
  }

  return (
    <>
      {reconnect ? (
        <div className="meta-manual-notice warn" role="status">
          <span>
            <strong>{reconnect.title}</strong>
            <small>{reconnect.message}</small>
          </span>
        </div>
      ) : null}
      {dataAccess ? (
        <div className={`meta-manual-notice ${dataAccess.tone}`} role="status">
          <span>
            <strong>{dataAccess.title}</strong>
            <small>{dataAccess.message}</small>
          </span>
          {reconnectButton ?? null}
        </div>
      ) : null}
    </>
  );
}
