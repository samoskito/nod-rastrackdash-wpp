# Guias de instalação

Índice central dos guias de instalação do RastrackDash (edição aluno / self-host).

> Template público sanitizado (G4+) com cliente de **licença**, múltiplos provedores WhatsApp, personalização de marca e backoffice simplificado já no código. O **servidor de licenças** PalmUP continua privado e fora deste repositório.

Comece pelo [README do aluno em pt-BR](../../README.pt-BR.md) e pelo [prompt oficial de onboarding com IA](../AI_ONBOARDING_PROMPT.pt-BR.md) se for usar Claude Code/Codex para guiar a instalação. Para a narrativa completa da compra ao primeiro workspace, veja o [Guia do Aluno](../GUIA-ALUNO.md).

## Atalho

```bash
pnpm setup          # scripts/setup.mjs — .env, install, prisma, checklist final
pnpm setup -- --dry-run
```

## Escolha seu caminho

| Caminho | Quando usar | Guia |
|---|---|---|
| **Local (Docker Compose)** | Desenvolver, homologar, conhecer o produto antes de decidir a VPS | [`local.md`](local.md) |
| **VPS com Dokploy** | Deploy real da API/banco/Redis para uso com clientes | [`dokploy.md`](dokploy.md) (dimensionamento em [`vps.md`](vps.md)) |
| **Compartilhar resultados com o cliente** | Link público, só de leitura, para acompanhar Visão geral, Relatórios e Leads (também em iframe no GoHighLevel) | [`links-de-relatorio.md`](links-de-relatorio.md) |
| **Atualizar instância já no ar** | Já instalou e quer as novidades da `main` (ex.: Data Crazy) **sem reinstalar** | [`update.md`](update.md) |

Os dois caminhos de instalação convergem nos mesmos passos de produto: licença, admin, workspace, Meta, WhatsApp, marca.

## Ordem recomendada

1. Escolha o caminho acima ([`local.md`](local.md) ou [`vps.md`](vps.md) → [`dokploy.md`](dokploy.md)).
2. `pnpm setup` ou cópia manual de `.env.example` → `.env` (preencher `replace-me-*` e `INBOUND_WEBHOOK_ENCRYPTION_KEY`, sem a qual a API não sobe) — veja a tabela completa em [`environment.md`](environment.md).
3. Banco + migrations (`prisma migrate deploy` / `dev`).
4. **Cliente de licença** — `LICENSE_SERVER_URL`, `LICENSE_KEY`, `LICENSE_ACCOUNT_IDENTITY`; a ativação acontece sozinha no boot da API → confira `/backoffice/license`.
5. Crie o primeiro administrador e o primeiro workspace/cliente.
6. [Meta Ads manual](meta-manual.md) (usuário do sistema) — anúncios e Pixel, não mensagens.
7. WhatsApp, tudo em `/integrations` (o **Hub de Integrações**, com abas **WhatsApp**, **Atendimento e vendas**, **Anúncios** e **CRM**; cada card abre uma janela de conexão): aba **WhatsApp** com Uazapi BYO, WAHA (motor GoWS, servidor seu), WhatsApp Cloud API (Meta) e ROI Chat (WhatsApp API Oficial, Fase 6.8: uma conexão e uma URL por número, que recebe a entrada do anúncio e a compra; veja [`roichat.md`](roichat.md)) Stevo (WhatsApp não oficial, pela URL do servidor e API Key; começa em observação até você ativar o envio; veja [`stevo.md`](stevo.md)) e Go High Level (uma conexão por localização: a entrada do lead e as etapas do Workflow e as etapas do pipeline como conversões; veja [`gohighlevel.md`](gohighlevel.md)) — Z-API e NOD API aparecem como **Em breve** (quem já tem conexão continua gerenciando); aba **Atendimento e vendas** com Umbler Talk, Gupshup, Data Crazy e Unnichat (conexão presa ao seu número; veja [`unnichat.md`](unnichat.md)); aba **Anúncios** com a Meta Ads (login social ou token; tráfego e conversões CAPI, sem receber conversas); aba **CRM** com o Kommo e o Pipedrive (guia em [`pipedrive.md`](pipedrive.md); a chave `PIPEDRIVE_CRM_ENCRYPTION_KEY` é gerada por você e diferente da do Kommo). Vendas da **Payt** viram conversões por uma regra em **Conversões** (sem conexão própria) — veja [`payt.md`](payt.md). Vendas da **Braip** (Fase 6.5) chegam por uma URL única da conta e viram conversões pela regra do número do comprador — veja [`braip.md`](braip.md). Vendas da **Yampi** (Fase 6.7, liberada para todos os workspaces) chegam do mesmo jeito, pelo webhook da loja, e a Compra leva os itens reais do pedido — veja [`yampi.md`](yampi.md). Conversões chamadas pelo seu **n8n**, painel ou robô SDR (origem **Webhook / n8n**, lead de qualquer conexão) — veja [`n8n/README.md`](n8n/README.md). URL única da Payt e URLs por evento do Unnichat e da Umbler (Fase 5.3): [`url-unica.md`](url-unica.md). Leia o contrato de cada um e a matriz de ingestão em [`whatsapp-providers.md`](whatsapp-providers.md) antes de configurar (também: [`environment.md`](environment.md)).
   - Precisa de **Conversões → Nova regra**? As envs `INBOUND_*` são **obrigatórias**; desde a 1.3.1 o `.env.example` já traz `INBOUND_WEBHOOKS_ENABLED`, `INBOUND_CONVERSION_RULES_ENABLED` e `INBOUND_WEBHOOK_PRODUCTION_ENABLED` como `true` (confira no Dokploy) e falta só gerar `INBOUND_WEBHOOK_ENCRYPTION_KEY`.
