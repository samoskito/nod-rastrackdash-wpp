import { serverApiFetch } from "../../../lib/server-api";
import { ReportsView } from "./reports-view";

type ReportsSearchParams = Record<string, string | string[] | undefined>;

export default async function ReportsPage({
  searchParams,
}: {
  searchParams?: Promise<ReportsSearchParams>;
}) {
  // Chamada como função (não <ReportsView />), como a Visão geral.
  return ReportsView({
    searchParams: searchParams ? await searchParams : {},
    fetcher: serverApiFetch,
    basePath: "/reports",
  });
}
