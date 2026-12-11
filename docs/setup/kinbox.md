# Kinbox: automação do Kinbox vira conversão

O Kinbox é um CRM de atendimento por WhatsApp. Com esta integração, cada automação do Kinbox (ex.: "EnvioProposta", "Compra") chama a URL de uma regra do RastrackDash e a conversão vai para a Meta no lead que veio do anúncio, pelo mesmo pixel de mensagem (`business_messaging`) das outras integrações. Substitui o fluxo antigo com n8n (Kinbox → webhook do n8n → conferência do lead → envio).

**Pré-requisito:** um número de WhatsApp já conectado no RastrackDash (API Oficial, Uazapi ou WAHA por URL + token, Umbler, Unnichat, ROI Chat, GoHighLevel...). É por ele que o lead chega do anúncio; o Kinbox só avisa a etapa. O Kinbox não cria lead e não usa QR code aqui.

O leitor do Kinbox (`kinbox` `automation-v1`) nasce **certificado**: o contrato foi lido das chamadas reais que o Kinbox fazia ao n8n de um cliente. Mesmo assim, **toda regra nova começa em observação** (marcada "Em observação", nada vai para a Meta) e só envia depois que você ativa o envio.

## Para o aluno: passo a passo

### 1. Criar a regra (uma por evento)

1. Abra **Conversões → Nova regra → Automação no Kinbox** (ou **Integrações → CRM → Kinbox → Configurar regra do Kinbox**).
2. Escolha o evento (Lead qualificado, Compra, Checkout iniciado...). Cada evento tem **uma regra e uma URL**.
3. Em eventos com valor (Compra...), escolha:
   - **Usar o valor recebido**: o `value` (em reais) e a `currency` que o Kinbox envia. Opcional: um valor de reserva, para quando o `value` não vier ou vier inválido;
   - **Valor fixo (ticket médio)**: sempre o valor informado, ignorando o `value` do Kinbox.
4. Clique em **Criar regra**. A tela mostra a **URL da regra** e o **script do Kinbox já com essa URL**. Ela só aparece uma vez: copie agora. Se perder, use **Conversões → (regra) → Gerenciar → Endereço e configuração → Gerar novo endereço** (a anterior para de funcionar).

### 2. Colar o script no Kinbox

O script pronto está em **Conversões → (regra do Kinbox) → Gerenciar → Endereço e configuração → Como configurar no Kinbox → Copiar script** (e um exemplo em **Integrações → CRM → Kinbox**).

1. No Kinbox, abra a automação do evento e adicione uma **ação de código (JavaScript)**. Cole o script.
2. Troque `WEBHOOK_RASTRACKDASH` pela **URL da regra** (se você copiou o script na tela de criação, a URL já vem no script).
3. Eventos com valor (Compra...): troque `API_TOKEN_KINBOX` pelo token da API do Kinbox. No Kinbox: **Configurações → Integrações → API Token**, crie um token e cole no lugar. O script usa esse token para ler o valor da negociação do contato.
4. O `event_name` que o script envia é o evento da regra. O servidor usa o evento da regra de qualquer jeito; o `event_name` fica só para conferência.
5. Rode a automação num lead de teste e confira em **Conversões → (regra) → Gerenciar → Eventos recebidos**.
6. Com um recebimento certo de um lead de anúncio, ative o envio da regra.

O token do Kinbox fica só no script da sua automação; o RastrackDash nunca o recebe.

### O que aparece em "Eventos recebidos"

| Situação | O que quer dizer |
| --- | --- |
| Enviado | Lead de anúncio, regra com envio ativo: a conversão foi para a Meta. |
| Em observação / Reconhecido sem envio | Reconhecido, mas a regra ainda não foi ativada. Nada vai para a Meta. |
| Contato não é lead de anúncio | Contato orgânico: nada é enviado (só lead pago). É o normal. |
| Mais de um lead com este telefone | Telefone ambíguo; "Tentar de novo" reavalia. |
| Não deu para saber por qual número o lead chegou | Lead de anúncio sem número identificado; "Tentar de novo" reavalia. |
| Repetido | A mesma chamada de novo (reenvio): nada novo é enviado. |
| Compra sem valor (value) e sem valor fixo na regra | Ajuste a regra (valor de reserva) ou o corpo da automação e reenvie pelo Kinbox. |
| Automação do Kinbox sem telefone do lead | O corpo veio sem `phone`. |

## Regras de negócio

