import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
} from "@nestjs/common";
import {
  reportLinkCreateInputSchema,
  type ReportLinkCreateResultDto,
  type ReportLinkDto,
  type ReportLinkListDto,
} from "@wpptrack/shared";
import { AuthToken } from "../auth/auth-user.decorator";
import { AuthService } from "../auth/auth.service";
import {
  workspaceManagerVia,
  type WorkspaceManagerVia,
} from "../workspaces/workspace-manager-access";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { ReportLinksService } from "./report-links.service";

type Manager = {
  workspaceId: string;
  userId: string;
  /** Real role: owner, admin, or platform_owner in support access. */
  via: WorkspaceManagerVia;
};

const FORBIDDEN_MESSAGE =
  "Somente o dono, um administrador do workspace ou o dono da plataforma gerencia links de relatório.";

/**
 * Configuracoes -> Links de relatorio. The workspace owner and admins (own
 * session) and the platform_owner in support access create, list and revoke.
 * Other roles and platform_operator support never see them. The link itself
 * only authenticates by its own secret on the public routes, never this
 * session.
 */
@Controller("workspaces/current/report-links")
export class ReportLinksController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(WorkspacesService)
    private readonly workspacesService: WorkspacesService,
    @Inject(ReportLinksService) private readonly links: ReportLinksService,
  ) {}

  @Get()
  async list(@AuthToken() refreshToken: string): Promise<ReportLinkListDto> {
    const manager = await this.managerContext(refreshToken);

    if (!manager) {
      return { canManage: false, links: [] };
    }

    return {
      canManage: true,
      links: await this.links.list(manager.workspaceId),
    };
  }

  @Post()
  async create(
    @AuthToken() refreshToken: string,
    @Body() body: unknown,
  ): Promise<ReportLinkCreateResultDto> {
    const manager = await this.requireManager(refreshToken);
    const parsed = reportLinkCreateInputSchema.safeParse(body);

    if (!parsed.success) {
      throw new BadRequestException(
        "Confira o nome (até 80 caracteres), a senha (4 a 128 caracteres) e os dias para trás (1 a 365).",
      );
    }

    return this.links.create({
      workspaceId: manager.workspaceId,
      actorUserId: manager.userId,
      via: manager.via,
      ...parsed.data,
    });
  }

  @Delete(":linkId")
  async revoke(
    @AuthToken() refreshToken: string,
    @Param("linkId") linkId: string,
  ): Promise<ReportLinkDto> {
    const manager = await this.requireManager(refreshToken);

    return this.links.revoke({
      workspaceId: manager.workspaceId,
      actorUserId: manager.userId,
      via: manager.via,
      linkId,
    });
  }

  private async requireManager(refreshToken: string): Promise<Manager> {
    const manager = await this.managerContext(refreshToken);

    if (!manager) {
      throw new ForbiddenException(FORBIDDEN_MESSAGE);
    }

    return manager;
  }

  /** Same rule as the API tokens (workspaceManagerVia). */
  private async managerContext(refreshToken: string): Promise<Manager | null> {
    const authenticated = await this.authService.getSession(refreshToken);
    const workspace = this.workspacesService.getCurrentWorkspace(authenticated);
    const via = workspaceManagerVia(authenticated, workspace);

    return via
      ? { workspaceId: workspace.id, userId: authenticated.user.id, via }
      : null;
  }
}
