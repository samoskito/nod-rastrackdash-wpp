-- Leitor da Stevo. Nasce CERTIFICADO: a leitura foi validada com eventos reais
-- no SaaS. Isto so permite ativar o envio: toda conexao Stevo comeca em
-- observacao e o dono/admin do workspace ativa a producao explicitamente.
INSERT INTO "InboundWebhookParserRelease" (
  "id", "provider", "version", "status", "certifiedAt", "createdAt", "updatedAt"
) VALUES (
  'inbound_parser_stevo_v1', 'stevo', 'v1', 'certified',
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
ON CONFLICT ("provider", "version") DO NOTHING;
