-- Stevo (WhatsApp nao oficial por URL do servidor + API Key): so os valores de
-- enum. NAO inserir linhas com 'stevo' nesta mesma migration: o PostgreSQL so
-- aceita usar um valor novo de enum depois do commit.
ALTER TYPE "InboundWebhookProvider" ADD VALUE IF NOT EXISTS 'stevo';
ALTER TYPE "DiagnosticSource" ADD VALUE IF NOT EXISTS 'stevo';
