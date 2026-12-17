import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReportLinkListDto } from "@wpptrack/shared";
import PublicReportPage from "../src/app/(public)/r/[token]/page";
import { ReportLinkSettingsSection } from "../src/app/(app)/settings/report-link-settings-section";

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn() }),
}));

const link = {
  id: "lnk_1",
  name: "Cliente Alfa",
  tokenPrefix: "rpl_AbCd1234",
  status: "active" as const,
  contactMode: "masked" as const,
  maxLookbackDays: 90,
  hasPassword: true,
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: "2026-11-26T12:00:00.000Z",
};

describe("ReportLinkSettingsSection", () => {
  it("renders nothing without permission", () => {
    const list: ReportLinkListDto = { canManage: false, links: [] };

    expect(
      renderToStaticMarkup(
        createElement(ReportLinkSettingsSection, { list, sectionNumber: "05" }),
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        createElement(ReportLinkSettingsSection, {
          list: null,
          sectionNumber: "05",
        }),
      ),
    ).toBe("");
  });

  it("renders the form and the list with revoke, without any secret", () => {
    const list: ReportLinkListDto = {
      canManage: true,
      links: [link, { ...link, id: "lnk_2", name: "Antigo", status: "revoked" }],
    };
    const html = renderToStaticMarkup(
      createElement(ReportLinkSettingsSection, { list, sectionNumber: "05" }),
    );

    expect(html).toContain('id="configuracao-links-relatorio"');
    expect(html).toContain('name="contactMode"');
    expect(html).toContain('name="maxLookbackDays"');
    expect(html).toContain("Mascarado (padrão)");
    expect(html).toContain("rpl_AbCd1234…");
    expect(html).toContain("Revogar");
    expect(html).toContain("Revogado");
    expect(html.match(/name="linkId"/g)).toHaveLength(1);
    expect(html).toContain("1 link ativo");
  });
});

describe("public report page", () => {
  it("shows \"Link indisponível\" for a malformed token without calling the API", async () => {
    const element = await PublicReportPage({
      params: Promise.resolve({ token: "nao-e-um-token" }),
    });
    expect(renderToStaticMarkup(element)).toContain("Link indisponível");
  });
});
