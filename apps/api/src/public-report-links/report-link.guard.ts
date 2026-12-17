import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  REPORT_LINK_PASSWORD_REQUIRED_CODE,
  REPORT_LINK_UNAVAILABLE_CODE,
  type ReportLinkContactMode,
} from "@wpptrack/shared";
import { timingSafeEqual } from "node:crypto";
import { firstHeader, type AuthHeaderValue } from "../auth/auth-token";
import { PrismaService } from "../common/prisma/prisma.service";
import { hashReportLinkToken, isReportLinkTokenShape } from "./report-link.crypto";
import {
  REPORT_LINK_LINK_LIMIT,
  REPORT_LINK_THUMB_LINK_LIMIT,
  REPORT_LINK_THUMB_VISITOR_LIMIT,
  REPORT_LINK_VISITOR_LIMIT,
  ReportLinkRateLimitService,
} from "./report-link-rate-limit.service";
import { reportLinkTicketKey, verifyReportLinkTicket } from "./report-link-ticket";

/** The visitor IP the Next server forwards (with the shared secret). */
export const REPORT_VISITOR_IP_HEADER = "x-report-visitor-ip";
export const REPORT_PROXY_SECRET_HEADER = "x-report-proxy-secret";
export const REPORT_TICKET_HEADER = "x-report-ticket";

/** Routes that open without the password ticket (the unlock itself). */
export const REPORT_LINK_SKIP_TICKET = "reportLinkSkipTicket";
export const SkipReportLinkTicket = () =>
  SetMetadata(REPORT_LINK_SKIP_TICKET, true);

/** Marks the thumbnail route: it counts in its own rate limit buckets. */
export const REPORT_LINK_THUMBNAIL_BUCKET = "reportLinkThumbnailBucket";
export const ReportLinkThumbnailBucket = () =>
  SetMetadata(REPORT_LINK_THUMBNAIL_BUCKET, true);

const LAST_USED_EVERY_MS = 60_000;

export type ReportLinkPrincipal = {
  linkId: string;
  linkName: string;
  workspaceId: string;
  workspaceName: string;
  conversionCurrency: string;
  contactMode: ReportLinkContactMode;
  maxLookbackDays: number;
  passwordHash: string | null;
  passwordVersion: number;
  /** null without PUBLIC_REPORT_PROXY_SECRET (limits are per link only). */
  visitorIp: string | null;
};

export type ReportLinkRequest = {
  headers: Record<string, AuthHeaderValue>;
  reportLink?: ReportLinkPrincipal;
};

type LinkRow = {
  id: string;
  name: string;
  workspaceId: string;
  passwordHash: string | null;
  passwordVersion: number;
  contactMode: ReportLinkContactMode;
  maxLookbackDays: number;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  workspace: {
    name: string;
    operationalStatus: string;
    conversionCurrency: string;
  };
};

/** Same answer for unknown, revoked, expired and blocked links. */
export function reportLinkUnavailable(): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: REPORT_LINK_UNAVAILABLE_CODE,
    message: "Link indisponível.",
  });
}

/**
 * The visitor IP only counts when the request carries the proxy secret the
 * Next server shares with the API; otherwise anyone could rotate the header
 * to dodge the per-visitor limit.
 */
export function trustedVisitorIp(
  headers: Record<string, AuthHeaderValue>,
  secret = process.env.PUBLIC_REPORT_PROXY_SECRET,
): string | null {
  const expected = secret?.trim();
  const received = firstHeader(headers[REPORT_PROXY_SECRET_HEADER])?.trim();

  if (!expected || !received) {
    return null;
  }

  const left = Buffer.from(expected);
  const right = Buffer.from(received);

  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return null;
  }

  const ip = firstHeader(headers[REPORT_VISITOR_IP_HEADER])?.trim();

  return ip && ip.length <= 64 && /^[0-9a-fA-F:.]+$/.test(ip) ? ip : null;
}

/**
 * `Authorization: Bearer rpl_...` only. Hash -> link; revoked, expired or
 * operationally blocked links answer the same 404. With a password, every
 * route except the unlock needs a valid ticket. The license is not read here:
 * LicenseSoftlockGuard keeps reads open while locked, as in the logged app.
 */
