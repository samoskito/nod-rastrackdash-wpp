import { BadRequestException, RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { LeadListItemDto } from "@wpptrack/shared";
import { describe, expect, it, vi } from "vitest";
import {
  PUBLIC_REPORT_QUERY_KEYS,
  PublicReportLinksController,
} from "../src/public-report-links/public-report-links.controller";
import {
  maskReportLinkEmail,
  maskReportLinkPhone,
  maskedSearchAllowed,
  scrubContactLike,
  toPublicReportLead,
} from "../src/public-report-links/report-link-leads";
import { ReportLinkGuard } from "../src/public-report-links/report-link.guard";
import { ReportLinkRateLimitService } from "../src/public-report-links/report-link-rate-limit.service";

// Fake data only (fictitious names, 555-style numbers, example.com).
const PHONE = "+55 11 91234-5321";
const EMAIL = "joana.teste@example.com";

function lead(overrides: Partial<LeadListItemDto> = {}): LeadListItemDto {
  return {
    id: "lead_internal_1",
    workspaceId: "ws_secret",
    name: "Joana Teste",
    phoneDisplay: PHONE,
    phoneHash: "hash_should_never_leave",
    status: "new",
    source: "uazapi",
    labels: ["VIP"],
    campaignId: "cmp_internal_9",
    campaignName: "Campanha Fictícia",
    adSetId: "adset_internal_9",
    adId: "ad_internal_9",
    lastEventName: "LeadSubmitted",
    firstMessageAt: "2026-11-20T12:00:00.000Z",
    lastMessageAt: "2026-11-21T12:00:00.000Z",
    createdAt: "2026-11-20T12:00:00.000Z",
    updatedAt: "2026-11-21T12:00:00.000Z",
    ...overrides,
  };
}

const INTERNAL = [
  "lead_internal_1",
  "ws_secret",
  "hash_should_never_leave",
  "cmp_internal_9",
  "adset_internal_9",
  "ad_internal_9",
];

describe("masking", () => {
  it("masks a BR mobile keeping DDD and the last 3 digits", () => {
    expect(maskReportLinkPhone(PHONE)).toBe("+55 11 9••••-•321");
    expect(maskReportLinkPhone("5511912345321")).toBe("+55 11 9••••-•321");
    expect(maskReportLinkPhone("+55 21 3123-4567")).toBe("+55 21 ••••-•567");
  });

  it("masks other countries and short values", () => {
    expect(maskReportLinkPhone("+1 202 555 0147")).toBe("+••••••••147");
    expect(maskReportLinkPhone("123")).toBe("••••");
  });

  it("masks an e-mail keeping 2 letters and the domain", () => {
    expect(maskReportLinkEmail(EMAIL)).toBe("jo•••@example.com");
    expect(maskReportLinkEmail("a@example.com")).toBe("a•••@example.com");
  });

  it("scrubs a phone or e-mail written inside free text", () => {
    expect(scrubContactLike("5511912345321")).toBe("+55 11 9••••-•321");
    expect(scrubContactLike("Contato joana.teste@example.com")).toBe(
      "Contato jo•••@example.com",
    );
    expect(scrubContactLike("Black Friday 2026")).toBe("Black Friday 2026");
  });

  it("blocks digits and @ in the masked search", () => {
    expect(maskedSearchAllowed("Joana")).toBe(true);
    expect(maskedSearchAllowed("5321")).toBe(false);
    expect(maskedSearchAllowed("joana@")).toBe(false);
    // Full-width and other-script digits, full-width @.
    expect(maskedSearchAllowed("５３２１")).toBe(false);
    expect(maskedSearchAllowed("٥٣٢١")).toBe(false);
    expect(maskedSearchAllowed("joana＠")).toBe(false);
  });

  it("masks Unicode digits (full-width and other scripts)", () => {
    const fullWidth = scrubContactLike("Contato ５５１１９１２３４５３２１");
    expect(fullWidth).toBe("Contato +55 11 9••••-•321");
    const arabic = scrubContactLike("٥٥١١٩١٢٣٤٥٣٢١");
    expect(arabic).not.toMatch(/٩١٢٣٤/u);
    expect(arabic).toMatch(/^•+٣٢١$/u);
    expect(maskReportLinkPhone("+５５ １１ ９１２３４-５３２１")).toBe(
      "+55 11 9••••-•321",
    );
  });

  it("masks numbers split with / or _", () => {
    expect(scrubContactLike("11/91234/5321")).toBe("••••••••321");
    expect(scrubContactLike("tel_11_91234_5321")).toBe("tel_••••••••321");
    expect(scrubContactLike("11–91234–5321")).toBe("••••••••321");
  });

  it("masks an e-mail without a dot in the domain", () => {
    expect(scrubContactLike("joao@gmail")).toBe("jo•••@gmail");
    expect(scrubContactLike("Fale com joao＠gmail")).toBe("Fale com jo•••@gmail");
  });
});

describe("toPublicReportLead", () => {
  it("masked: no raw phone, e-mail or internal id anywhere in the row", () => {
    const rows = [
      lead(),
      lead({ name: EMAIL, phoneDisplay: null }),
      // Contact saved only with the number, label and campaign with contacts.
      lead({
        name: "5511912345321",
        labels: [EMAIL],
        campaignName: "promo 11 91234-5321",
      }),
    ].map((row) => toPublicReportLead(row, "masked"));
    const json = JSON.stringify(rows);

    for (const secret of [...INTERNAL, PHONE, EMAIL, "91234", "912345321", "joana.teste"]) {
      expect(json).not.toContain(secret);
    }
    expect(rows[0]).toMatchObject({
      name: "Joana Teste",
      contact: "+55 11 9••••-•321",
      contactMasked: true,
      campaignLabel: "Campanha Fictícia",
    });
    expect(rows[1]).toMatchObject({
      name: "jo•••@example.com",
      contact: null,
      contactMasked: false,
    });
    expect(rows[2]!.name).toBe("+55 11 9••••-•321");
  });

  it("full: shows the contact but still no internal id or hash", () => {
    const row = toPublicReportLead(lead(), "full");
    const json = JSON.stringify(row);

    expect(row.contact).toBe(PHONE);
    expect(row.contactMasked).toBe(false);
    for (const secret of INTERNAL) {
      expect(json).not.toContain(secret);
    }
    expect(Object.keys(row).sort()).toEqual(
      [
        "campaignLabel",
        "contact",
        "contactMasked",
        "firstMessageAt",
        "labels",
        "lastEventName",
        "lastMessageAt",
        "name",
        "observationOnly",
        "sourceLabel",
        "status",
      ].sort(),
    );
  });

  it("marks the stage of a rule in observation", () => {
    expect(toPublicReportLead(lead(), "full").observationOnly).toBe(false);
    expect(
      toPublicReportLead(lead({ stageObservation: true }), "full")
        .observationOnly,
    ).toBe(true);
  });

  it("never uses the ad id as the origin text", () => {
    expect(toPublicReportLead(lead({ source: null }), "full").sourceLabel).toBe(
      "Origem parcial",
    );
  });
});

describe("GET /public/report-links/leads", () => {
  function principal(contactMode: "masked" | "full" = "masked") {
    return {
      linkId: "lnk_1",
      linkName: "Cliente X",
      workspaceId: "ws_1",
      workspaceName: "Loja Fictícia",
      conversionCurrency: "BRL",
      contactMode,
      maxLookbackDays: 30,
      passwordHash: null,
      passwordVersion: 1,
      visitorIp: null,
    };
  }

  function setup() {
    const leads = {
      listLeadsPage: vi.fn().mockResolvedValue({
        items: [
          lead(),
          lead({ name: EMAIL }),
        ],
        pagination: { page: 1, pageSize: 25, totalItems: 2, totalPages: 1 },
        attributionCounts: { paid: 2, organic: 0 },
      }),
    };
    const controller = new PublicReportLinksController(
      {} as never,
      {} as never,
      {} as never,
      new ReportLinkRateLimitService(),
      {} as never,
      leads as never,
    );

    return { controller, leads };
  }

  const request = (mode: "masked" | "full" = "masked") => ({
    headers: {},
    reportLink: principal(mode),
  });

  it("is a GET behind the report link guard", () => {
    const handler = PublicReportLinksController.prototype.leadsPage as object;

    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("leads");
    expect(
      Reflect.getMetadata("__guards__", PublicReportLinksController),
    ).toContain(ReportLinkGuard);
  });

  it("masks phone and e-mail in the response and searches the name only", async () => {
    const { controller, leads } = setup();
    const result = await controller.leadsPage(request(), { search: "Joana" });
    const json = JSON.stringify(result);

    expect(json).not.toContain(PHONE);
    expect(json).not.toContain(EMAIL);
    for (const secret of INTERNAL) {
      expect(json).not.toContain(secret);
    }
    expect(result.items.map((item) => [item.name, item.contact])).toEqual([
      ["Joana Teste", "+55 11 9••••-•321"],
      ["jo•••@example.com", "+55 11 9••••-•321"],
    ]);
    expect(result.searchScope).toBe("name");
    expect(leads.listLeadsPage).toHaveBeenCalledWith(
      "ws_1",
      expect.objectContaining({ search: "Joana" }),
      { searchScope: "name" },
    );
  });

  it.each(["11912345321", "5321", "joana@example.com"])(
    "masked: the search %s never reaches the database (no oracle)",
    async (search) => {
      const { controller, leads } = setup();
      const result = await controller.leadsPage(request(), { search });

      expect(result.items).toEqual([]);
      expect(result.pagination.totalItems).toBe(0);
      expect(leads.listLeadsPage).not.toHaveBeenCalled();
    },
  );

  it("full: shows the contact and searches name and phone", async () => {
    const { controller, leads } = setup();
    const result = await controller.leadsPage(request("full"), {
      search: "5321",
    });

    expect(result.items[0]!.contact).toBe(PHONE);
    expect(result.searchScope).toBe("name_contact");
    expect(leads.listLeadsPage).toHaveBeenCalledWith(
      "ws_1",
      expect.objectContaining({ search: "5321" }),
      { searchScope: "all" },
    );
  });

  it("keeps masked and full answers in separate cache entries", async () => {
    const { controller, leads } = setup();

    const masked = await controller.leadsPage(request("masked"), {});
    const again = await controller.leadsPage(request("masked"), {});
    const full = await controller.leadsPage(request("full"), {});

    expect(leads.listLeadsPage).toHaveBeenCalledTimes(2);
    expect(again).toBe(masked);
    expect(masked.items[0]!.contact).toBe("+55 11 9••••-•321");
    expect(full.items[0]!.contact).toBe(PHONE);
  });

  it("clamps the period to the link limit and returns appliedPeriod", async () => {
    const { controller, leads } = setup();
    const result = await controller.leadsPage(request(), {
      since: "2020-01-01",
      until: "2099-12-31",
    });
    const input = leads.listLeadsPage.mock.calls[0]![1] as {
      since: string;
      until: string;
    };

    expect(result.appliedPeriod.clamped).toBe(true);
    expect(input.since).toBe(result.appliedPeriod.minSince);
    expect(input.until).toBe(result.appliedPeriod.today);
  });

  it("caps the page size at 50 and the page at 200", async () => {
    const { controller, leads } = setup();
    await controller.leadsPage(request(), { pageSize: "500", page: "99999" });

    expect(leads.listLeadsPage).toHaveBeenCalledWith(
      "ws_1",
      expect.objectContaining({ pageSize: 50, page: 200 }),
      expect.anything(),
    );
  });

  it.each([
    ["label", "VIP"],
    ["eventName", "Purchase"],
    ["channelId", "ch_1"],
    ["whatsappInstanceId", "wi_1"],
    ["campaignId", "cmp_1"],
    ["base", "returning"],
    ["utm_source", "x"],
    ["format", "csv"],
    ["maskSensitive", "0"],
    ["origin", "ctwa"],
  ])("rejects the forbidden filter %s", async (key, value) => {
    const { controller, leads } = setup();

    await expect(
      controller.leadsPage(request(), { [key]: value }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(leads.listLeadsPage).not.toHaveBeenCalled();
    expect(PUBLIC_REPORT_QUERY_KEYS.leads).not.toContain(key);
  });

  it.each([
    { status: "hacked" },
    { attribution: "all" },
    { pageSize: "-1" },
  ])("rejects an invalid value %o", async (query) => {
    const { controller, leads } = setup();

    await expect(controller.leadsPage(request(), query)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(leads.listLeadsPage).not.toHaveBeenCalled();
  });
});
