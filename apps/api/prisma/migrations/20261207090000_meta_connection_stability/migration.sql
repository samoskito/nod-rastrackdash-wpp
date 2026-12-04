-- Estabilidade da conexao Meta: erro real da Meta, usuario do login e
-- vencimento do acesso aos dados.
-- Additive only: colunas novas e opcionais; nenhuma linha existente muda.

ALTER TABLE "MetaIntegration" ADD COLUMN IF NOT EXISTS "facebookUserId" TEXT;
ALTER TABLE "MetaIntegration" ADD COLUMN IF NOT EXISTS "facebookUserName" TEXT;
ALTER TABLE "MetaIntegration" ADD COLUMN IF NOT EXISTS "dataAccessExpiresAt" TIMESTAMP(3);
ALTER TABLE "MetaIntegration" ADD COLUMN IF NOT EXISTS "reconnectReport" JSONB;

ALTER TABLE "MetaCredential" ADD COLUMN IF NOT EXISTS "facebookUserId" TEXT;
ALTER TABLE "MetaCredential" ADD COLUMN IF NOT EXISTS "dataAccessExpiresAt" TIMESTAMP(3);
-- Edicao do aluno: a troca de token (login PalmUP ou token permanente) guarda
-- quem entrou e o resultado da revalidacao na propria credencial.
ALTER TABLE "MetaCredential" ADD COLUMN IF NOT EXISTS "facebookUserName" TEXT;
ALTER TABLE "MetaCredential" ADD COLUMN IF NOT EXISTS "reconnectReport" JSONB;

ALTER TABLE "MetaBusinessConnection" ADD COLUMN IF NOT EXISTS "validationErrorDetail" JSONB;

ALTER TABLE "MetaReportingAccount" ADD COLUMN IF NOT EXISTS "syncErrorDetail" JSONB;
