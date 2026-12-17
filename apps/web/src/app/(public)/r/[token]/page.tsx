import { publicReportFetcher } from "../../../../lib/public-report-api";
import { getBrandConfig } from "../../../../lib/brand";
import { OverviewView } from "../../../(app)/overview/overview-view";
import {
  PublicReportHeader,
  PublicReportMessage,
  PublicReportTabs,
  loadPublicReportContext,
  type PublicReportSearchParams,
} from "./public-report-shell";
import { ReportPasswordForm } from "./report-password-form";

export const dynamic = "force-dynamic";

/**
 * Public, read-only Visão geral of one workspace (link created in
 * Configurações → Links de relatório). Mesma tela do app, com
 * `readOnly`: só período (dentro do limite do link) e campanha.
 * The Relatórios tab lives in `/r/[token]/relatorios`.
 */
export default async function PublicReportPage({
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
  const view = await OverviewView({
    searchParams: viewParams,
    fetcher: publicReportFetcher({ token, ticket }),
    basePath: `/r/${token}`,
    readOnly: true,
    keepParams,
    dateLimits: { min: context.minSince, max: context.today },
  });

  return (
    <>
      <PublicReportHeader title={context.workspaceName}>
        <span className="tag">Somente leitura</span>
        <span className="tag">Até {context.maxLookbackDays} dias</span>
      </PublicReportHeader>
      <PublicReportTabs active="overview" token={token} ticket={ticket} />
      <main className="public-report-content">{view}</main>
    </>
  );
}
