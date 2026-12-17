import {
  BadRequestException,
  HttpException,
  NotFoundException,
  RequestMethod,
  UnauthorizedException,
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PUBLIC_REPORT_QUERY_KEYS,
  PublicReportLinksController,
  assertPublicReportQuery,
} from "../src/public-report-links/public-report-links.controller";
import {
  generateReportLinkToken,
  hashReportLinkToken,
} from "../src/public-report-links/report-link.crypto";
import {
  REPORT_LINK_SKIP_TICKET,
  REPORT_LINK_THUMBNAIL_BUCKET,
  ReportLinkGuard,
  trustedVisitorIp,
  type ReportLinkRequest,
} from "../src/public-report-links/report-link.guard";
import {
  ReportLinkResponseCache,
  reportLinkCacheKey,
} from "../src/public-report-links/report-link-cache";
import {
  clampReportLinkPeriod,
  defaultReportLinkPeriod,
} from "../src/public-report-links/report-link-period";
import {
  REPORT_LINK_LINK_LIMIT,
  REPORT_LINK_THUMB_VISITOR_LIMIT,
  REPORT_LINK_UNLOCK_LIMIT,
  REPORT_LINK_VISITOR_LIMIT,
  ReportLinkRateLimitService,
} from "../src/public-report-links/report-link-rate-limit.service";
import {
  REPORT_LINK_TICKET_TTL_MS,
  issueReportLinkTicket,
  reportLinkTicketKey,
  verifyReportLinkTicket,
} from "../src/public-report-links/report-link-ticket";

const TOKEN = generateReportLinkToken();
const KEY = reportLinkTicketKey({ JWT_REFRESH_SECRET: "test-secret" })!;

function linkRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "lnk_1",
    name: "Cliente X",
    workspaceId: "ws_1",
    passwordHash: null,
    passwordVersion: 1,
    contactMode: "masked",
    maxLookbackDays: 90,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    workspace: {
      name: "Loja Fictícia",
      operationalStatus: "active",
      conversionCurrency: "BRL",
    },
    ...overrides,
  };
}

