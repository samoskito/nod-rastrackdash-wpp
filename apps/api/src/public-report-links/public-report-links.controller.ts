import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import {
  leadStatuses,
  PUBLIC_REPORT_LEADS_MAX_PAGE_SIZE,
  reportLinkUnlockInputSchema,
  type LeadListQueryDto,
  type PublicReportLeadPageDto,
  type ReportLinkContextDto,
  type ReportLinkUnlockResultDto,
} from "@wpptrack/shared";
import { BCRYPT_MAX_PASSWORD_BYTES, PasswordService } from "../auth/password.service";
import { PrismaService } from "../common/prisma/prisma.service";
import { LeadsService } from "../leads/leads.service";
import { MetaCreativeThumbnailService } from "../integrations/meta/meta-creative-thumbnail.service";
import { MetaReportingService } from "../reporting/meta-reporting.service";
import {
  parseBooleanFlag,
  parseReportFilters,
  parseReportPagination,
  parseReportSort,
  trimOptional,
} from "../reporting/report-query-parsers";
import {
  ReportLinkGuard,
  ReportLinkThumbnailBucket,
  SkipReportLinkTicket,
  type ReportLinkPrincipal,
  type ReportLinkRequest,
} from "./report-link.guard";
import {
  ReportLinkResponseCache,
  reportLinkCacheKey,
} from "./report-link-cache";
import {
  clampReportLinkPeriod,
  defaultReportLinkPeriod,
  type AppliedReportPeriod,
} from "./report-link-period";
import {
  REPORT_LINK_UNLOCK_LIMIT,
  REPORT_LINK_UNLOCK_LINK_LIMIT,
  ReportLinkRateLimitService,
} from "./report-link-rate-limit.service";
import {
  maskedSearchAllowed,
  toPublicReportLead,
} from "./report-link-leads";
import {
  issueReportLinkTicket,
  reportLinkTicketKey,
} from "./report-link-ticket";

type Query = Record<string, unknown>;

/**
 * The only query keys each public route reads. Anything else (search,
 * label, eventName, channelId, number, account, BM, UTM...) is a 400, so a
 * visitor can never widen the cut the owner shared.
 */
export const PUBLIC_REPORT_QUERY_KEYS = {
  campaigns: [
    "since",
    "until",
    "campaignId",
    "campaignIds",
    "adSetId",
    "adId",
    "page",
    "pageSize",
    "sort",
    "dir",
    "includeSummary",
    "includeDaily",
  ],
  campaignOptions: ["since", "until"],
  /**
   * Relatórios (campanhas, conjuntos, anúncios): filtros de leitura que só
   * estreitam a tabela (busca por nome, status, veiculação, hierarquia).
   * Nada de conta, BM, número, seleção, comparação ou classificação.
   */
  performance: [
    "since",
    "until",
    "campaignId",
    "adSetId",
    "adId",
    "nameContains",
    "nameScope",
    "status",
    "delivery",
    "page",
    "pageSize",
    "sort",
    "dir",
    "includeDaily",
  ],
  /**
   * Leads (só leitura): período, busca (só nome no modo mascarado), etapa e
   * anúncio/orgânico. Nada de conexão, número, etiqueta, evento, campanha por
   * id nem UTM.
   */
  leads: [
    "since",
    "until",
    "search",
    "status",
    "attribution",
    "page",
    "pageSize",
  ],
} as const;

const PUBLIC_LEADS_DEFAULT_PAGE_SIZE = 25;
const PUBLIC_LEADS_MAX_PAGE = 200;

const AD_ID_PATTERN = /^[0-9A-Za-z_-]{1,64}$/u;

type HeaderResponse = { setHeader(name: string, value: string): void };

export function assertPublicReportQuery(
  query: Query,
  allowed: readonly string[],
): void {
  const rejected = Object.keys(query).filter((key) => !allowed.includes(key));

  if (rejected.length > 0) {
    throw new BadRequestException("Filtro não permitido neste link.");
  }
}

function single(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new BadRequestException("Filtro de relatório inválido");
  }

  return value;
}

/**
 * Public, read-only report link: `/public/report-links/*`, authenticated by
 * the link secret only (ReportLinkGuard). Calls the same services as the
 * logged Visão geral with the link's workspace. GET only, except the
 * password unlock: no sync, no Meta call, no mutation of report data.
 */
