import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportsView } from "../src/app/(app)/reports/reports-view";
import { reportFiltersHref } from "../src/app/(app)/reports/report-filter-state";
import { storedCreativeThumbnailSrc } from "../src/lib/creative-thumbnail";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const TOKEN = `rpl_${"a".repeat(43)}`;
const BASE = `/r/${TOKEN}/relatorios`;
const API = {
  campaigns: "/reports/performance/campaigns",
  adsets: "/reports/performance/adsets",
  ads: "/reports/performance/ads",
};

function metrics() {
  return {
    spendCents: 120000,
    metaConversationsStarted: 176,
    costPerMetaConversationCents: 681,
    realConversations: 2,
    costPerRealConversationCents: 60000,
    organicLeads: 0,
    totalReceived: 2,
    trackingRate: 1,
    qualifiedLead: 1,
    costPerQualifiedLeadCents: 120000,
    purchases: 1,
    firstPurchases: 1,
    repurchases: 0,
    costPerPurchaseCents: 120000,
    trafficRevenueCents: 360000,
    organicRevenueCents: 0,
    totalRevenueCents: 360000,
    firstPurchaseRevenueCents: 360000,
    repurchaseRevenueCents: 0,
    roasAcquisition: 3,
    roasWithRepurchase: 3,
    funnelSteps: [
      { key: "real_conversations", label: "Conversas reais", value: 2, costCents: 60000 },
      { key: "qualified_lead", label: "Oportunidades", value: 1, costCents: 120000 },
      { key: "purchase", label: "Vendas", value: 1, costCents: 120000 },
    ],
  };
}

const base = {
  workspaceId: "ws_1",
  rangeLabel: "Ultimos 7 dias",
  since: "2026-11-20",
  until: "2026-11-26",
  totals: metrics(),
  appliedPeriod: {
    since: "2026-10-28",
    until: "2026-11-26",
    minSince: "2026-10-28",
    today: "2026-11-26",
    clamped: true,
  },
  pagination: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
};
const row = {
  ...metrics(),
  id: "cmp_1",
  name: "Campanha Alfa",
  status: "active",
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  whatsappClassification: "whatsapp",
};

function fakeFetcher() {
  const calls: string[] = [];
  const fetcher = vi.fn(async (path: string) => {
    calls.push(path);

    if (path.startsWith(API.campaigns)) {
      return {
        ...base,
        campaigns: [row],
      };
    }

    if (path.startsWith(API.adsets)) {
      return {
        ...base,
        adSets: [{ ...row, id: "set_1", campaignId: "cmp_1", campaignName: "Campanha Alfa" }],
      };
    }

    if (path.startsWith(API.ads)) {
      return {
        ...base,
        ads: [
          {
            ...row,
            id: "ad_1",
            name: "Criativo Um",
            campaignId: "cmp_1",
            campaignName: "Campanha Alfa",
            adSetId: "set_1",
            adSetName: "Publico Frio",
            thumbnailVersion: "abcdef12",
          },
        ],
      };
    }

    return {};
  });

  return { fetcher, calls };
}

async function render(searchParams: Record<string, string> = {}) {
  const { fetcher, calls } = fakeFetcher();
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  const element = await ReportsView({
    searchParams,
    fetcher: fetcher as never,
    basePath: BASE,
    readOnly: true,
    keepParams: { k: "ticket123" },
    dateLimits: { min: "2026-08-28", max: "2026-11-26" },
    api: API,
    thumbnailBase: `/r/${TOKEN}/thumb`,
  });
  const html = renderToStaticMarkup(createElement("div", null, element));

  return { html, calls, fetchSpy };
}

