import {
  leadLifecycleLabel,
  type PublicReportLeadDto,
  type PublicReportLeadPageDto,
  type ReportLinkContextDto,
} from "@wpptrack/shared";
import { RotateCcw, Search, UserRoundSearch } from "lucide-react";
import Link from "next/link";
import { publicReportFetch } from "../../../../../lib/public-report-api";
import { getBrandConfig } from "../../../../../lib/brand";
import { isApiRequestError } from "../../../../../lib/server-api";
import {
  LeadLabels,
  lastTouchLabel,
  lifecycleTone,
} from "../../../../(app)/leads/lead-list-parts";
import {
  PublicReportHeader,
  PublicReportMessage,
  PublicReportTabs,
  loadPublicReportContext,
  type PublicReportSearchParams,
} from "../public-report-shell";
import { ReportPasswordForm } from "../report-password-form";

export const dynamic = "force-dynamic";

/** Só o que a rota pública `/leads` aceita (o resto vira erro 400). */
const FILTER_KEYS = [
  "search",
  "status",
  "since",
  "until",
  "page",
] as const;

type FilterKey = (typeof FILTER_KEYS)[number];
type Filters = Partial<Record<FilterKey, string>>;

const COLUMNS = [
  "Lead",
  "Campanha / origem",
  "Etapa atual",
  "Recebido",
  "Última atividade",
] as const;

function readFilters(query: PublicReportSearchParams): Filters {
  const filters: Filters = {};

  for (const key of FILTER_KEYS) {
    const raw = query[key];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();

    if (value) {
      filters[key] = value.slice(0, 120);
    }
  }

  return filters;
}

function href(
  token: string,
  ticket: string | undefined,
  filters: Filters,
): string {
  const params = new URLSearchParams();

  for (const key of FILTER_KEYS) {
    if (filters[key]) {
      params.set(key, filters[key]!);
    }
  }

  if (ticket) {
    params.set("k", ticket);
  }

  const query = params.toString();
  return `/r/${token}/leads${query ? `?${query}` : ""}`;
}

async function loadLeads(
  token: string,
  ticket: string | undefined,
  filters: Filters,
): Promise<PublicReportLeadPageDto | "error"> {
  const params = new URLSearchParams();

  for (const key of FILTER_KEYS) {
    if (filters[key]) {
      params.set(key, filters[key]!);
    }
  }

  params.set("pageSize", "25");

  try {
    return await publicReportFetch<PublicReportLeadPageDto>(
      { token, ticket },
      `/leads?${params.toString()}`,
    );
  } catch (error) {
    if (isApiRequestError(error) && error.status === 404) {
      throw error;
    }

    return "error";
  }
}

function LeadIdentity({ lead }: { lead: PublicReportLeadDto }) {
  return (
    <>
      <strong>{lead.name ?? "Lead sem nome"}</strong>
      {lead.contact ? <span>{lead.contact}</span> : null}
    </>
  );
}

function LeadSource({ lead }: { lead: PublicReportLeadDto }) {
  return (
    <>
      <strong>{lead.campaignLabel ?? "Campanha não resolvida"}</strong>
      <span>{lead.sourceLabel}</span>
      <LeadLabels labels={lead.labels} />
    </>
  );
}

function LeadStage({ lead }: { lead: PublicReportLeadDto }) {
  return (
    <span className={`event-chip${lifecycleTone(lead)}`}>
      {leadLifecycleLabel(lead)}
      {lead.observationOnly ? " · Em observação" : ""}
    </span>
  );
}