- Uma URL por regra; o segredo vai na URL (o Kinbox não assina). Se preferir, tire o `?token=...` da URL e mande o token no cabeçalho `x-wpptrack-webhook-token`.
- Uma regra do Kinbox por evento; sempre para todos os números. A regra fica guardada numa conexão de WhatsApp viva (âncora, escolhida pela API); se ela for removida ou pausada, as regras do Kinbox passam para outra conexão viva (a URL continua a mesma).
- **O evento vem da regra.** O `event_name` do Kinbox é texto livre do cliente: fica registrado para conferência e nunca escolhe o evento.
- Corpo aceito: o JSON puro do Kinbox ou o mesmo corpo embrulhado como item do n8n (`[ { headers, body } ]`, `{ body }`, `{ json }`).
- **Campos lidos:** `phone` (obrigatório, DDI + DDD + número), `lead_id` (ou `external_id`), `event_name` (só conferência), `value` (reais: 2000 = R$ 2.000,00) e `currency` (BRL, USD ou EUR), e se `ctwa_clid` veio preenchido. Nome, e-mail, fbc/fbp, UTMs e endereço do corpo **não são lidos nem enviados**: o envio usa o telefone e o nome do lead já rastreado.
- **Só lead pago:** o telefone precisa ser de um lead que veio de anúncio (CTWA). Contato orgânico é ignorado com o motivo `contact_not_paid_lead`.
- A conversão vai para o número de WhatsApp por onde o lead chegou, qualquer que seja a conexão.
- **Valor:** número ou texto simples ("2000", "2000,50"). Zero, negativo, com separador de milhar ("2.000,00") ou moeda desconhecida é inválido (usa a reserva, se houver).
- **Repetição:** a chave é lead (`lead_id`, senão `external_id`, senão o telefone) + regra. Eventos "uma vez por lead" (Lead qualificado) contam uma vez por lead; Compra e os demais usam lead + janela de 24 h da chegada. Um reenvio do Kinbox nunca envia duas vezes.
- **Horário do evento:** a chegada da chamada (o corpo não traz horário).
- O corpo inteiro fica só cifrado (mesma retenção dos outros webhooks); telefone e e-mail nunca vão para logs.

## Para a IA do repositório (Claude/Codex do aluno)

- **Migrations (2, aditivas):** `20261210100000_kinbox_provider` (só `ALTER TYPE ... ADD VALUE IF NOT EXISTS 'kinbox'` em `InboundWebhookProvider` e `DiagnosticSource`) e `20261210100100_kinbox_parser_release` (linha do leitor `kinbox/automation-v1` já **certificado**, `ON CONFLICT DO NOTHING`). Reaplicar é seguro. **Sem variável de ambiente nova.** Faça o backup do banco antes de aplicar (regra geral de qualquer migration).
- **Modelo:** o Kinbox é o terceiro membro da "família Webhook / n8n" (junto do próprio Webhook / n8n e da XMAX): URL da regra, todos os números, uma regra por evento, só lead pago de qualquer conexão. Constantes em `packages/shared/src/schemas/conversion-rules.ts` (`KINBOX_PROVIDER`, `isKinboxProvider`, `kinboxEventNames`, `webhookFamilyProviders`, origem `automation_kinbox`). A origem do valor reaproveita `ConversionRule.defaultItems.webhookValueSource` (`received` | `fixed`).
- **Leitor:** `apps/api/src/inbound-webhooks/providers/kinbox/kinbox-automation-v1.parser.ts` (`parseKinboxForRule`), chamado por `providers/webhook/webhook-family.ts` na ingestão, na reavaliação e na conferência da produção.
- **Regra:** `webhook-rule-policy.ts` (uma regra por evento, 409 com a mensagem do Kinbox), `provider-conversion-rules.service.ts`, `provider-rule-scope.ts` e `provider-rule-reanchor.ts` (âncora viva).
- **Web:** origem "Automação no Kinbox" em `apps/web/src/app/(app)/conversions/*`; script pronto em `apps/web/src/app/(app)/integrations/kinbox/kinbox-script.ts` (`buildKinboxScript`) e `kinbox-script-guide.tsx`; card do hub em `integrations/hub/*` e painel em `integrations/page.tsx`.
- **Personalizações do aluno:** se o fork tem layout próprio, preserve-o; a integração só adiciona uma origem, um card e arquivos novos. Veja `docs/setup/update.md`.
- **Testes:** `apps/api/test/kinbox-*.test.ts`, `apps/api/test/fase6-kinbox/`, `packages/shared/tests/kinbox.test.ts`, `apps/web/tests/kinbox-script.test.ts`, `apps/web/tests/conversions-kinbox.test.ts`. Fixtures fictícias em `apps/api/test/fixtures/kinbox/`.

## PENDENTE

- Conferir com uma chamada real do Kinbox (Lead qualificado e Compra) num lead de anúncio na instalação do aluno.
- Logo oficial do Kinbox e permissão de uso (hoje: marca de texto neutra).
- Nome exato da ação de código no editor de automações do Kinbox (o guia diz "ação de código (JavaScript)").
