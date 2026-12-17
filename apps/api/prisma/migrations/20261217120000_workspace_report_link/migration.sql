-- Link público de relatório (só leitura, sem login). Aditiva e idempotente:
-- um enum e uma tabela novos; nenhuma coluna ou linha existente muda.

DO $$ BEGIN
  CREATE TYPE "ReportLinkContactMode" AS ENUM ('masked', 'full');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "WorkspaceReportLink" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "passwordHash" TEXT,
    "passwordVersion" INTEGER NOT NULL DEFAULT 1,
    "contactMode" "ReportLinkContactMode" NOT NULL DEFAULT 'masked',
    "maxLookbackDays" INTEGER NOT NULL DEFAULT 90,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "createdByUserId" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceReportLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WorkspaceReportLink_tokenHash_key" ON "WorkspaceReportLink"("tokenHash");

CREATE INDEX IF NOT EXISTS "WorkspaceReportLink_workspaceId_revokedAt_idx" ON "WorkspaceReportLink"("workspaceId", "revokedAt");

DO $$ BEGIN
  ALTER TABLE "WorkspaceReportLink" ADD CONSTRAINT "WorkspaceReportLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
