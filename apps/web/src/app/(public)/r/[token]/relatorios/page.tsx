import { publicReportFetcher } from "../../../../../lib/public-report-api";
import { getBrandConfig } from "../../../../../lib/brand";
import { ReportsView } from "../../../../(app)/reports/reports-view";
import {
  PublicReportHeader,
  PublicReportMessage,
  PublicReportTabs,
  loadPublicReportContext,
  type PublicReportSearchParams,
} from "../public-report-shell";
import { ReportPasswordForm } from "../report-password-form";

export const dynamic = "force-dynamic";

/**
 * Relatórios (campanhas, conjuntos e anúncios) só leitura. Mesma tela do app
 * com `readOnly`: sem sincronizar, exportar, editar, selecionar, filtro de
 * conta ou número, e sem link para o app logado. As leituras passam pelas
 * rotas `/reports/performance/*` do link.
 */
export default async function PublicReportsPage({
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
  const { k: _ticket, ...viewParams } = query;
  void _ticket;
  const keepParams: Record<string, string> = ticket ? { k: ticket } : {};
  const view = await ReportsView({
    searchParams: viewParams,
    fetcher: publicReportFetcher({ token, ticket }),
    basePath: `/r/${token}/relatorios`,
    readOnly: true,
    keepParams,
    dateLimits: { min: context.minSince, max: context.today },
    api: {
      campaigns: "/reports/performance/campaigns",
      adsets: "/reports/performance/adsets",
      ads: "/reports/performance/ads",
    },
    thumbnailBase: `/r/${token}/thumb`,
  });

  return (
    <>
      <PublicReportHeader title={context.workspaceName}>
        <span className="tag">Somente leitura</span>
        <span className="tag">Até {context.maxLookbackDays} dias</span>
      </PublicReportHeader>
      <PublicReportTabs active="reports" token={token} ticket={ticket} />
      <main className="public-report-content">{view}</main>
    </>
  );
}