function PublicLeadFilters({
  token,
  ticket,
  context,
  filters,
  period,
  masked,
}: {
  token: string;
  ticket: string | undefined;
  context: ReportLinkContextDto;
  filters: Filters;
  period: { since: string; until: string };
  masked: boolean;
}) {
  const hasFilter = FILTER_KEYS.some((key) => key !== "page" && filters[key]);
  const searchLabel = masked ? "Nome do lead" : "Nome ou telefone";

  return (
    <form
      className="surface-panel lead-filter-panel public-lead-filters"
      aria-label="Filtros de leads"
      action={`/r/${token}/leads`}
    >
      {ticket ? <input type="hidden" name="k" value={ticket} /> : null}
      <div className="lead-filter-primary">
        <label className="lead-search-control">
          <span className="sr-only">{searchLabel}</span>
          <Search aria-hidden="true" size={18} strokeWidth={2} />
          <input
            className="filter-control"
            name="search"
            placeholder={searchLabel}
            defaultValue={filters.search ?? ""}
            maxLength={120}
          />
        </label>
        <select
          className="filter-control"
          name="status"
          aria-label="Situação"
          defaultValue={filters.status ?? ""}
        >
          <option value="">Toda situação</option>
          <option value="active">Em atendimento</option>
          <option value="qualified">Qualificados</option>
          <option value="converted">Compradores</option>
          <option value="lost">Perdidos</option>
        </select>
        <label className="public-lead-date">
          <span className="sr-only">Início</span>
          <input
            className="filter-control"
            type="date"
            name="since"
            min={context.minSince}
            max={context.today}
            defaultValue={period.since}
          />
        </label>
        <label className="public-lead-date">
          <span className="sr-only">Fim</span>
          <input
            className="filter-control"
            type="date"
            name="until"
            min={context.minSince}
            max={context.today}
            defaultValue={period.until}
          />
        </label>
        <button className="button primary" type="submit">
          Aplicar
        </button>
        {hasFilter ? (
          <Link className="button ghost" href={href(token, ticket, {})}>
            <RotateCcw aria-hidden="true" size={16} strokeWidth={2} />
            Limpar
          </Link>
        ) : null}
      </div>
    </form>
  );
}

/**
 * Leads do link, só leitura: apenas a lista (sem detalhe, edição, exclusão,
 * conversão, exportação ou CRM). No modo mascarado a API já manda telefone e
 * e-mail mascarados e busca só pelo nome.
 */