8. Personalização de marca opcional: `BRAND_*` (rodapé residual não removível).
9. Deploy Dokploy (API) + Vercel (web) — ou permaneça local.
10. [Guia de cobrança](billing/README.md) — opcional, gateway BYO do aluno.

Algo deu errado em qualquer passo? Vá direto para [`troubleshooting.md`](troubleshooting.md).

## Checklist in-app

Com a API no ar e sessão autenticada, `/backoffice` mostra o checklist real:

- banco conectado
- licença utilizável
- Meta conectado (workspace atual)
- pelo menos um workspace

API: `GET /onboarding/status` (autenticação obrigatória).

## IA como ponto de partida

Cole o [prompt oficial de onboarding](../AI_ONBOARDING_PROMPT.pt-BR.md) em Claude Code, Codex ou outra IA para conduzir estes passos com explicação e verificação a cada etapa, sem nunca manusear seus segredos.

## Referência

- [Guia do Aluno — da compra ao primeiro workspace](../GUIA-ALUNO.md)
- [Local (Docker Compose)](local.md)
- [VPS — dimensionamento](vps.md) · [Deploy com Dokploy](dokploy.md)
- [Atualizar uma instância que já está no ar](update.md)
- [Variáveis de ambiente](environment.md)
- [Troubleshooting](troubleshooting.md)
- [Meta Ads manual](meta-manual.md)
- [Provedores de WhatsApp, receivers e matriz de webhook](whatsapp-providers.md)
- [Meta Cloud: produção e recuperação por owner](meta-cloud-recovery.md)
- [Pipedrive CRM: etapa do negócio → conversão Meta](pipedrive.md)
- [Payt: vendas como conversões (postback por regra)](payt.md)
- [Braip: vendas como conversões (URL única)](braip.md)
- [Yampi: vendas como conversões (URL única)](yampi.md)
- [Webhook / n8n: conversão chamada pelo seu fluxo](n8n/README.md)
- [Unnichat: conversas e automações como conversões (conexão por número)](unnichat.md)
- [ROI Chat: entrada do anúncio e compra como conversões (uma URL por número)](roichat.md)
- [Stevo: WhatsApp pelo Servidor e API Key da instância](stevo.md)
- [GoHighLevel: entrada do lead e conversões das etapas do Workflow](gohighlevel.md)
- [XMAX CRM: conversão pela etapa da oportunidade (em observação)](xmax.md)
- [Kinbox: automação do Kinbox vira conversão (script pronto)](kinbox.md)
- [Guia de cobrança (BYO)](billing/README.md)

## Release

- [Matriz de aceite v1 (pt-BR)](../release/ACCEPTANCE-v1.pt-BR.md) · [English](../release/ACCEPTANCE-v1.md)
- [Changelog (EN)](../../CHANGELOG.md)
- [Tagging v1.0.0](../release/TAGGING.md) (etapa manual)
- [Runbook operacional de licenças PalmUP](../ops/palmup-license-runbook.md)