function setup(options: {
  link?: Record<string, unknown> | null;
  skipTicket?: boolean;
  thumbnail?: boolean;
} = {}) {
  const prisma = {
    workspaceReportLink: {
      findUnique: vi.fn().mockResolvedValue(
        options.link === null ? null : linkRow(options.link),
      ),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const rateLimit = new ReportLinkRateLimitService();
  const reflector = {
    getAllAndOverride: vi.fn((key: string) =>
      key === REPORT_LINK_THUMBNAIL_BUCKET
        ? (options.thumbnail ?? false)
        : (options.skipTicket ?? false),
    ),
  } as unknown as Reflector;
  const guard = new ReportLinkGuard(
    prisma as never,
    rateLimit,
    reflector,
  );

  return { guard, prisma, rateLimit };
}

function contextFor(headers: Record<string, string>) {
  const request: ReportLinkRequest = { headers };
  return {
    request,
    context: {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => undefined,
      getClass: () => undefined,
    } as never,
  };
}

const bearer = (extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${TOKEN}`,
  ...extra,
});

describe("ReportLinkGuard", () => {
  beforeEach(() => {
    process.env.JWT_REFRESH_SECRET = "test-secret";
    delete process.env.PUBLIC_REPORT_PROXY_SECRET;
  });

  afterEach(() => {
    delete process.env.JWT_REFRESH_SECRET;
    delete process.env.PUBLIC_REPORT_PROXY_SECRET;
  });

  it("opens an active link and looks it up by the SHA-256 of the token", async () => {
    const { guard, prisma } = setup();
    const { request, context } = contextFor(bearer());

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(prisma.workspaceReportLink.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hashReportLinkToken(TOKEN) } }),
    );
    expect(request.reportLink).toMatchObject({
      linkId: "lnk_1",
      workspaceId: "ws_1",
      workspaceName: "Loja Fictícia",
      visitorIp: null,
    });
  });

  it.each([
    ["no header", {}],
    ["wrong shape", { authorization: "Bearer rtd_abc" }],
  ])("answers 404 for %s", async (_label, headers) => {
    const { guard } = setup();
    await expect(
      guard.canActivate(contextFor(headers as Record<string, string>).context),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ["unknown", null],
    ["revoked", { revokedAt: new Date("2026-11-01T00:00:00Z") }],
    ["expired", { expiresAt: new Date(Date.now() - 1000) }],
    [
      "operationally blocked",
      {
        workspace: {
          name: "x",
          operationalStatus: "blocked",
          conversionCurrency: "BRL",
        },
      },
    ],
  ])("answers the same 404 for a %s link", async (_label, link) => {
    const { guard } = setup({ link: link as Record<string, unknown> | null });
    const error = await guard
      .canActivate(contextFor(bearer()).context)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({
      code: "report_link_unavailable",
      message: "Link indisponível.",
    });
  });

  it("requires a valid ticket when the link has a password", async () => {
    const { guard } = setup({ link: { passwordHash: "hash" } });
    const error = await guard
      .canActivate(contextFor(bearer()).context)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: "report_link_password_required",
    });

    const { ticket } = issueReportLinkTicket(KEY, {
      linkId: "lnk_1",
      passwordVersion: 1,
      passwordHash: "hash",
    });
    await expect(
      guard.canActivate(
        contextFor(bearer({ "x-report-ticket": ticket })).context,
      ),
    ).resolves.toBe(true);
  });

  it("refuses an expired ticket, another link's ticket and an old password version", async () => {
    const { guard } = setup({ link: { passwordHash: "hash", passwordVersion: 2 } });
    const tickets = [
      issueReportLinkTicket(
        KEY,
        { linkId: "lnk_1", passwordVersion: 2, passwordHash: "hash" },
        Date.now() - REPORT_LINK_TICKET_TTL_MS - 1000,
      ).ticket,
      issueReportLinkTicket(KEY, { linkId: "lnk_2", passwordVersion: 2, passwordHash: "hash" }).ticket,
      issueReportLinkTicket(KEY, { linkId: "lnk_1", passwordVersion: 1, passwordHash: "hash" }).ticket,
      issueReportLinkTicket(KEY, {
        linkId: "lnk_1",
        passwordVersion: 2,
        passwordHash: "other-hash",
      }).ticket,
      "tampered.signature",
    ];

    for (const ticket of tickets) {
      await expect(
        guard.canActivate(
          contextFor(bearer({ "x-report-ticket": ticket })).context,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
  });

  it("lets the unlock route through without a ticket", async () => {
    const { guard } = setup({ link: { passwordHash: "hash" }, skipTicket: true });
    await expect(guard.canActivate(contextFor(bearer()).context)).resolves.toBe(
      true,
    );
  });

  it("updates lastUsedAt at most once a minute", async () => {
    const { guard, prisma } = setup();

    await guard.canActivate(contextFor(bearer()).context);
    await guard.canActivate(contextFor(bearer()).context);
    await guard.canActivate(contextFor(bearer()).context);

    expect(prisma.workspaceReportLink.updateMany).toHaveBeenCalledTimes(1);
  });

  it("answers 429 over 300 calls a minute on one link", async () => {
    const { guard, rateLimit } = setup();
    const now = Date.now();

    for (let index = 0; index < REPORT_LINK_LINK_LIMIT; index += 1) {
      await rateLimit.hit("link:lnk_1", REPORT_LINK_LINK_LIMIT, now);
    }

    const error = await guard
      .canActivate(contextFor(bearer()).context)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
  });
});

describe("rate limit under normal use", () => {
  const visitor = {
    "x-report-visitor-ip": "203.0.113.7",
    "x-report-proxy-secret": "shared",
  };

  beforeEach(() => {
    process.env.JWT_REFRESH_SECRET = "test-secret";
    process.env.PUBLIC_REPORT_PROXY_SECRET = "shared";
  });

  afterEach(() => {
    delete process.env.JWT_REFRESH_SECRET;
    delete process.env.PUBLIC_REPORT_PROXY_SECRET;
  });

  it("never answers 429 to a minute of heavy browsing (Insights, tabs, pages)", async () => {
    const { guard } = setup();
    // A screen load = context + up to 3 report calls (Insights: 2 rankings).
    // 40 interactions in one minute is far more than a person does.
    const calls = 40 * 4;

    expect(calls).toBeLessThanOrEqual(REPORT_LINK_VISITOR_LIMIT);
    for (let index = 0; index < calls; index += 1) {
      await expect(
        guard.canActivate(contextFor(bearer(visitor)).context),
      ).resolves.toBe(true);
    }
  });

  it("keeps the 100 thumbnails of a page out of the report budget", async () => {
    const thumbs = setup({ thumbnail: true });
    const now = Date.now();

    for (let index = 0; index < 100; index += 1) {
      await thumbs.guard.canActivate(contextFor(bearer(visitor)).context);
    }
    // Same Redis-less memory service: the read buckets are untouched.
    expect(await thumbs.rateLimit.hit("visitor:lnk_1:203.0.113.7", 1, now)).toBe(
      true,
    );
    expect(REPORT_LINK_THUMB_VISITOR_LIMIT).toBeGreaterThanOrEqual(100);
  });

  it("still limits one visitor past the read budget", async () => {
    const { guard } = setup();
    let status = 0;

    for (let index = 0; index <= REPORT_LINK_VISITOR_LIMIT; index += 1) {
      try {
        await guard.canActivate(contextFor(bearer(visitor)).context);
      } catch (caught) {
        status = (caught as HttpException).getStatus();
      }
    }

    expect(status).toBe(429);
  });

  it("marks only the thumbnail route", () => {
    const prototype = PublicReportLinksController.prototype as unknown as Record<
      string,
      object
    >;

    expect(
      Reflect.getMetadata(
        REPORT_LINK_THUMBNAIL_BUCKET,
        prototype.creativeThumbnail,
      ),
    ).toBe(true);
    expect(
      Reflect.getMetadata(REPORT_LINK_THUMBNAIL_BUCKET, prototype.campaigns),
    ).toBeUndefined();
  });
});

describe("visitor IP from the Next server", () => {
  const headers = {
    "x-report-visitor-ip": "203.0.113.7",
    "x-report-proxy-secret": "shared",
  };

  it("is ignored without PUBLIC_REPORT_PROXY_SECRET", () => {
    expect(trustedVisitorIp(headers, undefined)).toBeNull();
  });

  it("is ignored with the wrong secret", () => {
    expect(trustedVisitorIp(headers, "other")).toBeNull();
  });

  it("is accepted with the shared secret", () => {
    expect(trustedVisitorIp(headers, "shared")).toBe("203.0.113.7");
  });

  it("refuses something that is not an IP", () => {
    expect(
      trustedVisitorIp({ ...headers, "x-report-visitor-ip": "a b" }, "shared"),
    ).toBeNull();
  });
});

describe("ReportLinkRateLimitService (memory fallback)", () => {
  it("allows the limit and refuses the next call in the same minute", async () => {
    const service = new ReportLinkRateLimitService();
    const now = 1_700_000_000_000;

    for (let index = 0; index < REPORT_LINK_VISITOR_LIMIT; index += 1) {
      expect(await service.hit("v", REPORT_LINK_VISITOR_LIMIT, now)).toBe(true);
    }

    expect(await service.hit("v", REPORT_LINK_VISITOR_LIMIT, now)).toBe(false);
    expect(await service.hit("v", REPORT_LINK_VISITOR_LIMIT, now + 60_000)).toBe(
      true,
    );
  });

  it("uses Redis when available", async () => {
    let count = 0;
    const redis = {
      incr: vi.fn(async () => ++count),
      pexpire: vi.fn().mockResolvedValue(1),
    };
    const service = new ReportLinkRateLimitService({
      client: Promise.resolve(redis),
    } as never);

    expect(await service.hit("u", 1)).toBe(true);
    expect(await service.hit("u", 1)).toBe(false);
    expect(redis.pexpire).toHaveBeenCalledTimes(1);
  });
});

describe("clampReportLinkPeriod", () => {
  const today = "2026-11-26";

  it("defaults to the last 7 days", () => {
    expect(clampReportLinkPeriod({}, 90, today)).toMatchObject({
      since: "2026-11-20",
      until: today,
      rangeLabel: "Últimos 7 dias",
      clamped: false,
    });
  });

  it("keeps the default inside a short limit", () => {
    expect(defaultReportLinkPeriod(3, today)).toEqual({
      since: "2026-11-23",
      until: today,
    });
  });

  it("cuts since to today − maxLookbackDays and until to today", () => {
    expect(
      clampReportLinkPeriod(
        { since: "2025-01-01", until: "2027-01-01" },
        30,
        today,
      ),
    ).toMatchObject({
      since: "2026-10-27",
      until: today,
      minSince: "2026-10-27",
      clamped: true,
    });
  });

  it("keeps a period inside the limit untouched", () => {
    expect(
      clampReportLinkPeriod(
        { since: "2026-11-01", until: "2026-11-10" },
        90,
        today,
      ),
    ).toMatchObject({ since: "2026-11-01", until: "2026-11-10", clamped: false });
  });

  it("collapses a period entirely before the limit to the limit day", () => {
    expect(
      clampReportLinkPeriod(
        { since: "2020-01-01", until: "2020-01-31" },
        30,
        today,
      ),
    ).toMatchObject({ since: "2026-10-27", until: "2026-10-27", clamped: true });
  });

  it("rejects malformed and inverted periods", () => {
    expect(() =>
      clampReportLinkPeriod({ since: "2026-11-10" }, 90, today),
    ).toThrow(BadRequestException);
    expect(() =>
      clampReportLinkPeriod(
        { since: "2026-11-10", until: "2026-11-01" },
        90,
        today,
      ),
    ).toThrow(BadRequestException);
  });
});

describe("report link ticket", () => {
  it("is not issued in production without JWT_REFRESH_SECRET", () => {
    expect(reportLinkTicketKey({ NODE_ENV: "production" })).toBeNull();
  });

  it("round-trips for the same link and version", () => {
    const { ticket } = issueReportLinkTicket(KEY, {
      linkId: "lnk_1",
      passwordVersion: 3,
      passwordHash: "hash",
    });
    expect(
      verifyReportLinkTicket(KEY, ticket, {
        id: "lnk_1",
        passwordVersion: 3,
        passwordHash: "hash",
      }),
    ).toBe(true);
    const otherKey = reportLinkTicketKey({ JWT_REFRESH_SECRET: "other" })!;
    expect(
      verifyReportLinkTicket(otherKey, ticket, {
        id: "lnk_1",
        passwordVersion: 3,
        passwordHash: "hash",
      }),
    ).toBe(false);
  });
});

describe("response cache", () => {
  it("normalizes the query order", () => {
    expect(reportLinkCacheKey("l", "r", { b: "2", a: "1" })).toBe(
      reportLinkCacheKey("l", "r", { a: "1", b: "2" }),
    );
  });

  it("does not collide when values contain & or =", () => {
    expect(reportLinkCacheKey("l", "r", { a: "1&b=2" })).not.toBe(
      reportLinkCacheKey("l", "r", { a: "1", b: "2" }),
    );
    expect(reportLinkCacheKey("l", "r", { a: ["x,y"] })).not.toBe(
      reportLinkCacheKey("l", "r", { a: ["x", "y"] }),
    );
  });

  it("serves the same answer for 60s", async () => {
    const cache = new ReportLinkResponseCache();
    const load = vi.fn().mockResolvedValue({ ok: true });

    await cache.getOrLoad("k", load, 0);
    await cache.getOrLoad("k", load, 59_000);
    expect(load).toHaveBeenCalledTimes(1);
    await cache.getOrLoad("k", load, 61_000);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("PublicReportLinksController", () => {
  const principal = {
    linkId: "lnk_1",
    linkName: "Cliente X",
    workspaceId: "ws_1",
    workspaceName: "Loja Fictícia",
    conversionCurrency: "BRL",
    contactMode: "masked" as const,
    maxLookbackDays: 30,
    passwordHash: "hash",
    passwordVersion: 1,
    visitorIp: "203.0.113.7",
  };

  function controllerSetup() {
    const prisma = {
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      metaReportingAccount: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ currency: "USD", currencyOverride: null }]),
      },
    };
    const passwords = {
      verify: vi.fn(async (password: string) => password === "segredo"),
    };
    const reporting = {
      getCampaignReportOverview: vi.fn().mockResolvedValue({ campaigns: [] }),
      getCampaignOptions: vi.fn().mockResolvedValue({ campaigns: [] }),
      getAdSetReportOverview: vi.fn().mockResolvedValue({ adSets: [] }),
      getAdReportOverview: vi.fn().mockResolvedValue({ ads: [] }),
    };
    const thumbnails = {
      findStoredThumbnailForAd: vi.fn().mockResolvedValue({
        bytes: Buffer.from("img"),
        contentType: "image/png",
        version: "abc123",
      }),
    };
    const leads = {
      listLeadsPage: vi.fn().mockResolvedValue({
        items: [],
        pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
      }),
    };
    const controller = new PublicReportLinksController(
      prisma as never,
      passwords as never,
      reporting as never,
      new ReportLinkRateLimitService(),
      thumbnails as never,
      leads as never,
    );

    return {
      controller,
      leads,
      prisma,
      passwords,
      reporting,
      thumbnails,
    };
  }

  beforeEach(() => {
    process.env.JWT_REFRESH_SECRET = "test-secret";
  });

  it("has no mutation route: only GET, plus the POST unlock", () => {
    const prototype = PublicReportLinksController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routes = Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== "constructor")
      .map((name) => ({
        name,
        method: Reflect.getMetadata(METHOD_METADATA, prototype[name] as object),
        path: Reflect.getMetadata(PATH_METADATA, prototype[name] as object),
      }))
      .filter((route) => route.method !== undefined);

    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      if (route.method === RequestMethod.POST) {
        expect(route.path).toBe("unlock");
      } else {
        expect(route.method).toBe(RequestMethod.GET);
      }
    }
    expect(
      routes.some((route) => /sync|export|status|budget|retry/.test(route.path)),
    ).toBe(false);
    expect(
      Reflect.getMetadata(REPORT_LINK_SKIP_TICKET, prototype.unlock as object),
    ).toBe(true);
  });

  it.each([
    "search",
    "label",
    "eventName",
    "channelId",
    "whatsappInstanceId",
    "adAccountId",
    "businessId",
    "nameContains",
    "utm_source",
    "delivery",
    "origin",
  ])("rejects the forbidden filter %s", async (key) => {
    const { controller, reporting } = controllerSetup();
    const request = { headers: {}, reportLink: principal };

    await expect(
      controller.campaigns(request, { [key]: "x" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(reporting.getCampaignReportOverview).not.toHaveBeenCalled();
    expect(() =>
      assertPublicReportQuery({ [key]: "x" }, PUBLIC_REPORT_QUERY_KEYS.campaignOptions),
    ).toThrow(BadRequestException);
  });

  it("calls the same service with the link workspace and the clamped period", async () => {
    const { controller, reporting } = controllerSetup();
    const result = (await controller.campaigns(
      { headers: {}, reportLink: principal },
      {
        since: "2020-01-01",
        until: "2099-01-01",
        campaignId: "cmp_1",
        includeSummary: "true",
        includeDaily: "true",
      },
    )) as { appliedPeriod: { clamped: boolean; since: string } };

    expect(reporting.getCampaignReportOverview).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws_1",
        campaignId: "cmp_1",
        includeSummary: true,
        includeDaily: true,
      }),
    );
    const input = reporting.getCampaignReportOverview.mock.calls[0]![0] as {
      since: string;
      until: string;
    };
    expect(input.since).toBe(result.appliedPeriod.since);
    expect(input.until <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)).toBe(true);
    expect(result.appliedPeriod.clamped).toBe(true);
  });

  it("refuses a wrong password, audits it without secrets, and rate limits", async () => {
    const { controller, prisma } = controllerSetup();
    const request = { headers: {}, reportLink: principal };

    await expect(
      controller.unlock(request, { password: "errada" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const audit = JSON.stringify(prisma.auditLog.create.mock.calls[0]![0]);
    expect(audit).toContain("report_link.unlock_failed");
    expect(audit).not.toContain("errada");
    expect(audit).not.toContain("rpl_");

    const ok = await controller.unlock(request, { password: "segredo" });
    expect(
      verifyReportLinkTicket(KEY, ok.ticket, {
        id: "lnk_1",
        passwordVersion: 1,
        passwordHash: "hash",
      }),
    ).toBe(true);

    for (let index = 2; index < REPORT_LINK_UNLOCK_LIMIT; index += 1) {
      await controller.unlock(request, { password: "segredo" });
    }
    const error = await controller
      .unlock(request, { password: "segredo" })
      .catch((caught: unknown) => caught);
    expect((error as HttpException).getStatus()).toBe(429);
  });

  it("answers 401 (and audits) for a password over the bcrypt limit", async () => {
    const { controller, passwords, prisma } = controllerSetup();

    await expect(
      controller.unlock(
        { headers: {}, reportLink: principal },
        { password: "á".repeat(60) },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(passwords.verify).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it("caps unlock attempts per link at 20/min across different IPs", async () => {
    const { controller } = controllerSetup();
    let status = 0;

    for (let index = 0; index < 21; index += 1) {
      const request = {
        headers: {},
        reportLink: { ...principal, visitorIp: `10.0.0.${index + 1}` },
      };
      try {
        await controller.unlock(request, { password: "segredo" });
      } catch (caught) {
        status = (caught as HttpException).getStatus();
        expect(index).toBe(20);
      }
    }

    expect(status).toBe(429);
  });

  it("guards the whole controller with the report link guard", () => {
    const guards = Reflect.getMetadata(
      "__guards__",
      PublicReportLinksController,
    ) as unknown[];

    expect(guards).toContain(ReportLinkGuard);
  });

  describe("Relatorios (performance routes)", () => {
    const request = { headers: {}, reportLink: principal };

    it.each([
      "adAccountId",
      "adAccountIds",
      "businessId",
      "whatsappInstanceId",
      "whatsappClassification",
      "selectedIds",
      "compareSince",
      "compareUntil",
      "campaignIds",
      "origin",
      "reportOrigin",
      "utm_source",
    ])("rejects the forbidden filter %s on every level", async (key) => {
      const { controller, reporting } = controllerSetup();

      for (const call of <Array<(request: unknown, query: unknown) => Promise<unknown>>>[
        controller.performanceCampaigns,
        controller.performanceAdSets,
        controller.performanceAds,
      ]) {
        await expect(
          call.call(controller, request, { [key]: "x" }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(reporting.getCampaignReportOverview).not.toHaveBeenCalled();
      expect(reporting.getAdSetReportOverview).not.toHaveBeenCalled();
      expect(reporting.getAdReportOverview).not.toHaveBeenCalled();
    });

    it("clamps the period and scopes to the link workspace on all three levels", async () => {
      const { controller, reporting } = controllerSetup();
      const query = {
        since: "2020-01-01",
        until: "2099-01-01",
        nameContains: "black",
        status: "active",
        sort: "purchases",
        dir: "desc",
      };
      const campaigns = (await controller.performanceCampaigns(
        request,
        query,
      )) as { appliedPeriod: { clamped: boolean } };
      await controller.performanceAdSets(request, query);
      await controller.performanceAds(request, query);

      expect(campaigns.appliedPeriod.clamped).toBe(true);

      for (const mock of [
        reporting.getCampaignReportOverview,
        reporting.getAdSetReportOverview,
        reporting.getAdReportOverview,
      ]) {
        const input = mock.mock.calls[0]![0] as {
          workspaceId: string;
          since: string;
          until: string;
          nameContains: string;
        };
        const minSince = new Date(Date.now() - 31 * 86_400_000)
          .toISOString()
          .slice(0, 10);

        expect(input.workspaceId).toBe("ws_1");
        expect(input.nameContains).toBe("black");
        expect(input.since >= minSince).toBe(true);
        expect(input.until <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)).toBe(true);
      }
    });

    it("never sends a campaign sync or an account filter to the service", async () => {
      const { controller, reporting } = controllerSetup();

      await controller.performanceAds(request, { adSetId: "set_1" });

      const input = reporting.getAdReportOverview.mock.calls[0]![0] as Record<
        string,
        unknown
      >;
      expect(input.adSetId).toBe("set_1");
      expect(input).not.toHaveProperty("adAccountId");
      expect(input).not.toHaveProperty("businessId");
      expect(input).not.toHaveProperty("selectedEntityIds");
    });

    it("serves the stored creative thumbnail of the link workspace only", async () => {
      const { controller, thumbnails } = controllerSetup();
      const response = { setHeader: vi.fn() };

      await controller.creativeThumbnail(request, "123_abc", response);
      expect(thumbnails.findStoredThumbnailForAd).toHaveBeenCalledWith(
        "ws_1",
        "123_abc",
      );
      expect(response.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "private, max-age=10800",
      );

      await expect(
        controller.creativeThumbnail(request, "../etc", response),
      ).rejects.toBeInstanceOf(BadRequestException);
      thumbnails.findStoredThumbnailForAd.mockResolvedValueOnce(null);
      await expect(
        controller.creativeThumbnail(request, "999", response),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it("returns the context with currencies and the period limit", async () => {
    const { controller } = controllerSetup();
    const context = await controller.context({
      headers: {},
      reportLink: principal,
    });

    expect(context).toMatchObject({
      workspaceName: "Loja Fictícia",
      currencies: ["BRL", "USD"],
      maxLookbackDays: 30,
      contactMode: "masked",
    });
  });
});