export default async function PublicLeadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams?: Promise<PublicReportSearchParams>;
}) {
  const { token } = await params;
  const query = searchParams ? await searchParams : {};
  const ticket = typeof query.k === "string" && query.k ? query.k : undefined;
  const result = await loadPublicReportContext(token, ticket);

  if (result.kind === "unavailable") {
    return (
      <PublicReportMessage
        title="Link indisponível"
        text="Este link de relatório não existe mais ou deixou de valer. Peça um novo link a quem compartilhou."
      />
    );
  }

  if (result.kind === "busy") {
    return (
      <PublicReportMessage
        title="Muitos acessos agora"
        text="Aguarde 1 minuto e recarregue a página."
      />
    );
  }

  if (result.kind === "password") {
    return (
      <>
        <PublicReportHeader title={getBrandConfig().name} />
        <main className="public-report-center">
          <ReportPasswordForm token={token} expired={Boolean(ticket)} />
        </main>
      </>
    );
  }

  const { context } = result;
  const filters = readFilters(query);

  let leads: PublicReportLeadPageDto | "error";

  try {
    leads = await loadLeads(token, ticket, filters);
  } catch {
    return (
      <PublicReportMessage
        title="Link indisponível"
        text="Este link de relatório não existe mais ou deixou de valer. Peça um novo link a quem compartilhou."
      />
    );
  }

  const masked = context.contactMode === "masked";
  const period =
    leads === "error"
      ? {
          since: filters.since ?? context.defaultPeriod.since,
          until: filters.until ?? context.defaultPeriod.until,
        }
      : leads.appliedPeriod;
  const items = leads === "error" ? [] : leads.items;
  const pagination =
    leads === "error"
      ? { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 }
      : leads.pagination;
  const pageStart =
    pagination.totalItems > 0
      ? (pagination.page - 1) * pagination.pageSize + 1
      : 0;
  const pageEnd = Math.min(
    pagination.page * pagination.pageSize,
    pagination.totalItems,
  );
  const clamped = leads !== "error" && leads.appliedPeriod.clamped;
  const pageHref = (page: number) =>
    href(token, ticket, { ...filters, page: String(page) });

  return (
    <>
      <PublicReportHeader title={context.workspaceName}>
        <span className="tag">Somente leitura</span>
        <span className="tag">Até {context.maxLookbackDays} dias</span>
        {masked ? <span className="tag">Contato mascarado</span> : null}
      </PublicReportHeader>
      <PublicReportTabs active="leads" token={token} ticket={ticket} />
      <main className="public-report-content">
        <section className="page-stack page-wide leads-page public-leads-page">
          <PublicLeadFilters
            token={token}
            ticket={ticket}
            context={context}
            filters={filters}
            period={period}
            masked={masked}
          />

          <section
            className="lead-results-section"
            aria-labelledby="lead-results"
          >
            <header className="lead-results-header">
              <div>
                <h2 id="lead-results">Leads novos no período</h2>
                <p>
                  {pagination.totalItems > 0
                    ? `Mostrando ${pageStart}-${pageEnd} de ${pagination.totalItems} leads.`
                    : "Nenhum lead neste recorte."}
                  {clamped
                    ? ` Período ajustado ao limite de ${context.maxLookbackDays} dias.`
                    : ""}
                </p>
              </div>
            </header>

            {items.length > 0 ? (
              <>
                <div className="table-wrap leads-table-wrap">
                  <table className="leads-table public-leads-table">
                    <thead>
                      <tr>
                        {COLUMNS.map((label) => (
                          <th key={label}>{label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((lead, index) => (
                        <tr key={index}>
                          <td className="lead-identity-cell">
                            <div className="lead-identity-content">
                              <LeadIdentity lead={lead} />
                            </div>
                          </td>
                          <td className="lead-source-cell">
                            <LeadSource lead={lead} />
                          </td>
                          <td>
                            <LeadStage lead={lead} />
                          </td>
                          <td className="lead-date-cell">
                            {lastTouchLabel(lead.firstMessageAt)}
                          </td>
                          <td className="lead-date-cell">
                            {lastTouchLabel(lead.lastMessageAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="lead-mobile-list">
                  {items.map((lead, index) => (
                    <article className="lead-mobile-card" key={index}>
                      <header>
                        <div className="lead-mobile-identity">
                          <LeadIdentity lead={lead} />
                        </div>
                      </header>
                      <div className="lead-mobile-source">
                        <span className="micro-label">Campanha / origem</span>
                        <LeadSource lead={lead} />
                      </div>
                      <div className="lead-mobile-stage">
                        <span className="micro-label">Etapa atual</span>
                        <LeadStage lead={lead} />
                      </div>
                      <dl>
                        <div>
                          <dt>Recebido</dt>
                          <dd>{lastTouchLabel(lead.firstMessageAt)}</dd>
                        </div>
                        <div>
                          <dt>Última atividade</dt>
                          <dd>{lastTouchLabel(lead.lastMessageAt)}</dd>
                        </div>
                      </dl>
                    </article>
                  ))}
                </div>

                {pagination.totalPages > 1 ? (
                  <nav
                    className="report-pagination"
                    aria-label="Paginação de leads"
                  >
                    <span>
                      Página {pagination.page} de {pagination.totalPages}
                    </span>
                    <div>
                      {pagination.page > 1 ? (
                        <Link
                          className="button ghost"
                          href={pageHref(pagination.page - 1)}
                        >
                          Anterior
                        </Link>
                      ) : (
                        <span
                          className="button ghost disabled"
                          aria-disabled="true"
                        >
                          Anterior
                        </span>
                      )}
                      {pagination.page < pagination.totalPages ? (
                        <Link
                          className="button ghost"
                          href={pageHref(pagination.page + 1)}
                        >
                          Próxima
                        </Link>
                      ) : (
                        <span
                          className="button ghost disabled"
                          aria-disabled="true"
                        >
                          Próxima
                        </span>
                      )}
                    </div>
                  </nav>
                ) : null}
              </>
            ) : (
              <div
                className={`lead-empty-state ${leads === "error" ? "error" : "empty"}`}
              >
                <UserRoundSearch
                  aria-hidden="true"
                  size={28}
                  strokeWidth={1.8}
                />
                <div>
                  <strong>
                    {leads === "error"
                      ? "Não foi possível carregar leads"
                      : "Nenhum lead encontrado"}
                  </strong>
                  <span>
                    {leads === "error"
                      ? "Recarregue a página em instantes."
                      : masked && filters.search
                        ? "Neste link a busca é só pelo nome do lead."
                        : "Mude o período ou os filtros para ver outros leads."}
                  </span>
                </div>
              </div>
            )}
          </section>
        </section>
      </main>
    </>
  );
}
