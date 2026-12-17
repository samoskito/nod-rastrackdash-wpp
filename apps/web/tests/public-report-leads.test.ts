import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

vi.mock("../src/lib/public-report-api", () => ({
  isPublicReportTokenShape: (token: string) => token.startsWith("rpl_"),
  publicReportFetch: (...args: unknown[]) => fetchMock(...args),
}));

const { default: PublicLeadsPage } = await import(
  "../src/app/(public)/r/[token]/leads/page"
);

const TOKEN = `rpl_${"a".repeat(43)}`;

// Fake data only.
function context(overrides: Record<string, unknown> = {}) {
  return {
    linkName: "Cliente X",
    workspaceName: "Loja Fictícia",
    currencies: ["BRL"],
    maxLookbackDays: 30,
    contactMode: "masked",
    defaultPeriod: { since: "2026-11-20", until: "2026-11-26" },
    minSince: "2026-10-27",
    today: "2026-11-26",
    ...overrides,
  };
}

function leadsPage(overrides: Record<string, unknown> = {}) {
  return {
    items: [
      {
        name: "Joana Teste",
        contact: "+55 11 9••••-•321",
        contactMasked: true,
        status: "new",
        lastEventName: "LeadSubmitted",
        campaignLabel: "Campanha Fictícia",
        sourceLabel: "NOD API",
        labels: [],
        observationOnly: true,
        firstMessageAt: "2026-11-21T12:00:00.000Z",
        lastMessageAt: "2026-11-22T12:00:00.000Z",
      },
    ],
    pagination: { page: 1, pageSize: 25, totalItems: 1, totalPages: 1 },
    contactMode: "masked",
    searchScope: "name",
    appliedPeriod: {
      since: "2026-10-27",
      until: "2026-11-26",
      minSince: "2026-10-27",
      today: "2026-11-26",
      clamped: true,
    },
    ...overrides,
  };
}

async function render(
  query: Record<string, string>,
  ctx = context(),
  page = leadsPage(),
) {
  fetchMock.mockImplementation(async (_auth: unknown, path: string) =>
    path === "/context" ? ctx : page,
  );
  const element = await PublicLeadsPage({
    params: Promise.resolve({ token: TOKEN }),
    searchParams: Promise.resolve(query),
  });

  return renderToStaticMarkup(element);
}

describe("public report link: read-only Leads", () => {
  beforeEach(() => fetchMock.mockReset());

  it("shows the masked contact, the applied period and no way into the app", async () => {
    const html = await render({ since: "2020-01-01", k: "tkt" });

    expect(html).toContain("Joana Teste");
    expect(html).toContain("+55 11 9••••-•321");
    expect(html).toContain("Contato mascarado");
    expect(html).toContain('value="2026-10-27"');
    expect(html).toContain("Período ajustado ao limite de 30 dias");
    expect(html).toContain("Em observação");
    expect(html).toContain("Campanha Fictícia");
    // No detail, export, delete, conversion or CRM.
    expect(html).not.toMatch(/href="\/leads|href="\/crm|Exportar|Excluir|Converter/u);
    expect(html).toContain(`href="/r/${TOKEN}/leads?k=tkt"`);
    expect(html).toContain('name="k" value="tkt"');
    expect(html).toContain('placeholder="Nome do lead"');
  });

  it("forwards only the whitelisted filters", async () => {
    await render({
      search: "Joana",
      origin: "site",
      attribution: "organic",
      label: "VIP",
      channelId: "x",
      k: "tkt",
    });
    const path = fetchMock.mock.calls.find(
      ([, p]) => (p as string).startsWith("/leads"),
    )![1] as string;
    const params = new URLSearchParams(path.split("?")[1]);

    expect(params.get("search")).toBe("Joana");
    expect(params.has("origin")).toBe(false);
    expect(params.has("attribution")).toBe(false);
    expect(params.has("label")).toBe(false);
    expect(params.has("channelId")).toBe(false);
    expect(params.has("k")).toBe(false);
    expect(params.get("pageSize")).toBe("25");
  });

  it("full mode: searches name or phone and shows the contact as sent", async () => {
    const html = await render(
      {},
      context({ contactMode: "full" }),
      leadsPage({
        contactMode: "full",
        searchScope: "name_contact",
        items: [
          {
            ...leadsPage().items[0],
            contact: "+55 11 91234-5321",
            contactMasked: false,
          },
        ],
      }),
    );

    expect(html).toContain("+55 11 91234-5321");
    expect(html).not.toContain("Contato mascarado");
    expect(html).toContain('placeholder="Nome ou telefone"');
    expect(html).not.toContain('name="origin"');
    expect(html).not.toContain('name="attribution"');
  });

  it("explains that the masked search is by name only when nothing matches", async () => {
    const html = await render(
      { search: "5321" },
      context(),
      leadsPage({
        items: [],
        pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
      }),
    );

    expect(html).toContain("a busca é só pelo nome do lead");
  });
});
