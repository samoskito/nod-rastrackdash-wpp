import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type {
  ReportLinkContactMode,
  ReportLinkCreateResultDto,
  ReportLinkDto,
  ReportLinkStatus,
} from "@wpptrack/shared";
import { BCRYPT_MAX_PASSWORD_BYTES, PasswordService } from "../auth/password.service";
import { PrismaService } from "../common/prisma/prisma.service";
import { RUNTIME_ENV, type RuntimeEnv } from "../common/runtime/runtime.module";
import { parseWebOrigin } from "../config/deployment-config";
import type { WorkspaceManagerVia } from "../workspaces/workspace-manager-access";
import {
  generateReportLinkToken,
  hashReportLinkToken,
  reportLinkDisplayPrefix,
} from "./report-link.crypto";

export const MAX_ACTIVE_REPORT_LINKS = 20;

const AUDIT_ACTIONS = {
  owner: { created: "report_link.created", revoked: "report_link.revoked" },
  // Same workspace actions; the summary keeps via: "admin".
  admin: { created: "report_link.created", revoked: "report_link.revoked" },
  // Support audit trail (same prefix as platform_support.started/ended).
  platform_support: {
    created: "platform_support.report_link_created",
    revoked: "platform_support.report_link_revoked",
  },
} as const;

type LinkRecord = {
  id: string;
  workspaceId: string;
  name: string;
  tokenPrefix: string;
  passwordHash: string | null;
  contactMode: ReportLinkContactMode;
  maxLookbackDays: number;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdByUserId: string | null;
  lastUsedAt: Date | null;
  createdAt: Date;
};

@Injectable()
export class ReportLinksService {
  private readonly logger = new Logger(ReportLinksService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Optional()
    @Inject(RUNTIME_ENV)
    private readonly env: RuntimeEnv = process.env,
  ) {}

  async list(workspaceId: string): Promise<ReportLinkDto[]> {
    const links = (await this.prisma.workspaceReportLink.findMany({
      where: { workspaceId },
      // Active links first so an old active link never falls off the list.
      orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
      take: 50,
    })) as LinkRecord[];
    const creatorIds = [
      ...new Set(
        links
          .map((link) => link.createdByUserId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const creators = creatorIds.length
      ? ((await this.prisma.user.findMany({
          where: { id: { in: creatorIds } },
          select: { id: true, name: true, email: true },
        })) as Array<{ id: string; name: string | null; email: string }>)
      : [];
    const names = new Map(
      creators.map((user) => [user.id, user.name?.trim() || user.email]),
    );

    return links.map((link) => ({
      ...this.toDto(link),
      createdByName: link.createdByUserId
        ? (names.get(link.createdByUserId) ?? null)
        : null,
    }));
  }

  async create(input: {
    workspaceId: string;
    actorUserId: string;
    /** owner/admin (default) or platform_owner in support access. */
    via?: WorkspaceManagerVia;
    name: string;
    expiresAt?: string | undefined;
    password?: string | undefined;
    contactMode: ReportLinkContactMode;
    maxLookbackDays: number;
  }): Promise<ReportLinkCreateResultDto> {
    const via = input.via ?? "owner";
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;

    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException("A validade precisa ser uma data futura.");
    }

    if (
      input.password &&
      Buffer.byteLength(input.password, "utf8") > BCRYPT_MAX_PASSWORD_BYTES
    ) {
      throw new BadRequestException(
        "A senha é longa demais. Use até 72 caracteres (letras com acento contam em dobro).",
      );
    }

    // Same public web URL as the invites; invalid config fails before saving.
    const webOrigin = parseWebOrigin(this.env);
    const active = await this.prisma.workspaceReportLink.count({
      where: {
        workspaceId: input.workspaceId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });

    if (active >= MAX_ACTIVE_REPORT_LINKS) {
      throw new BadRequestException(
        `Limite de ${MAX_ACTIVE_REPORT_LINKS} links ativos. Revogue um antes de criar outro.`,
      );
    }

    const token = generateReportLinkToken();
    const record = (await this.prisma.workspaceReportLink.create({
      data: {
        workspaceId: input.workspaceId,
        name: input.name,
        tokenHash: hashReportLinkToken(token),
        tokenPrefix: reportLinkDisplayPrefix(token),
        passwordHash: input.password
          ? await this.passwords.hash(input.password)
          : null,
        contactMode: input.contactMode,
        maxLookbackDays: input.maxLookbackDays,
        expiresAt,
        createdByUserId: input.actorUserId,
      },
    })) as LinkRecord;
    await this.audit({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      via,
      action: AUDIT_ACTIONS[via].created,
      linkId: record.id,
      summary: {
        via,
        name: record.name,
        contactMode: record.contactMode,
        maxLookbackDays: record.maxLookbackDays,
        hasPassword: Boolean(record.passwordHash),
        expiresAt: record.expiresAt?.toISOString() ?? null,
      },
    });

    return { url: `${webOrigin}/r/${token}`, link: this.toDto(record) };
  }

  async revoke(input: {
    workspaceId: string;
    actorUserId: string;
    via?: WorkspaceManagerVia;
    linkId: string;
  }): Promise<ReportLinkDto> {
    const via = input.via ?? "owner";
    const existing = (await this.prisma.workspaceReportLink.findFirst({
      where: { id: input.linkId, workspaceId: input.workspaceId },
    })) as LinkRecord | null;

    if (!existing) {
      throw new NotFoundException("Link não encontrado");
    }

    if (existing.revokedAt) {
      return this.toDto(existing);
    }

    const revoked = (await this.prisma.workspaceReportLink.update({
      where: { id: existing.id },
      data: { revokedAt: new Date(), revokedByUserId: input.actorUserId },
    })) as LinkRecord;
    await this.audit({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      via,
      action: AUDIT_ACTIONS[via].revoked,
      linkId: existing.id,
      summary: { name: existing.name, via },
    });

    return this.toDto(revoked);
  }

  private toDto(link: LinkRecord): ReportLinkDto {
    return {
      id: link.id,
      name: link.name,
      tokenPrefix: link.tokenPrefix,
      status: this.statusOf(link),
      contactMode: link.contactMode,
      maxLookbackDays: link.maxLookbackDays,
      hasPassword: Boolean(link.passwordHash),
      expiresAt: link.expiresAt?.toISOString() ?? null,
      revokedAt: link.revokedAt?.toISOString() ?? null,
      lastUsedAt: link.lastUsedAt?.toISOString() ?? null,
      createdAt: link.createdAt.toISOString(),
    };
  }

  private statusOf(link: LinkRecord): ReportLinkStatus {
    if (link.revokedAt) {
      return "revoked";
    }

    return link.expiresAt && link.expiresAt.getTime() <= Date.now()
      ? "expired"
      : "active";
  }

  private async audit(input: {
    workspaceId: string;
    actorUserId: string;
    via: WorkspaceManagerVia;
    action: string;
    linkId: string;
    summary: Record<string, string | number | boolean | null>;
  }): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          workspaceId: input.workspaceId,
          actorUserId: input.actorUserId,
          actorType: input.via === "platform_support" ? "platform_owner" : "user",
          action: input.action,
          targetType: "WorkspaceReportLink",
          targetId: input.linkId,
          reason: null,
          sourceIp: null,
          resultStatus: "success",
          afterSummary: input.summary,
        },
      });
    } catch (error) {
      this.logger.warn(
        `report link audit not saved: ${error instanceof Error ? error.message : "error"}`,
      );
    }
  }
}