@Injectable()
export class ReportLinkGuard implements CanActivate {
  private readonly logger = new Logger(ReportLinkGuard.name);
  private readonly lastTouched = new Map<string, number>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ReportLinkRateLimitService)
    private readonly rateLimit: ReportLinkRateLimitService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ReportLinkRequest>();
    const authorization = firstHeader(request.headers.authorization)?.trim();
    const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];

    if (!token || !isReportLinkTokenShape(token)) {
      throw reportLinkUnavailable();
    }

    const link = (await this.prisma.workspaceReportLink.findUnique({
      where: { tokenHash: hashReportLinkToken(token) },
      select: {
        id: true,
        name: true,
        workspaceId: true,
        passwordHash: true,
        passwordVersion: true,
        contactMode: true,
        maxLookbackDays: true,
        expiresAt: true,
        revokedAt: true,
        lastUsedAt: true,
        workspace: {
          select: {
            name: true,
            operationalStatus: true,
            conversionCurrency: true,
          },
        },
      },
    })) as LinkRow | null;
    const now = new Date();

    if (
      !link ||
      link.revokedAt ||
      (link.expiresAt && link.expiresAt.getTime() <= now.getTime()) ||
      link.workspace.operationalStatus === "blocked"
    ) {
      throw reportLinkUnavailable();
    }

    const visitorIp = trustedVisitorIp(request.headers);
    const thumbnail = Boolean(
      this.reflector.getAllAndOverride<boolean>(REPORT_LINK_THUMBNAIL_BUCKET, [
        context.getHandler(),
        context.getClass(),
      ]),
    );
    await this.enforceRateLimit(link.id, visitorIp, thumbnail);

    const skipTicket = this.reflector.getAllAndOverride<boolean>(
      REPORT_LINK_SKIP_TICKET,
      [context.getHandler(), context.getClass()],
    );

    if (link.passwordHash && !skipTicket) {
      const key = reportLinkTicketKey();
      const ticket = firstHeader(request.headers[REPORT_TICKET_HEADER])?.trim();

      if (!key || !verifyReportLinkTicket(key, ticket, link)) {
        throw new UnauthorizedException({
          statusCode: 401,
          code: REPORT_LINK_PASSWORD_REQUIRED_CODE,
          message: "Digite a senha do relatório.",
        });
      }
    }

    this.touch(link, now);
    request.reportLink = {
      linkId: link.id,
      linkName: link.name,
      workspaceId: link.workspaceId,
      workspaceName: link.workspace.name,
      conversionCurrency: link.workspace.conversionCurrency,
      contactMode: link.contactMode,
      maxLookbackDays: link.maxLookbackDays,
      passwordHash: link.passwordHash,
      passwordVersion: link.passwordVersion,
      visitorIp,
    };

    return true;
  }

  private async enforceRateLimit(
    linkId: string,
    visitorIp: string | null,
    thumbnail = false,
  ) {
    const prefix = thumbnail ? "thumb-" : "";
    const linkOk = await this.rateLimit.hit(
      `${prefix}link:${linkId}`,
      thumbnail ? REPORT_LINK_THUMB_LINK_LIMIT : REPORT_LINK_LINK_LIMIT,
    );
    const visitorOk = visitorIp
      ? await this.rateLimit.hit(
          `${prefix}visitor:${linkId}:${visitorIp}`,
          thumbnail
            ? REPORT_LINK_THUMB_VISITOR_LIMIT
            : REPORT_LINK_VISITOR_LIMIT,
        )
      : true;

    if (!linkOk || !visitorOk) {
      throw new HttpException(
        "Muitos acessos em pouco tempo. Tente de novo em 1 minuto.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** lastUsedAt at most once a minute per link (memory + DB condition). */
  private touch(link: LinkRow, now: Date): void {
    const previous = Math.max(
      this.lastTouched.get(link.id) ?? 0,
      link.lastUsedAt?.getTime() ?? 0,
    );

    if (now.getTime() - previous < LAST_USED_EVERY_MS) {
      return;
    }

    this.lastTouched.set(link.id, now.getTime());
    void this.prisma.workspaceReportLink
      .updateMany({
        where: {
          id: link.id,
          OR: [
            { lastUsedAt: null },
            { lastUsedAt: { lt: new Date(now.getTime() - LAST_USED_EVERY_MS) } },
          ],
        },
        data: { lastUsedAt: now },
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `report link lastUsedAt not saved: ${error instanceof Error ? error.message : "error"}`,
        );
      });
  }
}
