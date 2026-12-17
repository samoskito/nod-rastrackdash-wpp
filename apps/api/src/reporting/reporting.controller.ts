import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
} from "@nestjs/common";
import {
  conversionAuditDeliveryStateSchema,
  conversionAuditSourceSchema,
  metaBudgetUpdateInputSchema,
  metaEntityStatusUpdateInputSchema,
  metaWhatsappOverrideInputSchema,
  type ConversionAuditDeliveryStateDto,
  type ConversionAuditSourceDto,
} from "@wpptrack/shared";
import { AuthToken } from "../auth/auth-user.decorator";
import { AuthService } from "../auth/auth.service";
import { DiagnosticsService } from "../diagnostics/diagnostics.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { MetaReportSyncQueueService } from "./meta-report-sync-queue.service";
import { MetaInitialSyncPeriodService } from "./meta-initial-sync-period";
import { MetaReportingService } from "./meta-reporting.service";
import {
  defaultSince,
  defaultUntil,
  parseBooleanFlag,
  parsePositiveInteger,
  parseReportFilters,
  parseReportPagination,
  parseReportPeriod,
  parseReportSort,
  trimOptional,
} from "./report-query-parsers";

type HeaderResponse = {
  setHeader(name: string, value: string): void;
};

@Controller("reports")
export class ReportingController {
  constructor(
    @Inject(MetaReportingService)
    private readonly metaReportingService: MetaReportingService,
    @Inject(MetaReportSyncQueueService)
    private readonly metaReportSyncQueueService: MetaReportSyncQueueService,
    @Inject(MetaInitialSyncPeriodService)
    private readonly metaInitialSyncPeriodService: MetaInitialSyncPeriodService,
    @Inject(AuthService)
    private readonly authService: AuthService,
    @Inject(WorkspacesService)
    private readonly workspacesService: WorkspacesService,
    @Inject(DiagnosticsService)
    private readonly diagnosticsService: DiagnosticsService,
  ) {}

  @Get("campaigns")
  async getCampaignReports(
    @AuthToken() refreshToken: string,
    @Query("since") since?: string,
    @Query("until") until?: string,
    @Query("businessId") businessId?: string | string[],
    @Query("adAccountId") adAccountId?: string | string[],
    @Query("campaignId") campaignId?: string | string[],
    @Query("campaignIds") campaignIds?: string | string[],
    @Query("adSetId") adSetId?: string | string[],
    @Query("adId") adId?: string | string[],
    @Query("nameScope") nameScope?: string | string[],
    @Query("nameContains") nameContains?: string | string[],
    @Query("status") status?: string | string[],
    @Query("delivery") delivery?: string | string[],
    @Query("selectedIds") selectedIds?: string | string[],
    @Query("whatsappClassification") whatsappClassification?: string | string[],
    @Query("whatsappInstanceId") whatsappInstanceId?: string | string[],
    @Query("includeSummary") includeSummary?: string | string[],
    @Query("includeDaily") includeDaily?: string | string[],
    @Query("page") page?: string | string[],
    @Query("pageSize") pageSize?: string | string[],
    @Query("sort") sort?: unknown,
    @Query("dir") dir?: unknown,
    @Query("adAccountIds") adAccountIds?: string | string[],
  ) {
    const workspace = await this.getCurrentWorkspace(refreshToken);

    if (!workspace.permissions.canExportReports) {
      throw new ForbiddenException("Sem permissão para exportar relatórios");
    }

    const workspaceId = workspace.id;
    const period = parseReportPeriod(since, until);
    const filters = parseReportFilters({
      businessId,
      adAccountId,
      adAccountIds,
      campaignId,
      campaignIds,
      adSetId,
      adId,
      nameScope,
      nameContains,
      status,
      delivery,
      selectedIds,
      whatsappClassification,
      whatsappInstanceId,
    });
    const pagination = parseReportPagination(page, pageSize);
    const reportSort = parseReportSort(sort, dir);
    const includeWorkspaceSummary = parseBooleanFlag(includeSummary);
    const includeDailyComparison = parseBooleanFlag(includeDaily);

    return this.metaReportingService.getCampaignReportOverview({
      workspaceId,
      ...period,
      ...filters,
      ...(includeWorkspaceSummary ? { includeSummary: true } : {}),
      ...(includeDailyComparison ? { includeDaily: true } : {}),
      ...pagination,
      ...reportSort,
    });
  }