describe("public report link: read-only Relatorios", () => {
  it("reads only the link-scoped performance routes, never the session", async () => {
    for (const view of ["campaigns", "adsets", "ads"]) {
      const { html, calls, fetchSpy } = await render({
        view,
        // Even if the visitor forges these, they never reach the API.
        businessId: "bm_1",
        adAccountId: "act_1",
        whatsappInstanceId: "inst_1",
        selectedIds: "cmp_1",
        whatsappClassification: "all",
        compareSince: "2026-10-01",
        compareUntil: "2026-10-10",
        diagnostic: "open",
      });

      expect(html).toContain("Performance por");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(calls.length).toBeGreaterThan(0);
      for (const path of calls) {
        expect(path.startsWith("/reports/performance/")).toBe(true);
        for (const forbidden of [
          "businessId",
          "adAccountId",
          "whatsappInstanceId",
          "selectedIds",
          "whatsappClassification",
          "compareSince",
        ]) {
          expect(path).not.toContain(forbidden);
        }
      }
    }
  });

  it.each(["campaigns", "adsets", "ads"])(
    "has no edit, sync, export, selection or link into the app (%s)",
    async (view) => {
      const { html } = await render({ view });

      for (const text of [
        "Sincronizar Meta",
        "Exportar CSV",
        "Revisão WhatsApp",
        "Diagnóstico da sincronização",
        "Carregar diagnóstico",
        "Sem permissão",
        "Permissões indisponíveis",
        "Todos os BMs",
        "Contas de anúncio",
        "Todos os números",
        "Comparar desde",
        "Canal",
      ]) {
        expect(html).not.toContain(text);
      }
      expect(html).not.toMatch(/type="checkbox"/);
      expect(html).not.toContain("meta-action-dialog");
      expect(html).not.toContain("meta-status-switch");
      expect(html).toContain("event-chip");

      for (const href of ["/leads", "/reports", "/integrations", "/overview", "/crm", "/settings"]) {
        expect(html).not.toContain(`href="${href}`);
      }

      // Every internal link stays inside the public page and keeps the ticket.
      const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]!);
      for (const href of hrefs.filter((href) => href.startsWith("/"))) {
        expect(href.startsWith(`/r/${TOKEN}/`)).toBe(true);
        expect(href).toContain("k=ticket123");
      }
    },
  );

  it("keeps the search by name and the period (inside the limit)", async () => {
    const { html } = await render();

    expect(html).toContain('name="nameContains"');
    expect(html).toContain('min="2026-08-28"');
    expect(html).toContain('max="2026-11-26"');
    expect(html).toContain(`action="${BASE}"`);
    expect(html).toContain('name="k"');
  });

  it("serves the creative thumbnail through the public proxy with the ticket", async () => {
    const { html } = await render({ view: "ads" });

    expect(html).toContain(`/r/${TOKEN}/thumb/ad_1?v=abcdef12&amp;k=ticket123`);
    expect(html).not.toContain("/reports/creative-thumbnails");
  });

  it("shows the period the API applied, not the dates typed in the URL", async () => {
    for (const searchParams of <Record<string, string>[]>[
      { since: "2020-01-01", until: "2020-02-01" },
    ]) {
      const { html } = await render(searchParams);

      expect(html).toContain('value="2026-10-28"');
      expect(html).toContain('value="2026-11-26"');
      expect(html).not.toContain("2020-01-01");
      expect(html).not.toContain("01/01/2020");
    }
  });

  it("never reads the technical structure (session-only) on the public link", async () => {
    const { calls, fetchSpy } = await render({
      structureNameContains: "x",
      structureStatus: "active",
      diagnostic: "open",
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(calls.every((path) => path.startsWith("/reports/performance/"))).toBe(true);
  });

  it("makes few API calls per interaction (rate limit budget)", async () => {
    // Plus one /context call from the page itself: at most 3 per screen load.
    for (const searchParams of <Record<string, string>[]>[
      {},
      { view: "adsets" },
      { view: "ads" },
      { view: "ads", page: "2" },
      { view: "campaigns", mode: "insights" },
      { view: "adsets", mode: "insights" },
      { view: "ads", mode: "insights" },
    ]) {
      const { calls } = await render(searchParams);

      expect(calls.length).toBeLessThanOrEqual(2);
    }
  });
});

describe("report filter hrefs", () => {
  it("builds the canonical href under a base path with the kept params", () => {
    const href = reportFiltersHref(
      {
        since: "2026-11-20",
        until: "2026-11-26",
        compareSince: "",
        compareUntil: "",
        businessId: "",
        adAccountId: "",
        whatsappInstanceId: "",
        campaignId: "",
        adSetId: "",
        adId: "",
        nameContains: "black",
        nameScope: "",
        status: "",
        delivery: "",
        selectedIds: "",
        whatsappClassification: "",
        pageSize: "",
        metrics: "",
        view: "ads",
        mode: "",
        objective: "",
        sort: "",
        dir: "",
      },
      BASE,
      { k: "ticket123" },
    );

    expect(href).toBe(
      `${BASE}?since=2026-11-20&until=2026-11-26&nameContains=black&view=ads&k=ticket123`,
    );
  });

  it("keeps the app thumbnail path by default and the public one on request", () => {
    expect(storedCreativeThumbnailSrc("ad_1", "abcdef12")).toBe(
      "/reports/creative-thumbnails/ads/ad_1?v=abcdef12",
    );
    expect(
      storedCreativeThumbnailSrc("ad_1", "abcdef12", "/r/x/thumb", { k: "t" }),
    ).toBe("/r/x/thumb/ad_1?v=abcdef12&k=t");
  });
});
