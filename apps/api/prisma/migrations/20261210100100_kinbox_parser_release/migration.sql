-- Kinbox automation-v1 parser release (automacao do Kinbox chama a URL da regra).
-- Born CERTIFIED: the contract was read from real Kinbox calls (the payloads
-- the client's n8n received, 10/2026), like the One Code contract
-- (20261029120100). Every rule still starts in observation and needs an
-- explicit production activation.
INSERT INTO "InboundWebhookParserRelease" (
  "id", "provider", "version", "status", "certifiedAt", "createdAt", "updatedAt"
) VALUES (
  'inbound_parser_kinbox_automation_v1', 'kinbox', 'automation-v1', 'certified',
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
ON CONFLICT ("provider", "version") DO NOTHING;
