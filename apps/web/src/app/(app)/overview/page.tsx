import { serverApiFetch } from "../../../lib/server-api";
import { OverviewView, type OverviewSearchParamsInput } from "./overview-view";

export default async function OverviewPage({
  searchParams,
}: {
  searchParams?: Promise<OverviewSearchParamsInput>;
}) {
  // Chamada como função (não <OverviewView />): a página devolve a mesma árvore
  // de sempre, também nos testes que a renderizam direto.
  return OverviewView({
    searchParams: searchParams ? await searchParams : {},
    fetcher: serverApiFetch,
    basePath: "/overview",
  });
}
