-- Lead que entrou so por conexao em observacao (selo "Em observacao" em Leads
-- e no CRM; nada vai a Meta). Somente aditivo.
ALTER TABLE "Lead"
  ADD COLUMN IF NOT EXISTS "observationOnly" BOOLEAN NOT NULL DEFAULT false;
