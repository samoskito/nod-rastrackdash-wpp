import {
  REPORT_LINK_PASSWORD_REQUIRED_CODE,
  type ReportLinkContextDto,
} from "@wpptrack/shared";
import Link from "next/link";
import type { ReactNode } from "react";
import { BrandMark } from "../../../../components/brand";
import { getBrandConfig } from "../../../../lib/brand";
import {
  isPublicReportTokenShape,
  publicReportFetch,
} from "../../../../lib/public-report-api";
import { isApiRequestError } from "../../../../lib/server-api";

export type PublicReportSearchParams = Record<
  string,
  string | string[] | undefined
>;

export type PublicReportContextResult =
  | { kind: "ok"; context: ReportLinkContextDto }
  | { kind: "password" }
  | { kind: "busy" }
  | { kind: "unavailable" };

export async function loadPublicReportContext(
  token: string,
  ticket: string | undefined,
): Promise<PublicReportContextResult> {
  if (!isPublicReportTokenShape(token)) {
    return { kind: "unavailable" };
  }

  try {
    return {
      kind: "ok",
      context: await publicReportFetch<ReportLinkContextDto>(
        { token, ticket },
        "/context",
      ),
    };
  } catch (error) {
    if (
      isApiRequestError(error) &&
      error.status === 401 &&
      error.code === REPORT_LINK_PASSWORD_REQUIRED_CODE
    ) {
      return { kind: "password" };
    }

    if (isApiRequestError(error) && error.status === 429) {
      return { kind: "busy" };
    }

    return { kind: "unavailable" };
  }
}

export function PublicReportHeader({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <header className="public-report-header">
      <div className="public-report-brand">
        <BrandMark brand={getBrandConfig()} gradientId="rastrackdash-r-public" />
        <div className="public-report-title">
          <span className="eyebrow">Relatório</span>
          <strong>{title}</strong>
        </div>
      </div>
      {children ? (
        <div className="public-report-header-meta">{children}</div>
      ) : null}
    </header>
  );
}

export function PublicReportMessage({
  title,
  text,
}: {
  title: string;
  text: string;
}) {
  return (
    <>
      <PublicReportHeader title={getBrandConfig().name} />
      <main className="public-report-center">
        <section className="surface-panel public-report-message" role="status">
          <h1>{title}</h1>
          <p className="muted">{text}</p>
        </section>
      </main>
    </>
  );
}

/** Visão geral | Relatórios | Leads; the ticket `k` travels on every link. */
export function PublicReportTabs({
  active,
  token,
  ticket,
}: {
  active: "overview" | "reports" | "leads";
  token: string;
  ticket?: string;
}) {
  const query = ticket ? `?k=${encodeURIComponent(ticket)}` : "";
  const tabs = [
    ["overview", "Visão geral", `/r/${token}${query}`],
    ["reports", "Relatórios", `/r/${token}/relatorios${query}`],
    ["leads", "Leads", `/r/${token}/leads${query}`],
  ] as const;

  return (
    <nav aria-label="Seções do relatório" className="public-report-tabs">
      <div className="report-view-tabs public-report-tabs-list">
        {tabs.map(([key, label, href]) => (
          <Link
            aria-current={active === key ? "page" : undefined}
            className={active === key ? "active" : ""}
            href={href}
            key={key}
          >
            {label}
          </Link>
        ))}
      </div>
    </nav>
  );
}
