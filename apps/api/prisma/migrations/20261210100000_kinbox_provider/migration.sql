-- Porte do SaaS. Kinbox (CRM de atendimento WhatsApp, automacao -> conversao, URL por regra,
-- integracao PUBLICA): enum values only.
-- IMPORTANT: do NOT insert rows that reference 'kinbox' in this same migration.
-- PostgreSQL cannot use a newly added enum label until the transaction commits,
-- and Prisma wraps each migration in a transaction (ADD VALUE + INSERT fails, P3009).
-- Additive only: Kinbox automations do not add a WhatsApp number (seatless).
ALTER TYPE "InboundWebhookProvider" ADD VALUE IF NOT EXISTS 'kinbox';
ALTER TYPE "DiagnosticSource" ADD VALUE IF NOT EXISTS 'kinbox';
