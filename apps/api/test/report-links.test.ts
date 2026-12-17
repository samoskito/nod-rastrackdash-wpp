import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
  generateReportLinkToken,
  hashReportLinkToken,
  isReportLinkTokenShape,
} from "../src/public-report-links/report-link.crypto";
import { ReportLinksController } from "../src/public-report-links/report-links.controller";
import { ReportLinksService } from "../src/public-report-links/report-links.service";

function prismaMock(existing: Record<string, unknown> | null = null) {
  return {
    workspaceReportLink: {
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn(async ({ data }) => ({
        id: "lnk_1",
        createdAt: new Date("2026-11-26T12:00:00Z"),
        lastUsedAt: null,
        revokedAt: null,
        ...data,
      })),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(existing),
      update: vi.fn(async ({ data }) => ({ ...existing, ...data })),
    },
    user: { findMany: vi.fn().mockResolvedValue([]) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  };
}

const passwords = {
  hash: vi.fn(async (value: string) => `hashed:${value}`),
};

const ENV = { NODE_ENV: "production", WEB_ORIGIN: "https://app.example.test/" };

const BASE = {
  workspaceId: "ws_1",
  actorUserId: "user_1",
  contactMode: "masked" as const,
  maxLookbackDays: 90,
};

describe("report link token", () => {
  it("has the rpl_ shape and a hash that is not the token", () => {
    const token = generateReportLinkToken();

    expect(isReportLinkTokenShape(token)).toBe(true);
    expect(isReportLinkTokenShape("rtd_" + token.slice(4))).toBe(false);
    expect(hashReportLinkToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashReportLinkToken(token)).not.toContain(token.slice(4));
  });
});

describe("ReportLinksService", () => {
  it("creates storing only the hash and prefix, returning the URL once", async () => {
    const prisma = prismaMock();
    const service = new ReportLinksService(prisma as never, passwords as never, ENV);
    const result = await service.create({
      ...BASE,
      name: "Cliente X",
      password: "segredo1",
    });
    const stored = prisma.workspaceReportLink.create.mock.calls[0][0].data;
    const token = result.url.split("/r/")[1] ?? "";

    expect(result.url).toMatch(
      /^https:\/\/app\.example\.test\/r\/rpl_[A-Za-z0-9_-]{43}$/,
    );
    expect(isReportLinkTokenShape(token)).toBe(true);
    expect(stored.tokenHash).toBe(hashReportLinkToken(token));
    expect(stored.tokenHash).not.toBe(token);
    expect(stored.tokenPrefix).toBe(token.slice(0, 12));
    expect(stored.passwordHash).toBe("hashed:segredo1");
    expect(JSON.stringify(result.link)).not.toContain(token);
    expect(result.link).toMatchObject({ hasPassword: true, status: "active" });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "report_link.created",
        targetType: "WorkspaceReportLink",
      }),
    });
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain(
      token,
    );
  });

  it("rejects an expiry in the past", async () => {
    const service = new ReportLinksService(
      prismaMock() as never,
      passwords as never,
      ENV,
    );

    await expect(
      service.create({
        ...BASE,
        name: "x",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("refuses a password over the bcrypt limit and an invalid WEB_ORIGIN before saving", async () => {
    const prisma = prismaMock();

    await expect(
      new ReportLinksService(prisma as never, passwords as never, ENV).create({
        ...BASE,
        name: "x",
        password: "á".repeat(60),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      new ReportLinksService(prisma as never, passwords as never, {}).create({
        ...BASE,
        name: "x",
      }),
    ).rejects.toThrow("WEB_ORIGIN");
    expect(prisma.workspaceReportLink.create).not.toHaveBeenCalled();
  });

  it("never revokes a link of another workspace", async () => {
    const prisma = prismaMock(null);
    const service = new ReportLinksService(prisma as never, passwords as never, ENV);

    await expect(
      service.revoke({
        workspaceId: "ws_1",
        actorUserId: "user_1",
        linkId: "lnk_other",
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.workspaceReportLink.findFirst).toHaveBeenCalledWith({
      where: { id: "lnk_other", workspaceId: "ws_1" },
    });
    expect(prisma.workspaceReportLink.update).not.toHaveBeenCalled();
  });

  it("lists without token or hash and computes the status", async () => {
    const prisma = prismaMock();
    prisma.workspaceReportLink.findMany.mockResolvedValue(
      [
        { id: "a", expiresAt: null, revokedAt: null },
        { id: "b", expiresAt: new Date("2020-01-01"), revokedAt: null },
        { id: "c", expiresAt: null, revokedAt: new Date() },
      ].map((row) => ({
        ...row,
        workspaceId: "ws_1",
        name: row.id,
        tokenPrefix: "rpl_AbCd1234",
        tokenHash: "secret-hash",
        passwordHash: null,
        contactMode: "masked",
        maxLookbackDays: 90,
        createdByUserId: null,
        lastUsedAt: null,
        createdAt: new Date("2026-11-26T12:00:00Z"),
      })),
    );
    const service = new ReportLinksService(prisma as never, passwords as never, ENV);
    const links = await service.list("ws_1");

    expect(links.map((link) => link.status)).toEqual([
      "active",
      "expired",
      "revoked",
    ]);
    expect(JSON.stringify(links)).not.toContain("secret-hash");
    expect(JSON.stringify(links)).not.toContain("tokenHash");
  });

  it("revokes by setting revokedAt (no delete) and audits", async () => {
    const prisma = prismaMock({
      id: "lnk_1",
      workspaceId: "ws_1",
      name: "Cliente X",
      tokenPrefix: "rpl_AbCd1234",
      passwordHash: null,
      contactMode: "masked",
      maxLookbackDays: 90,
      expiresAt: null,
      revokedAt: null,
      createdByUserId: null,
      lastUsedAt: null,
      createdAt: new Date("2026-11-26T12:00:00Z"),
    });
    const service = new ReportLinksService(prisma as never, passwords as never, ENV);
    const revoked = await service.revoke({
      workspaceId: "ws_1",
      actorUserId: "user_1",
      linkId: "lnk_1",
    });

    expect(revoked.status).toBe("revoked");
    expect(prisma.workspaceReportLink.update).toHaveBeenCalledWith({
      where: { id: "lnk_1" },
      data: { revokedAt: expect.any(Date), revokedByUserId: "user_1" },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "report_link.revoked",
        actorType: "user",
      }),
    });
  });

  it("audits create and revoke by the platform_owner in support", async () => {
    const prisma = prismaMock({
      id: "lnk_1",
      workspaceId: "ws_1",
      name: "Cliente X",
      tokenPrefix: "rpl_AbCd1234",
      passwordHash: null,
      contactMode: "masked",
      maxLookbackDays: 90,
      expiresAt: null,
      revokedAt: null,
      createdByUserId: null,
      lastUsedAt: null,
      createdAt: new Date("2026-11-26T12:00:00Z"),
    });
    const service = new ReportLinksService(prisma as never, passwords as never, ENV);

    await service.create({ ...BASE, via: "platform_support", name: "Cliente X" });
    await service.revoke({
      workspaceId: "ws_1",
      actorUserId: "user_1",
      via: "platform_support",
      linkId: "lnk_1",
    });

    expect(prisma.workspaceReportLink.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ createdByUserId: "user_1" }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "platform_support.report_link_created",
        actorType: "platform_owner",
        afterSummary: expect.objectContaining({ via: "platform_support" }),
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "platform_support.report_link_revoked",
        actorType: "platform_owner",
      }),
    });
  });
});

describe("ReportLinksController permissions", () => {
  function controller(
    workspace: Record<string, unknown>,
    options: {
      support?: boolean;
      platformRole?: "platform_owner" | "platform_operator";
      supportWorkspaceId?: string;
    } = {},
  ) {
    const links = {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ url: "x" }),
      revoke: vi.fn().mockResolvedValue({ id: "lnk_1" }),
    };

    return {
      links,
      api: new ReportLinksController(
        {
          getSession: vi.fn().mockResolvedValue({
            user: { id: "user_1", platformRole: options.platformRole ?? null },
            supportContext: options.support
              ? { workspaceId: options.supportWorkspaceId ?? "ws_1" }
              : null,
          }),
        } as never,
        {
          getCurrentWorkspace: vi
            .fn()
            .mockReturnValue({ id: "ws_1", ...workspace }),
        } as never,
        links as never,
      ),
    };
  }

  it.each(["owner", "admin"])("lets the %s create, list and revoke", async (role) => {
    const { api, links } = controller({ role });

    await api.create("session", { name: "Cliente X" });
    await api.revoke("session", "lnk_1");

    expect(links.create).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws_1",
        actorUserId: "user_1",
        name: "Cliente X",
        contactMode: "masked",
        maxLookbackDays: 90,
      }),
    );
    expect(links.revoke).toHaveBeenCalled();
    await expect(api.list("session")).resolves.toMatchObject({
      canManage: true,
    });
  });

  it("refuses a plain member", async () => {
    const { api, links } = controller({ role: "member" });

    await expect(api.create("session", { name: "x" })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(api.revoke("session", "lnk_1")).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(api.list("session")).resolves.toEqual({
      canManage: false,
      links: [],
    });
    expect(links.create).not.toHaveBeenCalled();
    expect(links.revoke).not.toHaveBeenCalled();
  });

  it("lets the platform_owner in support list, create and revoke (via platform_support)", async () => {
    const { api, links } = controller(
      { role: "owner", accessMode: "platform_support" },
      { support: true, platformRole: "platform_owner" },
    );

    await expect(api.list("session")).resolves.toMatchObject({
      canManage: true,
    });
    await api.create("session", { name: "Cliente X" });
    await api.revoke("session", "lnk_1");

    expect(links.list).toHaveBeenCalledWith("ws_1");
    expect(links.create).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws_1",
        actorUserId: "user_1",
        via: "platform_support",
      }),
    );
    expect(links.revoke).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      actorUserId: "user_1",
      via: "platform_support",
      linkId: "lnk_1",
    });
  });

  it("keeps other platform roles in support without access", async () => {
    const { api, links } = controller(
      { role: "owner", accessMode: "platform_support" },
      { support: true, platformRole: "platform_operator" },
    );

    await expect(api.list("session")).resolves.toEqual({
      canManage: false,
      links: [],
    });
    await expect(api.create("session", { name: "x" })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(api.revoke("session", "lnk_1")).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(links.create).not.toHaveBeenCalled();
    expect(links.revoke).not.toHaveBeenCalled();
  });

  it("refuses the platform_owner when the support session points to another workspace", async () => {
    const { api } = controller(
      { role: "owner", accessMode: "platform_support" },
      { support: true, platformRole: "platform_owner", supportWorkspaceId: "ws_2" },
    );

    await expect(api.create("session", { name: "x" })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("validates the body (lookback range, name)", async () => {
    const { api } = controller({ role: "owner" });

    await expect(
      api.create("session", { name: "x", maxLookbackDays: 400 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(api.create("session", { name: " " })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
