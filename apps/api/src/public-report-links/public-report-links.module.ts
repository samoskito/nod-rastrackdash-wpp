import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { LeadsModule } from "../leads/leads.module";
import { PrismaModule } from "../common/prisma/prisma.module";
import { META_REPORT_SYNC_QUEUE } from "../common/queue/queue.constants";
import { ReportingModule } from "../reporting/reporting.module";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { PublicReportLinksController } from "./public-report-links.controller";
import { ReportLinkGuard } from "./report-link.guard";
import { ReportLinkRateLimitService } from "./report-link-rate-limit.service";
import { ReportLinksController } from "./report-links.controller";
import { ReportLinksService } from "./report-links.service";

@Module({
  imports: [
    AuthModule,
    PrismaModule,
    WorkspacesModule,
    ReportingModule,
    // Persisted creative thumbnails (reads Postgres, never Meta).
    IntegrationsModule,
    // Aba Leads: a mesma lista do app (LeadsService), só leitura.
    LeadsModule,
    // Only to borrow the Redis connection for the rate limit (no processor).
    BullModule.registerQueue({ name: META_REPORT_SYNC_QUEUE }),
  ],
  controllers: [ReportLinksController, PublicReportLinksController],
  providers: [ReportLinksService, ReportLinkRateLimitService, ReportLinkGuard],
})
export class PublicReportLinksModule {}