  @Get("campaign-options")
  async getCampaignOptions(
    @AuthToken() refreshToken: string,
    @Query("since") since?: string,
    @Query("until") until?: string,
    @Query("businessId") businessId?: string | string[],
    @Query("adAccountId") adAccountId?: string | string[],
    @Query("adAccountIds") adAccountIds?: string | string[],
  ) {
    const workspace = await this.getCurrentWorkspace(refreshToken);

    if (!workspace.permissions.canExportReports) {
      throw new ForbiddenException("Sem permissão para exportar relatórios");
    }

    const period = parseReportPeriod(since, until);
    const filters = parseReportFilters({
      businessId,
      adAccountId,
      adAccountIds,
    });

    return this.metaReportingService.getCampaignOptions({
      workspaceId: workspace.id,
      since: period.since,
      until: period.until,
      ...(filters.businessId ? { businessId: filters.businessId } : {}),
      ...(filters.adAccountId ? { adAccountId: filters.adAccountId } : {}),
      ...(filters.adAccountIds ? { adAccountIds: filters.adAccountIds } : {}),
    });
  }

  @Get("campaigns/export.csv")
  async exportCampaignReports(
    @AuthToken() refreshToken: string,
    @Res({ passthrough: true }) response: HeaderResponse,
    @Query("since") since?: string,
    @Query("until") until?: string,
    @Query("businessId") businessId?: string | string[],
    @Query("adAccountId") adAccountId?: string | string[],
    @Query("campaignId") campaignId?: string | string[],
    @Query("adSetId") adSetId?: string | string[],
    @Query("adId") adId?: string | string[],
    @Query("nameScope") nameScope?: string | string[],
    @Query("nameContains") nameContains?: string | string[],
    @Query("status") status?: string | string[],
    @Query("delivery") delivery?: string | string[],
    @Query("selectedIds") selectedIds?: string | string[],
    @Query("whatsappClassification") whatsappClassification?: string | string[],
    @Query("adAccountIds") adAccountIds?: string | string[],
    // Fase 6.3b (nod): the CSV follows the WhatsApp number of the screen.
    @Query("whatsappInstanceId") whatsappInstanceId?: string | string[],
  ) {
    const workspaceId = await this.getCurrentWorkspaceId(refreshToken);
    const period = parseReportPeriod(since, until);
    const filters = parseReportFilters({
      businessId,
      adAccountId,
      adAccountIds,
      campaignId,
      adSetId,
      adId,
      nameScope,
      nameContains,
      status,
      delivery,
      selectedIds,
      whatsappClassification,
      whatsappInstanceId,
    });
    const csv = await this.metaReportingService.getCampaignReportCsv({
      workspaceId,
      ...period,
      ...filters,
    });

    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="${csv.filename}"`,
    );

    return csv.content;
  }

  @Get("adsets")
  async getAdSetReports(
    @AuthToken() refreshToken: string,
    @Query("since") since?: string,
    @Query("until") until?: string,
    @Query("businessId") businessId?: string | string[],
    @Query("adAccountId") adAccountId?: string | string[],
    @Query("campaignId") campaignId?: string | string[],
    @Query("adSetId") adSetId?: string | string[],
    @Query("adId") adId?: string | string[],
    @Query("nameScope") nameScope?: string | string[],
    @Query("nameContains") nameContains?: string | string[],
    @Query("status") status?: string | string[],
    @Query("delivery") delivery?: string | string[],
    @Query("selectedIds") selectedIds?: string | string[],
    @Query("whatsappClassification") whatsappClassification?: string | string[],
    @Query("whatsappInstanceId") whatsappInstanceId?: string | string[],
    @Query("page") page?: string | string[],
    @Query("pageSize") pageSize?: string | string[],
    @Query("sort") sort?: unknown,
    @Query("dir") dir?: unknown,
    @Query("adAccountIds") adAccountIds?: string | string[],
  ) {
    const workspaceId = await this.getCurrentWorkspaceId(refreshToken);
    const period = parseReportPeriod(since, until);
    const filters = parseReportFilters({
      businessId,
      adAccountId,
      adAccountIds,
      campaignId,
      adSetId,
      adId,
      nameScope,
      nameContains,
      status,
      delivery,
      selectedIds,
      whatsappClassification,
      whatsappInstanceId,
    });
    const pagination = parseReportPagination(page, pageSize);
    const reportSort = parseReportSort(sort, dir);

    return this.metaReportingService.getAdSetReportOverview({
      workspaceId,
      ...period,
      ...filters,
      ...pagination,
      ...reportSort,
    });
  }

  @Get("ads")
  async getAdReports(
    @AuthToken() refreshToken: string,
    @Query("since") since?: string,
    @Query("until") until?: string,
    @Query("businessId") businessId?: string | string[],
    @Query("adAccountId") adAccountId?: string | string[],
    @Query("campaignId") campaignId?: string | string[],
    @Query("adSetId") adSetId?: string | string[],
    @Query("adId") adId?: string | string[],
    @Query("nameScope") nameScope?: string | string[],
    @Query("nameContains") nameContains?: string | string[],
    @Query("status") status?: string | string[],
    @Query("delivery") delivery?: string | string[],
    @Query("selectedIds") selectedIds?: string | string[],
    @Query("whatsappClassification") whatsappClassification?: string | string[],
    @Query("whatsappInstanceId") whatsappInstanceId?: string | string[],
    @Query("page") page?: string | string[],
    @Query("pageSize") pageSize?: string | string[],
    @Query("sort") sort?: unknown,
    @Query("dir") dir?: unknown,
    @Query("adAccountIds") adAccountIds?: string | string[],
  ) {
    const workspaceId = await this.getCurrentWorkspaceId(refreshToken);
    const period = parseReportPeriod(since, until);
    const filters = parseReportFilters({
      businessId,
      adAccountId,
      adAccountIds,
      campaignId,
      adSetId,
      adId,
      nameScope,
      nameContains,
      status,
      delivery,
      selectedIds,
      whatsappClassification,
      whatsappInstanceId,
    });
    const pagination = parseReportPagination(page, pageSize);
    const reportSort = parseReportSort(sort, dir);

    return this.metaReportingService.getAdReportOverview({
      workspaceId,
      ...period,
      ...filters,
      ...pagination,
      ...reportSort,
    });
  }

  @Get("conversions/audit")
  async getConversionEventAudit(
    @AuthToken() refreshToken: string,
    @Query("since") since?: string,
    @Query("until") until?: string,
    @Query("eventName") eventName?: string | string[],
    @Query("status") status?: string | string[],
    @Query("source") source?: string | string[],
    @Query("page") page?: string | string[],
    @Query("pageSize") pageSize?: string | string[],
  ) {
    const workspace = await this.getCurrentWorkspace(refreshToken);

    if (!workspace.permissions.canViewReports) {
      throw new ForbiddenException("Sem permissão para visualizar relatórios");
    }

    const workspaceId = workspace.id;
    const period = parseReportPeriod(since, until);
    const eventNameFilter = trimOptional(eventName);
    const deliveryState = this.parseConversionAuditStatus(status);
    const sourceFilter = this.parseConversionAuditSource(source);

    const report = await this.metaReportingService.getConversionEventAudit({
      workspaceId,
      ...period,
      ...(eventNameFilter ? { eventName: eventNameFilter } : {}),
      ...(deliveryState ? { deliveryState } : {}),
      ...(sourceFilter ? { source: sourceFilter } : {}),
      page: parsePositiveInteger(page, 1, "Página inválida"),
      pageSize: parsePositiveInteger(
        pageSize,
        25,
        "Tamanho de página inválido",
        100,
      ),
    });

    return {
      ...report,
      events: report.events.map((event) => ({
        ...event,
        canRetry: event.canRetry && this.canRetryMetaEvent(workspace),
        canRetryRejected:
          event.canRetryRejected &&
          this.canRetryRejectedMetaEvent(workspace),
      })),
    };
  }

  @Get("conversions/audit/:eventId")
  async getConversionEventAuditDetail(
    @AuthToken() refreshToken: string,
    @Param("eventId") eventId: string,
  ) {
    const workspace = await this.getCurrentWorkspace(refreshToken);

    if (!workspace.permissions.canViewReports) {
      throw new ForbiddenException("Sem permissão para visualizar relatórios");
    }

    const detail =
      await this.metaReportingService.getConversionEventAuditDetail({
        workspaceId: workspace.id,
        eventId,
      });

    return {
      ...detail,
      canRetry: detail.canRetry && this.canRetryMetaEvent(workspace),
      canRetryRejected:
        detail.canRetryRejected && this.canRetryRejectedMetaEvent(workspace),
      // "Valor corrigido (antes R$ X)" is an operator detail (backoffice).
      valueCorrection:
        workspace.accessMode === "platform_support"
          ? (detail.valueCorrection ?? null)
          : null,
    };
  }

  @Post("conversions/audit/:eventId/retry")
  async retryConversionEventAudit(
    @AuthToken() refreshToken: string,
    @Param("eventId") eventId: string,
  ) {
    const { authenticated, workspace } =
      await this.getCurrentWorkspaceContext(refreshToken);

    if (!this.canRetryMetaEvent(workspace)) {
      throw new ForbiddenException(
        "Somente o owner pode reenviar eventos Meta",
      );
    }

    return this.diagnosticsService.retryConversionEvent(
      eventId,
      { reason: "Reenvio manual de evento Meta" },
      {
        workspaceId: workspace.id,
        actorUserId: authenticated.user.id,
        actorType:
          workspace.accessMode === "platform_support"
            ? "platform_owner"
            : "workspace_owner",
        transientOnly: true,
        allowConfigurationBlocked: true,
        requesterLabel: "pelo owner do workspace",
      },
    );
  }

  /**
   * "Reenviar recusados" (1.3.1), um evento: recusa da Meta com causa
   * corrigível (100, 10, 200-299 ou recusa antiga sem código), dentro dos 7
   * dias. Owner ou admin. Escrita: 423 com a licença bloqueada (guard).
   */
  @Post("conversions/audit/:eventId/retry-rejected")
  async retryRejectedConversionEventAudit(
    @AuthToken() refreshToken: string,
    @Param("eventId") eventId: string,
    @Body() body?: { conversionDestinationId?: unknown },
  ) {
    const { authenticated, workspace } =
      await this.getCurrentWorkspaceContext(refreshToken);

    if (!this.canRetryRejectedMetaEvent(workspace)) {
      throw new ForbiddenException(
        "Somente o owner ou um administrador pode reenviar eventos recusados",
      );
    }

    return this.diagnosticsService.retryRejectedConversionEvent(
      eventId,
      { reason: "Reenvio manual de evento recusado pela Meta" },
      this.rejectedRetryContext(workspace, authenticated.user.id),
      typeof body?.conversionDestinationId === "string" &&
        body.conversionDestinationId.trim()
        ? { conversionDestinationId: body.conversionDestinationId.trim() }
        : {},
    );
  }

  /** "Reenviar recusados" em lote, com os filtros da tela (até 500). */
  @Post("conversions/audit/retry-rejected")
  async retryRejectedConversionEventsAudit(
    @AuthToken() refreshToken: string,
    @Query("since") since?: string,
    @Query("until") until?: string,
    @Query("eventName") eventName?: string | string[],
    @Query("status") status?: string | string[],
    @Query("source") source?: string | string[],
  ) {
    const { authenticated, workspace } =
      await this.getCurrentWorkspaceContext(refreshToken);

    if (!this.canRetryRejectedMetaEvent(workspace)) {
      throw new ForbiddenException(
        "Somente o owner ou um administrador pode reenviar eventos recusados",
      );
    }

    const period = parseReportPeriod(since, until);
    const eventNameFilter = trimOptional(eventName);
    const deliveryState = this.parseConversionAuditStatus(status);
    const sourceFilter = this.parseConversionAuditSource(source);
    const eventIds =
      await this.metaReportingService.getRejectedConversionEventRetryIds({
        workspaceId: workspace.id,
        ...period,
        ...(eventNameFilter ? { eventName: eventNameFilter } : {}),
        ...(deliveryState ? { deliveryState } : {}),
        ...(sourceFilter ? { source: sourceFilter } : {}),
      });

    return this.diagnosticsService.retryRejectedConversionEvents(
      eventIds,
      {
        reason:
          "Reenvio manual de eventos recusados pela Meta depois de corrigir a causa",
      },
      this.rejectedRetryContext(workspace, authenticated.user.id),
    );
  }

  @Post("conversions/audit/retry-blocked")
  async retryBlockedConversionEventAudit(
    @AuthToken() refreshToken: string,
    @Query("since") since?: string,
    @Query("until") until?: string,
    @Query("eventName") eventName?: string | string[],
    @Query("status") status?: string | string[],
    @Query("source") source?: string | string[],
  ) {
    const { authenticated, workspace } =
      await this.getCurrentWorkspaceContext(refreshToken);

    if (!this.canRetryMetaEvent(workspace)) {
      throw new ForbiddenException(
        "Somente o owner pode reenviar eventos Meta",
      );
    }

    const period = parseReportPeriod(since, until);
    const eventNameFilter = trimOptional(eventName);
    const deliveryState = this.parseConversionAuditStatus(status);
    const sourceFilter = this.parseConversionAuditSource(source);
    const eventIds =
      await this.metaReportingService.getBlockedConversionEventRetryIds({
        workspaceId: workspace.id,
        ...period,
        ...(eventNameFilter ? { eventName: eventNameFilter } : {}),
        ...(deliveryState ? { deliveryState } : {}),
        ...(sourceFilter ? { source: sourceFilter } : {}),
      });

    return this.diagnosticsService.retryBlockedConversionEvents(
      eventIds,
      {
        reason:
          "Reenvio manual de eventos Meta bloqueados por configuração ou falha de login da Meta",
      },
      {
        workspaceId: workspace.id,
        actorUserId: authenticated.user.id,
        actorType:
          workspace.accessMode === "platform_support"
            ? "platform_owner"
            : "workspace_owner",
        requesterLabel: "pelo owner do workspace",
      },
    );
  }

  @Post("meta/sync")
  async syncMetaReports(
    @AuthToken() refreshToken: string,
    @Query("since") since = defaultSince(),
    @Query("until") until = defaultUntil(),
  ) {
    const workspace = await this.getCurrentWorkspace(refreshToken);
    const period = parseReportPeriod(since, until);

    if (!workspace.permissions.canManageIntegrations) {
      throw new ForbiddenException("Sem permissão para sincronizar relatórios");
    }

    // Manual/post-reconnect trigger: replaces a finished job with the same
    // dedupe id; a still-pending one is reported as already_queued.
    return this.metaReportSyncQueueService.enqueueWorkspaceSync(
      {
        workspaceId: workspace.id,
        since: period.since as string,
        until: period.until as string,
      },
      "manual",
    );
  }

  @Get("meta/initial-sync-period")
  async getMetaInitialSyncPeriod(@AuthToken() refreshToken: string) {
    const workspace = await this.getCurrentWorkspace(refreshToken);

    if (!workspace.permissions.canManageIntegrations) {
      throw new ForbiddenException("Sem permissão para sincronizar relatórios");
    }

    return this.metaInitialSyncPeriodService.resolve({
      workspaceId: workspace.id,
    });
  }

  @Get("meta/structure")
  async getMetaStructure(@AuthToken() refreshToken: string) {
    const workspaceId = await this.getCurrentWorkspaceId(refreshToken);

    return this.metaReportingService.getMetaStructureReport(workspaceId);
  }

  @Put("meta/entity-status")
  async updateMetaEntityStatus(
    @AuthToken() refreshToken: string,
    @Body() body: unknown,
  ) {
    const parsed = metaEntityStatusUpdateInputSchema.safeParse(body);

    if (!parsed.success) {
      throw new BadRequestException("Payload inválido");
    }

    const { authenticated, workspace } =
      await this.getCurrentWorkspaceContext(refreshToken);

    if (!workspace.permissions.canManageIntegrations) {
      throw new ForbiddenException("Sem permissao para gerenciar integracoes");
    }

    return this.metaReportingService.updateMetaEntityStatus({
      workspaceId: workspace.id,
      actorUserId: authenticated.user.id ?? null,
      ...parsed.data,
    });
  }

  @Put("meta/budget")
  async updateMetaEntityBudget(
    @AuthToken() refreshToken: string,
    @Body() body: unknown,
  ) {
    const parsed = metaBudgetUpdateInputSchema.safeParse(body);

    if (!parsed.success) {
      throw new BadRequestException("Payload inválido");
    }

    const { authenticated, workspace } =
      await this.getCurrentWorkspaceContext(refreshToken);

    if (!workspace.permissions.canManageIntegrations) {
      throw new ForbiddenException("Sem permissao para gerenciar integracoes");
    }

    return this.metaReportingService.updateMetaEntityBudget({
      workspaceId: workspace.id,
      actorUserId: authenticated.user.id ?? null,
      ...parsed.data,
    });
  }

  @Put("meta/whatsapp-classification")
  async saveWhatsappClassificationOverride(
    @AuthToken() refreshToken: string,
    @Body() body: unknown,
  ) {
    const parsed = metaWhatsappOverrideInputSchema.safeParse(body);

    if (!parsed.success) {
      throw new BadRequestException("Payload inválido");
    }

    const { authenticated, workspace } =
      await this.getCurrentWorkspaceContext(refreshToken);

    if (!workspace.permissions.canManageIntegrations) {
      throw new ForbiddenException("Sem permissao para gerenciar integracoes");
    }

    return this.metaReportingService.saveWhatsappClassificationOverride({
      workspaceId: workspace.id,
      actorUserId: authenticated.user.id ?? null,
      ...parsed.data,
    });
  }

  private async getCurrentWorkspaceId(refreshToken: string): Promise<string> {
    const workspace = await this.getCurrentWorkspace(refreshToken);

    if (!workspace.permissions.canViewReports) {
      throw new ForbiddenException("Sem permissão para visualizar relatórios");
    }

    return workspace.id;
  }

  private async getCurrentWorkspace(refreshToken: string) {
    const { workspace } = await this.getCurrentWorkspaceContext(refreshToken);

    return workspace;
  }

  private async getCurrentWorkspaceContext(refreshToken: string) {
    const authenticated = await this.authService.getSession(refreshToken);
    const workspace = this.workspacesService.getCurrentWorkspace(authenticated);

    return { authenticated, workspace };
  }

  /** "Reenviar recusados": owner ou admin (e o platform_owner em suporte). */
  private canRetryRejectedMetaEvent(
    workspace: ReturnType<WorkspacesService["getCurrentWorkspace"]>,
  ): boolean {
    if (workspace.accessMode === "platform_support") {
      return workspace.platformRole === "platform_owner";
    }

    return workspace.role === "owner" || workspace.role === "admin";
  }

  private rejectedRetryContext(
    workspace: ReturnType<WorkspacesService["getCurrentWorkspace"]>,
    actorUserId: string,
  ) {
    return {
      workspaceId: workspace.id,
      actorUserId,
      actorType:
        workspace.accessMode === "platform_support"
          ? "platform_owner"
          : workspace.role === "owner"
            ? "workspace_owner"
            : "workspace_admin",
      requesterLabel:
        workspace.role === "owner" ? "pelo owner do workspace" : "por um administrador do workspace",
    };
  }

  private canRetryMetaEvent(
    workspace: ReturnType<WorkspacesService["getCurrentWorkspace"]>,
  ): boolean {
    if (workspace.accessMode === "platform_support") {
      return workspace.platformRole === "platform_owner";
    }

    return workspace.role === "owner";
  }

  private parseConversionAuditStatus(
    value?: string | string[],
  ): ConversionAuditDeliveryStateDto | undefined {
    const parsed = trimOptional(value);

    if (!parsed) {
      return undefined;
    }

    const result = conversionAuditDeliveryStateSchema.safeParse(parsed);

    if (!result.success) {
      throw new BadRequestException("Status de auditoria inválido");
    }

    return result.data;
  }

  private parseConversionAuditSource(
    value?: string | string[],
  ): ConversionAuditSourceDto | undefined {
    const parsed = trimOptional(value);

    if (!parsed) {
      return undefined;
    }

    const result = conversionAuditSourceSchema.safeParse(parsed);

    if (!result.success) {
      throw new BadRequestException("Origem de auditoria inválida");
    }

    return result.data;
  }
}
