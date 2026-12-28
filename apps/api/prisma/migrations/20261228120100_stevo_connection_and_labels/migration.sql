-- Stevo: credenciais da instancia na conexao (API Key cifrada, nunca em texto
-- puro) e estado das etiquetas por conversa. Somente aditivo: colunas
-- anulaveis e uma tabela nova.
ALTER TABLE "InboundWebhookConnection"
  ADD COLUMN IF NOT EXISTS "stevoServerUrl" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "stevoApiKeyCiphertext" TEXT,
  ADD COLUMN IF NOT EXISTS "stevoApiKeyIv" TEXT,
  ADD COLUMN IF NOT EXISTS "stevoApiKeyTag" TEXT,
  ADD COLUMN IF NOT EXISTS "stevoApiKeyKeyVersion" INTEGER,
  ADD COLUMN IF NOT EXISTS "stevoInstanceNumber" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "stevoProfileName" VARCHAR(160);

CREATE TABLE IF NOT EXISTS "StevoChatLabelState" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "contactKey" TEXT NOT NULL,
  "labelIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StevoChatLabelState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "StevoChatLabelState_workspaceId_connectionId_contactKey_key"
  ON "StevoChatLabelState"("workspaceId", "connectionId", "contactKey");
CREATE INDEX IF NOT EXISTS "StevoChatLabelState_workspaceId_connectionId_idx"
  ON "StevoChatLabelState"("workspaceId", "connectionId");

DO $$ BEGIN
  ALTER TABLE "StevoChatLabelState"
    ADD CONSTRAINT "StevoChatLabelState_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "StevoChatLabelState"
    ADD CONSTRAINT "StevoChatLabelState_connectionId_fkey"
    FOREIGN KEY ("workspaceId", "connectionId")
    REFERENCES "InboundWebhookConnection"("workspaceId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