@Controller("public/report-links")
@UseGuards(ReportLinkGuard)
export class PublicReportLinksController {
  private readonly cache = new ReportLinkResponseCache();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(MetaReportingService)
    private readonly reporting: MetaReportingService,
    @Inject(ReportLinkRateLimitService)
    private readonly rateLimit: ReportLinkRateLimitService,
    @Inject(MetaCreativeThumbnailService)
    private readonly thumbnails: MetaCreativeThumbnailService,
    @Inject(LeadsService) private readonly leads: LeadsService,
  ) {}

  @Post("unlock")
  @HttpCode(200)
  @SkipReportLinkTicket()
  async unlock(
    @Req() request: ReportLinkRequest,
    @Body() body: unknown,
  ): Promise<ReportLinkUnlockResultDto> {
    const link = this.principal(request);
    const bucket = link.visitorIp
      ? `unlock:${link.linkId}:${link.visitorIp}`
      : `unlock:${link.linkId}`;

    const allowed =
      (await this.rateLimit.hit(bucket, REPORT_LINK_UNLOCK_LIMIT)) &&
      // Ceiling per link too: rotating IPs cannot brute-force one password.
      (await this.rateLimit.hit(
        `unlock-link:${link.linkId}`,
        REPORT_LINK_UNLOCK_LINK_LIMIT,
      ));

    if (!allowed) {
      throw new HttpException(
        "Muitas tentativas. Aguarde 1 minuto e tente de novo.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const key = reportLinkTicketKey();

    if (!key) {
      throw new ServiceUnavailableException("Relatório indisponível agora.");
    }

    if (!link.passwordHash) {
      // No password: a ticket is harmless and keeps the page flow uniform.
      return issueReportLinkTicket(key, link);
    }

    const parsed = reportLinkUnlockInputSchema.safeParse(body);
    const valid =
      parsed.success &&
      // PasswordService refuses (400) over 72 bytes: here it is just wrong.
      Buffer.byteLength(parsed.data.password, "utf8") <=
        BCRYPT_MAX_PASSWORD_BYTES &&
      (await this.passwords.verify(parsed.data.password, link.passwordHash));

    if (!valid) {
      await this.auditUnlockFailed(link);
      throw new UnauthorizedException("Senha incorreta.");
    }

    return issueReportLinkTicket(key, link);
  }

  @Get("context")
  async context(@Req() request: ReportLinkRequest): Promise<ReportLinkContextDto> {
    const link = this.principal(request);

    return this.cached(link, "context", {}, async () => {
      const accounts = (await this.prisma.metaReportingAccount.findMany({
        where: { workspaceId: link.workspaceId, active: true },
        select: { currency: true, currencyOverride: true },
      })) as Array<{ currency: string | null; currencyOverride: string | null }>;
      const period = clampReportLinkPeriod({}, link.maxLookbackDays);
      const currencies = [
        ...new Set([
          link.conversionCurrency,
          ...accounts.map(
            (account) => account.currencyOverride ?? account.currency ?? "BRL",
          ),
        ]),
      ];

      return {
        linkName: link.linkName,
        workspaceName: link.workspaceName,
        currencies,
        maxLookbackDays: link.maxLookbackDays,
        contactMode: link.contactMode,
        defaultPeriod: defaultReportLinkPeriod(link.maxLookbackDays, period.today),
        minSince: period.minSince,
        today: period.today,
      };
    });
  }

  /** Visão geral: summary + daily comparison, like `/reports/campaigns`. */
  @Get("reports/campaigns")
  async campaigns(@Req() request: ReportLinkRequest, @Query() query: Query) {
    const link = this.principal(request);
    assertPublicReportQuery(query, PUBLIC_REPORT_QUERY_KEYS.campaigns);
    const period = this.period(link, query);
    const filters = parseReportFilters({
      campaignId: single(query.campaignId),
      campaignIds: single(query.campaignIds),
      adSetId: single(query.adSetId),
      adId: single(query.adId),
    });
    const pagination = parseReportPagination(
      single(query.page),
      single(query.pageSize),
    );
    const sort = parseReportSort(query.sort, query.dir);
    const includeSummary = parseBooleanFlag(single(query.includeSummary));
    const includeDaily = parseBooleanFlag(single(query.includeDaily));

    return this.cached(link, "campaigns", { ...query, ...period }, async () => ({
      ...(await this.reporting.getCampaignReportOverview({
        workspaceId: link.workspaceId,
        since: period.since,
        until: period.until,
        rangeLabel: period.rangeLabel,
        ...filters,
        ...(includeSummary ? { includeSummary: true } : {}),
        ...(includeDaily ? { includeDaily: true } : {}),
        ...pagination,
        ...sort,
      })),
      appliedPeriod: this.appliedPeriod(period),
    }));
  }

  @Get("reports/campaign-options")
  async campaignOptions(
    @Req() request: ReportLinkRequest,
    @Query() query: Query,
  ) {
    const link = this.principal(request);
    assertPublicReportQuery(query, PUBLIC_REPORT_QUERY_KEYS.campaignOptions);
    const period = this.period(link, query);

    return this.cached(link, "campaign-options", period, async () => ({
      ...(await this.reporting.getCampaignOptions({
        workspaceId: link.workspaceId,
        since: period.since,
        until: period.until,
      })),
      appliedPeriod: this.appliedPeriod(period),
    }));
  }

  /** Relatórios, nível campanha: mesma leitura do app, sem sync nem Meta. */
  @Get("reports/performance/campaigns")
  async performanceCampaigns(
    @Req() request: ReportLinkRequest,
    @Query() query: Query,
  ) {
    const link = this.principal(request);
    const { period, input } = this.performanceInput(link, query);
    const includeDaily = parseBooleanFlag(single(query.includeDaily));

    return this.cached(link, "performance/campaigns", { ...query, ...period }, async () => ({
      ...(await this.reporting.getCampaignReportOverview({
        ...input,
        ...(includeDaily ? { includeDaily: true } : {}),
      })),
      appliedPeriod: this.appliedPeriod(period),
    }));
  }

  /** Relatórios, nível conjunto (público). */
  @Get("reports/performance/adsets")
  async performanceAdSets(
    @Req() request: ReportLinkRequest,
    @Query() query: Query,
  ) {
    const link = this.principal(request);
    const { period, input } = this.performanceInput(link, query);

    return this.cached(link, "performance/adsets", { ...query, ...period }, async () => ({
      ...(await this.reporting.getAdSetReportOverview(input)),
      appliedPeriod: this.appliedPeriod(period),
    }));
  }

  /** Relatórios, nível anúncio (criativo). */
  @Get("reports/performance/ads")
  async performanceAds(
    @Req() request: ReportLinkRequest,
    @Query() query: Query,
  ) {
    const link = this.principal(request);
    const { period, input } = this.performanceInput(link, query);

    return this.cached(link, "performance/ads", { ...query, ...period }, async () => ({
      ...(await this.reporting.getAdReportOverview(input)),
      appliedPeriod: this.appliedPeriod(period),
    }));
  }

  /**
   * Leads (só leitura): a mesma lista da aba Leads, com o workspace e o
   * período do link. No modo mascarado telefone e e-mail saem mascarados
   * daqui e a busca olha só o nome. Sem id, hash, nota ou payload.
   */
  @Get("leads")
  async leadsPage(
    @Req() request: ReportLinkRequest,
    @Query() query: Query,
  ): Promise<PublicReportLeadPageDto> {
    const link = this.principal(request);
    assertPublicReportQuery(query, PUBLIC_REPORT_QUERY_KEYS.leads);
    const period = this.period(link, query);
    const page = this.boundedInt(query.page, 1, PUBLIC_LEADS_MAX_PAGE, 1);
    const pageSize = this.boundedInt(
      query.pageSize,
      1,
      PUBLIC_REPORT_LEADS_MAX_PAGE_SIZE,
      PUBLIC_LEADS_DEFAULT_PAGE_SIZE,
    );
    const status = trimOptional(single(query.status));
    const attribution = trimOptional(single(query.attribution));
    const search = trimOptional(single(query.search));
    const masked = link.contactMode === "masked";

    if (
      (status && !(leadStatuses as readonly string[]).includes(status)) ||
      (attribution && attribution !== "paid" && attribution !== "organic") ||
      (search && search.length > 120)
    ) {
      throw new BadRequestException("Filtro não permitido neste link.");
    }

    const listQuery: LeadListQueryDto = {
      since: period.since,
      until: period.until,
      page,
      pageSize,
      ...(status ? { status: status as LeadListQueryDto["status"] } : {}),
      ...(attribution
        ? { attribution: attribution as "paid" | "organic" }
        : {}),
      ...(search ? { search } : {}),
    };
    const base = {
      contactMode: link.contactMode,
      searchScope: masked ? ("name" as const) : ("name_contact" as const),
      appliedPeriod: this.appliedPeriod(period),
    };

    return this.cached(link, "leads", { ...query, ...period }, async () => {
      if (masked && search && !maskedSearchAllowed(search)) {
        // Dígito ou "@" no modo mascarado: nada casa (sem oráculo).
        return {
          ...base,
          items: [],
          pagination: { page, pageSize, totalItems: 0, totalPages: 0 },
        };
      }

      const result = await this.leads.listLeadsPage(
        link.workspaceId,
        listQuery,
        { searchScope: masked ? "name" : "all" },
      );

      return {
        ...base,
        items: result.items.map((lead) =>
          toPublicReportLead(lead, link.contactMode),
        ),
        pagination: result.pagination,
        ...(result.attributionCounts
          ? { attributionCounts: result.attributionCounts }
          : {}),
      };
    });
  }

  /**
   * Miniatura persistida do criativo (Postgres, nunca Meta), do workspace do
   * link. Passa pelo mesmo guard; a URL leva a versão, então o navegador
   * guarda a imagem e não gasta o limite por minuto a cada visita.
   */
  @Get("reports/creative-thumbnails/ads/:adId")
  @ReportLinkThumbnailBucket()
  async creativeThumbnail(
    @Req() request: ReportLinkRequest,
    @Param("adId") adId: string,
    @Res({ passthrough: true }) response: HeaderResponse,
  ): Promise<StreamableFile> {
    const link = this.principal(request);

    if (!AD_ID_PATTERN.test(adId)) {
      throw new BadRequestException("Anúncio inválido");
    }

    const stored = await this.thumbnails.findStoredThumbnailForAd(
      link.workspaceId,
      adId,
    );

    if (!stored) {
      throw new NotFoundException("Miniatura indisponível");
    }

    response.setHeader("Content-Type", stored.contentType);
    response.setHeader("Content-Length", String(stored.bytes.length));
    response.setHeader("Cache-Control", "private, max-age=10800");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "default-src 'none'");

    if (stored.version) {
      response.setHeader("ETag", `"${stored.version}"`);
    }

    return new StreamableFile(stored.bytes);
  }

  /** Common parse of the three performance routes (whitelist, clamp, filters). */
  private performanceInput(link: ReportLinkPrincipal, query: Query) {
    assertPublicReportQuery(query, PUBLIC_REPORT_QUERY_KEYS.performance);
    const period = this.period(link, query);
    const filters = parseReportFilters({
      campaignId: single(query.campaignId),
      adSetId: single(query.adSetId),
      adId: single(query.adId),
      nameScope: single(query.nameScope),
      nameContains: single(query.nameContains),
      status: single(query.status),
      delivery: single(query.delivery),
    });
    const pagination = parseReportPagination(
      single(query.page),
      single(query.pageSize),
    );
    const sort = parseReportSort(query.sort, query.dir);

    return {
      period,
      input: {
        workspaceId: link.workspaceId,
        since: period.since,
        until: period.until,
        rangeLabel: period.rangeLabel,
        ...filters,
        ...pagination,
        ...sort,
      },
    };
  }

  private boundedInt(
    value: unknown,
    min: number,
    max: number,
    fallback: number,
  ): number {
    const raw = trimOptional(single(value));

    if (!raw) {
      return fallback;
    }

    if (!/^\d{1,6}$/u.test(raw)) {
      throw new BadRequestException("Filtro de relatório inválido");
    }

    return Math.min(Math.max(Number(raw), min), max);
  }

  private principal(request: ReportLinkRequest): ReportLinkPrincipal {
    if (!request.reportLink) {
      // The guard always sets it; this only protects a wiring mistake.
      throw new UnauthorizedException();
    }

    return request.reportLink;
  }

  private period(link: ReportLinkPrincipal, query: Query): AppliedReportPeriod {
    return clampReportLinkPeriod(
      { since: single(query.since), until: single(query.until) },
      link.maxLookbackDays,
    );
  }

  private appliedPeriod(period: AppliedReportPeriod) {
    return {
      since: period.since,
      until: period.until,
      minSince: period.minSince,
      today: period.today,
      clamped: period.clamped,
    };
  }

  private cached<T>(
    link: ReportLinkPrincipal,
    route: string,
    query: Query,
    load: () => Promise<T>,
  ): Promise<T> {
    // The contact mode is in the key: a masked answer never serves an
    // unmasked request (or the other way round) for the same link.
    return this.cache.getOrLoad(
      reportLinkCacheKey(link.linkId, `${route}|${link.contactMode}`, query),
      load,
    );
  }

  /** Never the token or the password: link id and visitor IP only. */
  private async auditUnlockFailed(link: ReportLinkPrincipal): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          workspaceId: link.workspaceId,
          actorUserId: null,
          actorType: "public_report_link",
          action: "report_link.unlock_failed",
          targetType: "WorkspaceReportLink",
          targetId: link.linkId,
          reason: null,
          sourceIp: link.visitorIp,
          resultStatus: "failure",
          afterSummary: { name: link.linkName },
        },
      });
    } catch {
      // Audit is best effort; the wrong password is still refused.
    }
  }
}
