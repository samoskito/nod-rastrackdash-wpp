import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OverviewView } from "../src/app/(app)/overview/overview-view";
import { overviewFiltersHref } from "../src/app/(app)/overview/overview-filters";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const TOKEN = `rpl_${"a".repeat(43)}`;

function summary() {
  return {
    spendCents: 250000,
    metaConversationsStarted: 120,
    costPerMetaConversationCents: 2083,
    realConversations: 80,
    costPerRealConversationCents: 3125,
    organicLeads: 4,
    totalReceived: 84,
    trackingRate: 0.95,
    qualifiedLead: 30,
    costPerQualifiedLeadCents: 8333,
    purchases: 12,
    firstPurchases: 10,
    repurchases: 2,
    costPerPurchaseCents: 20833,
    trafficRevenueCents: 900000,
    organicRevenueCents: 0,
    totalRevenueCents: 900000,
    firstPurchaseRevenueCents: 800000,
    repurchaseRevenueCents: 100000,
    estimatedRevenueCents: 0,
    hasEstimatedRevenue: false,
    roasAcquisition: 3.6,
    roasWithRepurchase: 3.6,
    returningLeads: 5,
    repeatConversationLeads: 3,
    adConversationEvents: 90,
    funnelSteps: [
      { key: "real_conversations", label: "Leads novos", value: 80, costCents: 3125 },
      { key: "qualified_lead", label: "Lead qualificado", value: 30, costCents: 8333 },
      { key: "purchase", label: "Compras", value: 12, costCents: 20833 },
    ],
  };
}

function publicFetcher() {
  const calls: string[] = [];
  const fetcher = vi.fn(async (path: string) => {
    calls.push(path);

    if (path.startsWith("/reports/campaigns?")) {
      return {
        workspaceId: "ws_1",
        rangeLabel: "Ultimos 7 dias",
        since: "2026-11-20",
        until: "2026-11-26",
        campaigns: [{ id: "c1", name: "Campanha A", status: "active", ...summary() }],
        summary: summary(),
        metaMetricsScope: "workspace",
        dailyComparisonAvailable: true,
        dailyComparison: [
          { date: "2026-11-20", metaConversationsStarted: 10, realConversations: 8 },
        ],
      };
    }

    if (path.startsWith("/reports/campaign-options")) {
      return { campaigns: [{ id: "c1", name: "Campanha A", status: "active" }] };
    }

    return {};
  });

  return { fetcher, calls };
}

async function renderPublic(searchParams: Record<string, string> = {}) {
  const { fetcher, calls } = publicFetcher();
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  const element = await OverviewView({
    searchParams,
    fetcher: fetcher as never,
    basePath: `/r/${TOKEN}`,
    readOnly: true,
    keepParams: { k: "ticket123" },
    dateLimits: { min: "2026-08-28", max: "2026-11-26" },
  });
  const html = renderToStaticMarkup(createElement("div", null, element));

  return { html, calls, fetchSpy };
}

describe("public report link: read-only Visão geral", () => {
  it("renders the overview cards and funnel from the link fetcher only", async () => {
    const { html, calls, fetchSpy } = await renderPublic();

    expect(html).toContain("Visão geral");
    expect(html).toContain("Investimento");
    expect(html).toContain("Leads novos");
    expect(html).toContain("Meta x conversas reais");
    // No session read (Meta assets, numbers, products, currencies...).
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(calls.every((path) => path.startsWith("/reports/"))).toBe(true);
  });

  it("has no action and no link outside the page", async () => {
    const { html } = await renderPublic();

    for (const href of ["/leads", "/reports", "/integrations", "/overview", "/crm"]) {
      expect(html).not.toContain(`href="${href}`);
    }
    expect(html).not.toContain("Abrir relatorios");
    expect(html).not.toContain("Numero WhatsApp");
    expect(html).not.toContain("Modo de impress");
    expect(html).not.toMatch(/Sincronizar|Exportar|Excluir|Editar/);
  });

  it("limits the date inputs and keeps the ticket on every link", async () => {
    const { html } = await renderPublic({ campaignId: "c1" });

    expect(html).toContain('min="2026-08-28"');
    expect(html).toContain('max="2026-11-26"');
    expect(html).toContain(`action="/r/${TOKEN}"`);
    expect(html).toContain('name="k" value="ticket123"');
    expect(html).toContain(`href="/r/${TOKEN}?k=ticket123"`);
  });

  it("never asks the API for number, account or BM cuts", async () => {
    const { calls } = await renderPublic({
      whatsappInstanceId: "inst_1",
      adAccountId: "act_1",
      businessId: "bm_1",
      campaignId: "c1",
    });

    expect(calls.length).toBeGreaterThan(0);
    for (const path of calls) {
      expect(path).not.toMatch(/whatsappInstanceId|adAccountId|businessId/);
    }
    expect(calls.some((path) => path.includes("campaignId=c1"))).toBe(true);
  });
});

describe("overviewFiltersHref", () => {
  const empty = {
    since: "",
    until: "",
    businessId: "",
    adAccountId: "",
    whatsappInstanceId: "",
    campaignIds: [],
  };

  it("keeps /overview for the app", () => {
    expect(overviewFiltersHref({ ...empty, since: "2026-11-01", until: "2026-11-02" })).toBe(
      "/overview?since=2026-11-01&until=2026-11-02",
    );
  });

  it("uses the public base path and keeps the ticket", () => {
    expect(
      overviewFiltersHref({ ...empty, campaignIds: ["c1"] }, `/r/${TOKEN}`, { k: "t" }),
    ).toBe(`/r/${TOKEN}?campaignId=c1&k=t`);
  });
});
