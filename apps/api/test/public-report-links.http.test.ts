import "reflect-metadata";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PasswordService } from "../src/auth/password.service";
import { PrismaService } from "../src/common/prisma/prisma.service";
import { MetaCreativeThumbnailService } from "../src/integrations/meta/meta-creative-thumbnail.service";
import { LeadsService } from "../src/leads/leads.service";
import { LicenseClientService } from "../src/licensing-client/license-client.service";
import { LicenseSoftlockGuard } from "../src/licensing-client/license-softlock.guard";
import { PublicReportLinksController } from "../src/public-report-links/public-report-links.controller";
import { ReportLinkRateLimitService } from "../src/public-report-links/report-link-rate-limit.service";
import {
  generateReportLinkToken,
  hashReportLinkToken,
} from "../src/public-report-links/report-link.crypto";
import { ReportLinkGuard } from "../src/public-report-links/report-link.guard";
import { MetaReportingService } from "../src/reporting/meta-reporting.service";

// Real HTTP: license guard, report link guard and controller, two workspaces.
const TOKEN_A = generateReportLinkToken();
const TOKEN_B = generateReportLinkToken();
const PASSWORD = "senha-de-teste";
const apps: INestApplication[] = [];

async function harness(options: { locked?: boolean } = {}) {
  const passwords = new PasswordService();
  const row = (id: string, workspaceId: string, token: string) => ({
    id,
    name: `Link ${workspaceId}`,
    workspaceId,
    tokenHash: hashReportLinkToken(token),
    passwordHash: null as string | null,
    passwordVersion: 1,
    contactMode: "masked",
    maxLookbackDays: 90,
    expiresAt: null,
    revokedAt: null as Date | null,
    lastUsedAt: null,
    workspace: {
      name: `Loja ${workspaceId}`,
      operationalStatus: "active",
      conversionCurrency: "BRL",
    },
  });
  const links = [row("lnk_a", "ws_a", TOKEN_A), row("lnk_b", "ws_b", TOKEN_B)];
  links[1]!.passwordHash = await passwords.hash(PASSWORD);
  const reporting = {
    getCampaignReportOverview: vi.fn(async (input: { workspaceId: string }) => ({
      owner: input.workspaceId,
    })),
    getCampaignOptions: vi.fn(async () => ({ campaigns: [] })),
    getAdSetReportOverview: vi.fn(async (input: { workspaceId: string }) => ({
      owner: input.workspaceId,
    })),
    getAdReportOverview: vi.fn(async (input: { workspaceId: string }) => ({
      owner: input.workspaceId,
    })),
  };
  const leads = {
    listLeadsPage: vi.fn(async () => ({
      items: [],
      pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
    })),
  };
  const thumbnails = { findStoredThumbnailForAd: vi.fn(async () => null) };
  const module = await Test.createTestingModule({
    controllers: [PublicReportLinksController],
    providers: [
      ReportLinkGuard,
      { provide: ReportLinkRateLimitService, useValue: new ReportLinkRateLimitService() },
      { provide: PasswordService, useValue: passwords },
      {
        provide: PrismaService,
        useValue: {
          workspaceReportLink: {
            findUnique: vi.fn(
              async ({ where }: { where: { tokenHash: string } }) =>
                links.find((link) => link.tokenHash === where.tokenHash) ?? null,
            ),
            updateMany: vi.fn(async () => ({ count: 1 })),
          },
          metaReportingAccount: { findMany: vi.fn(async () => []) },
          auditLog: { create: vi.fn(async () => ({})) },
        },
      },
      { provide: MetaReportingService, useValue: reporting },
      { provide: LeadsService, useValue: leads },
      { provide: MetaCreativeThumbnailService, useValue: thumbnails },
      {
        provide: LicenseClientService,
        useValue: {
          getLockState: async () => ({
            inert: false,
            locked: options.locked ?? false,
            reason: options.locked ? "expired" : null,
            state: { status: options.locked ? "blocked" : "active" },
          }),
        },
      },
      { provide: APP_GUARD, useClass: LicenseSoftlockGuard },
    ],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  apps.push(app);
  await app.init();

  const get = (path: string, token: string, ticket?: string) => {
    const call = request(app.getHttpServer())
      .get(`/public/report-links${path}`)
      .set("authorization", `Bearer ${token}`);

    return ticket ? call.set("x-report-ticket", ticket) : call;
  };
  const unlock = (token: string, password: string) =>
    request(app.getHttpServer())
      .post("/public/report-links/unlock")
      .set("authorization", `Bearer ${token}`)
      .send({ password });

  return { app, get, unlock, links, reporting, leads, thumbnails };
}

describe("/public/report-links over HTTP", () => {
  beforeEach(() => {
    process.env.JWT_REFRESH_SECRET = "test-secret";
  });

  afterEach(async () => {
    delete process.env.JWT_REFRESH_SECRET;
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it("reads only the workspace of the link, also with equal filters (cache)", async () => {
    const { get, unlock, reporting, leads, thumbnails } = await harness();
    const ticket = (await unlock(TOKEN_B, PASSWORD).expect(200)).body.ticket;

    for (const path of [
      "/reports/campaigns",
      "/reports/performance/campaigns",
      "/reports/performance/adsets",
      "/reports/performance/ads",
    ]) {
      expect((await get(path, TOKEN_A).expect(200)).body.owner).toBe("ws_a");
      expect((await get(path, TOKEN_B, ticket).expect(200)).body.owner).toBe(
        "ws_b",
      );
    }

    await get("/leads", TOKEN_A).expect(200);
    await get("/reports/campaign-options", TOKEN_A).expect(200);
    await get("/reports/creative-thumbnails/ads/1", TOKEN_A).expect(404);
    expect(leads.listLeadsPage).toHaveBeenCalledWith(
      "ws_a",
      expect.anything(),
      { searchScope: "name" },
    );
    expect(reporting.getCampaignOptions).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws_a" }),
    );
    expect(thumbnails.findStoredThumbnailForAd).toHaveBeenCalledWith("ws_a", "1");

    const context = (await get("/context", TOKEN_A).expect(200)).body;
    expect(context.workspaceName).toBe("Loja ws_a");
    expect(context).not.toHaveProperty("availableLeadOrigins");
  });

  it.each(["workspaceId=ws_b", "workspace=ws_b", "since[a]=1", "page=1&page=2"])(
    "refuses ?%s",
    async (query) => {
      const { get, reporting } = await harness();

      await get(`/reports/campaigns?${query}`, TOKEN_A).expect(400);
      expect(reporting.getCampaignReportOverview).not.toHaveBeenCalled();
    },
  );

  it("needs the ticket of that very link on every read, and stops on revoke", async () => {
    const { get, unlock, links } = await harness();
    const other = (await unlock(TOKEN_A, "x").expect(200)).body.ticket;

    for (const path of [
      "/context",
      "/leads",
      "/reports/campaigns",
      "/reports/campaign-options",
      "/reports/performance/campaigns",
      "/reports/performance/adsets",
      "/reports/performance/ads",
      "/reports/creative-thumbnails/ads/1",
    ]) {
      expect((await get(path, TOKEN_B).expect(401)).body.code).toBe(
        "report_link_password_required",
      );
      await get(path, TOKEN_B, other).expect(401);
    }

    await unlock(TOKEN_B, "errada").expect(401);
    const ticket = (await unlock(TOKEN_B, PASSWORD).expect(200)).body.ticket;
    await get("/context", TOKEN_B, ticket).expect(200);
    links[1]!.revokedAt = new Date();
    expect((await get("/context", TOKEN_B, ticket).expect(404)).body.code).toBe(
      "report_link_unavailable",
    );
  });

  it("locked license: reads and the password work like the logged screens", async () => {
    const { get, unlock } = await harness({ locked: true });

    await get("/context", TOKEN_A).expect(200);
    const ticket = (await unlock(TOKEN_B, PASSWORD).expect(200)).body.ticket;
    await get("/leads", TOKEN_B, ticket).expect(200);
  });
});

describe("workspace_report_link migration", () => {
  it("is idempotent, defaults to masked/90 and follows the workspace on delete", async () => {
    const sql = readFileSync(
      resolve(
        __dirname,
        "../prisma/migrations/20261217120000_workspace_report_link/migration.sql",
      ),
      "utf8",
    );
    const db = new PGlite();

    try {
      await db.exec('CREATE TABLE "Workspace" ("id" TEXT PRIMARY KEY);');
      await db.exec(sql);
      await db.exec(sql);
      await db.exec(`
        INSERT INTO "Workspace" VALUES ('ws_a'), ('ws_b');
        INSERT INTO "WorkspaceReportLink" ("id","workspaceId","name","tokenHash","tokenPrefix","updatedAt")
        VALUES ('a','ws_a','A','h1','p',now()), ('b','ws_b','B','h2','p',now());
      `);
      await expect(
        db.exec(
          `INSERT INTO "WorkspaceReportLink" ("id","workspaceId","name","tokenHash","tokenPrefix","updatedAt") VALUES ('c','ws_b','C','h1','p',now());`,
        ),
      ).rejects.toThrow();
      await db.exec(`DELETE FROM "Workspace" WHERE "id" = 'ws_a';`);
      const { rows } = await db.query(
        'SELECT "id","contactMode","maxLookbackDays","passwordVersion" FROM "WorkspaceReportLink"',
      );
      expect(rows).toEqual([
        { id: "b", contactMode: "masked", maxLookbackDays: 90, passwordVersion: 1 },
      ]);
    } finally {
      await db.close();
    }
  });
});
