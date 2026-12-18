# Guia para agentes de IA (vibe coding)

Este arquivo é a memória principal para agentes (Claude Code, Codex, Grok, etc.) que ajudam o aluno a configurar o RastrackDash.

## O que é este projeto

- **Produto:** RastrackDash
- **Repo:** `nod-rastrackdash-wpp`
- **Dono do código-base:** PalmUP
- **Usuário deste clone:** o **aluno** (agência/dev) que opera uma plataforma multi-tenant para os **clientes dele**

Não confundir:

- **Aluno** = quem comprou a licença e hospeda a instância
- **Cliente do aluno** = workspace/empresa final dentro do painel do aluno
- **PalmUP** = emite licença, opera license server, opcionalmente NOD API

## Documentos obrigatórios

Leia **nesta ordem** antes de propor qualquer comando:

1. `AGENTS.md` / este arquivo
2. `docs/AI_ONBOARDING_PROMPT.pt-BR.md` — prompt oficial que o aluno cola; contém as regras de segurança e o formato passo-a-passo que você deve seguir
3. `docs/GUIA-ALUNO.md` — jornada completa da compra ao primeiro workspace
4. `docs/setup/README.md` e os guias que ele indexa (`local.md`, `dokploy.md`, `vps.md`, `environment.md`, `troubleshooting.md`, `meta-manual.md`)
5. `docs/CUSTOMIZATION.md` (o que o aluno pode editar)
6. `docs/superpowers/specs/2026-08-19-nod-rastrackdash-wpp-student-edition-design.md` (spec APROVADA)
7. `docs/superpowers/plans/2026-08-19-rastrackdash-student-edition-implementation.md` (plano faseado)

## Estado atual do repositório (pós F3–F6.2)

- Código sanitizado do produto presente (G4+)
- **License client** no template (activate/heartbeat/lock/status) — server PalmUP privado; **fail-closed**: sem ativação válida a escrita responde `423`
- WhatsApp providers: `uazapi_byo`, `nod_api`, `waha`, `zapi` + parsers inbound
- Backoffice aluno sem billing PalmUP; aba Licença RO
- Whitelabel `BRAND_*` com footer residual fixo
- `pnpm setup` → `scripts/setup.mjs`
- Checklist real: `GET /onboarding/status` + UI em `/backoffice`

## Regras inegociáveis

- Nunca commitar `.env` com secrets, nunca pedir para o aluno colar um secreto no chat — sempre no `.env` local ou na UI do provedor (Dokploy, Vercel, etc.)
- Nunca remover footer `RastrackDash · powered by PalmUP` nem sugerir uma forma de escondê-lo
- Nenhuma chave de serviço no frontend (nunca em `NEXT_PUBLIC_*`)
- 1 licença = 1 conta de aluno (anti-share); instâncias do mesmo aluno ilimitadas
- Soft-lock quando licença bloqueada: leitura ok, escrita bloqueada
- Não hardcodar secrets PalmUP (Asaas, UAZAPI_ADMIN, license private key, Guru)
- **Fail-closed**: se um comando falhar ou uma verificação não passar, pare e diagnostique (`docs/setup/troubleshooting.md`) antes de propor o próximo passo — nunca avance "torcendo para dar certo"
- Antes do primeiro comando, pergunte ao aluno o alvo de deploy (Docker local, VPS/Dokploy ou outro) e as decisões não-secretas necessárias (workspaces/leads-dia, provedores de WhatsApp) — nunca assuma

## Quando o aluno pedir para atualizar ou mudar algo

Atualizar uma instância que já está no ar é **redeploy**, não instalação. Antes de propor qualquer passo:

1. Siga [`docs/setup/update.md`](setup/update.md). Se algum passo pedir banco novo, segredo novo, administrador novo ou licença nova, **pare**: isso é instalação e apagaria o que está rodando. Se o deploy usa um **fork com mudanças próprias** do aluno, siga antes [Atualizar um fork personalizado](#atualizar-um-fork-personalizado).
2. Leia o que mudou desde a versão instalada:
   - a linha de notas de atualização no topo de `[Unreleased]` (ou da versão mais recente) do [`CHANGELOG.md`](../CHANGELOG.md);
   - o guia de [`docs/releases/unreleased.json`](releases/unreleased.json) (ou da Release), com backup, migrations, variáveis, preservação de customizações, verificação e recuperação.
3. Para **cada variável de ambiente nova ou com padrão alterado**, explique ao aluno:
   - o que ela faz;
   - se é obrigatória;
   - o valor recomendado;
   - onde preencher (painel de env do serviço da API no Dokploy, Vercel ou `.env` local; nunca em chat nem em arquivo commitado);
   - o que acontece se ficar sem valor.

   A fonte é [`docs/setup/environment.md`](setup/environment.md), comparado com o `.env` que o aluno já usa. Não apague nem regenere variáveis que já existem.
   **Atenção ao atualizar para a 1.3.0 ou superior:** confira estas variáveis da API: `INBOUND_WEBHOOKS_ENABLED=true`, `INBOUND_CONVERSION_RULES_ENABLED=true`, `INBOUND_WEBHOOK_PRODUCTION_ENABLED=true` e `INBOUND_CONVERSION_PRODUCTION_ENABLED` vazia ou `true`. Se alguma estiver em `false` (o `.env.example` da 1.2.0 trazia `INBOUND_CONVERSION_PRODUCTION_ENABLED=false`), explique ao aluno o efeito (webhooks desligados, regras desligadas, envios fora de produção ou todo o envio desligado, inclusive Kommo e Pipedrive) e que, ao ligar, tudo o que estiver ativo passa a enviar; peça a confirmação; então ajuste a variável (para `INBOUND_CONVERSION_PRODUCTION_ENABLED`, apague a linha ou use `true`) e refaça o Deploy da API. Depois confirme que a tela Conversões não mostra mais "Envio desligado no servidor". Detalhe em `docs/setup/troubleshooting.md`.
   **Login social PalmUP (toda instalação):** confira se a API tem `PALMUP_META_BROKER_URL=https://wpptrack-api.rastrack.app`. É obrigatória: sem ela o botão **Conectar Meta (PalmUP)** fica apagado e o aluno só consegue conectar a Meta colando token. Se faltar ou estiver vazia, peça para ele adicionar essa linha no env da API (Dokploy ou `.env`) e refazer o Deploy da API. É uma URL pública, não é segredo: pode mostrar o valor no chat. Nunca peça o App Secret do app Meta da PalmUP.
   **App Secret do Meta WhatsApp (Cloud API), 1.3.2 ou superior:** o App ID e o App Secret do app Meta ficam **no painel, em cada conexão** (Integrações → abrir o cartão da conexão Meta Cloud → "App do Meta desta conexão"). Vale o segredo da conexão; sem ele, o `META_APP_SECRET` da API serve só de reserva. Quando o aluno usa mais de um app Meta (por exemplo, uma agência com um app por cliente), oriente a preencher App ID e App Secret em **todas** as conexões no painel e a deixar `META_APP_SECRET` vazia no Dokploy; não peça para colocar o segredo na variável de ambiente. Com um único app, a variável continua funcionando e nada precisa mudar. O aluno digita o segredo direto no painel: nunca peça que ele cole o segredo no chat e nunca use o segredo da PalmUP. Não troque a `INBOUND_WEBHOOK_ENCRYPTION_KEY` de uma instalação no ar: os segredos salvos nas conexões deixariam de ser lidos. Detalhe em `docs/setup/whatsapp-providers.md` e `docs/setup/environment.md`.

   **Meta: token inválido e previews sem consulta repetida (após a 1.8.2):** quando a Meta responde token inválido/expirado (190/102), a API pausa só a sincronização de relatórios daquela conta (`MetaReportingAccount.reportingSyncBlockedAt`) e o painel pede para **reconectar** a conta Meta; conversões (CAPI) e roteamento de leads não são afetados. Reconectar ou revalidar limpa a pausa. Criativos que a Meta devolveu sem preview ficam marcados em `MetaAd.previewMissUntil` (ausente: 7 dias; falha: 24 h) e não são pedidos de novo antes disso; previews já salvos nunca são buscados de novo. Se o aluno reclamar de "conta pausada", oriente a reconectar a Meta em Integrações; não tente "forçar" o sync nem religue `META_VIDEO_THUMBNAILS_ENABLED` (consome o limite de chamadas do app compartilhado).
   **Meta: erro real, reconexão e aviso de acesso (próxima versão, porte do SaaS #342):** a conta e a BM com erro mostram o texto da Meta e um bloco "Detalhes técnicos" (código/subcódigo, etapa, fbtrace_id); o mesmo detalhe fica em `syncErrorDetail`, `validationErrorDetail` e no IntegrationLog (`providerErrorCode`, `providerRequestId`, `responseSummary.metaErrors`). Ao ajudar o aluno, leia esse texto e esse código antes de sugerir qualquer coisa; não peça token nem o fbtrace_id completo no chat se não for para abrir chamado na Meta. Trocar token ou entrar de novo pelo login PalmUP não derruba mais as BMs: só as contas que o novo login não lê ficam "sem acesso" e o painel avisa quando o usuário do Facebook é outro (oriente a reconectar com o mesmo usuário ou pedir acesso no Gerenciador de Negócios). "Testar" só derruba a BM quando `/me` confirma 190/102; aviso "Nada foi alterado" é limite ou instabilidade da Meta, basta testar de novo depois. O aviso dos 90 dias (`data_access_expires_at`, via `debug_token`) aparece só no painel, 7 dias antes, e diz que relatórios, métricas e conversões continuam; não trate como queda. Migration aditiva `20261207090000_meta_connection_stability`, sem variável nova. Não mexa no caminho do ctwa_clid/CAPI por causa desses avisos.
   **App central da agência (Meta Cloud), depois da 1.8.0:** quando o aluno é uma agência com vários clientes no Meta WhatsApp (Cloud API), recomende **um único app Meta da agência** em vez de um app por cliente. O cliente compartilha a WABA com o BM da agência como parceiro; a agência assina o campo `messages` uma vez no app, põe `META_APP_ID` e `META_APP_SECRET` do app central no env da API (ou salva o mesmo par em "App do Meta desta conexão" em cada conexão) e dá a um usuário do sistema acesso a cada WABA. Em cada conexão: cartão → "Inscrição do app na sua WABA" → "App central da agência" → WABA ID + token do usuário do sistema + token de verificação da conexão → "Inscrever com a URL desta conexão". Confirme pelo quadro "Para onde a Meta entrega" ("As mensagens desta WABA chegam nesta conexão."). **Nunca** peça o App Secret, o token do usuário do sistema nem o token de verificação no chat: eles vão no env da API ou nos campos do painel. Guia: `docs/setup/whatsapp-providers.md`, seção "App central da agência".

4. Se houver migration, peça um **backup do PostgreSQL antes** do redeploy. As migrations rodam sozinhas no boot da API.
5. Depois do redeploy, faça a verificação descrita nas notas e em `update.md`. Se algo falhar, use `troubleshooting.md`. Nunca reinstale para "resolver".

Se a mudança pedida pelo aluno não for uma atualização (trocar uma variável, ligar ou desligar um recurso, mudar um fluxo), use `environment.md` e o guia da integração em `docs/setup/`. Diga o efeito antes de qualquer alteração.

**Quem altera este repositório** (manutenção ou porte do SaaS) tem uma obrigação: toda mudança que pede ação do aluno fica documentada **no mesmo commit**. Isso inclui variável nova ou com padrão alterado, passo diferente na atualização e fluxo de uso que mudou. Atualize:
- `.env.example`, com comentário;
- `docs/setup/environment.md`;
- a linha de notas de atualização do `CHANGELOG.md`;
- o guia de `docs/releases/unreleased.json`;
- `docs/setup/update.md`, se o procedimento de atualização mudar;
- o guia da integração afetada.

Sem isso, a IA do aluno não tem como orientá-lo.

## Atualizar um fork personalizado

Quando o aluno tem um fork com mudanças próprias (layout, cores, textos, logo, telas) e pede para atualizar, o objetivo é **trazer o código novo sem perder nada dele**. Siga esta ordem e não pule a confirmação.

0. **Se existir `docs/PERSONALIZACAO.md`, leia antes** e preserve tudo o que está listado nele.
1. **Leia antes de mexer.** Confirme o repositório do aluno (`origin`, o fork) e adicione o oficial como `upstream` (`https://github.com/samoskito/nod-rastrackdash-wpp.git`). Busque os dois (`git fetch origin upstream`).
2. **Mostre ao aluno, em português simples, duas listas:**
   - o que **ele** personalizou: os commits e arquivos do fork que não existem na `upstream/main` (`git log upstream/main..origin/main`, `git diff --stat upstream/main...origin/main`);
   - o que a **versão nova** traz: as notas do `CHANGELOG.md` e de `docs/releases/` desde a versão instalada, incluindo migrations e variáveis novas.

   Avise quais arquivos foram mexidos pelos dois lados (provável conflito). Peça a confirmação antes de seguir.
3. **Proteja.** Crie e envie uma branch de cópia no fork antes de qualquer merge (`backup/antes-da-atualizacao`, ou com a data). Lembre o aluno do backup do PostgreSQL.
4. **Junte com merge, nunca com rebase.** Numa branch de trabalho (`atualizacao/<versao>`), faça `git merge upstream/main`. Nunca use `git push --force`, `git reset --hard` na `main` do fork, nem o "Discard commits" do GitHub.
5. **Resolva os conflitos preservando os dois lados:**
   - **Visual e textos do aluno** (CSS, cores, logos, textos de tela, componentes que ele mudou): mantenha a versão do aluno e aplique por cima a mudança funcional nova da upstream no mesmo arquivo (ex.: um botão novo entra com o estilo do aluno).
   - **Lógica, API, schemas compartilhados, parsers, licença, auth e o que `docs/CUSTOMIZATION.md` marca como PALMUP-CORE:** fique com a upstream. Se o aluno mexeu nisso, mostre o que vai ser substituído e peça confirmação.
   - **Migrations** (`apps/api/prisma/migrations`): sempre as da upstream, inteiras. Nunca edite, renomeie nem apague migration.
   - **`pnpm-lock.yaml`:** fique com o da upstream e rode `pnpm install` para regenerar.
   - **Rodapé `RastrackDash · powered by PalmUP`:** precisa continuar existindo depois do merge.
   - Na dúvida sobre um trecho, pare e pergunte ao aluno, mostrando as duas versões.
6. **Confira antes de enviar:** `pnpm install`, build do pacote compartilhado (`pnpm --filter "./packages/shared" build`), typecheck da API e do web, e os testes que o projeto já tem. Se algo falhar por causa do merge, corrija mantendo as regras acima; não desligue testes.
7. **Envie para o fork** com um PR da branch de trabalho para a `main` do fork, ou com push normal (sem force) depois da confirmação do aluno. Depois siga `docs/setup/update.md` a partir do Passo 2 (variáveis novas, redeploy da API, deploy do web, verificação).
8. **Avise sobre o selo de versão:** com commits próprios, o painel mostra "desconhecido". Isso é esperado.
9. **Se algo quebrar depois do deploy:** volte o deploy para a branch de cópia e consulte a seção de recuperação das notas da versão. Não reinstale.

O aluno pode pedir com o prompt pronto de `docs/setup/update.md` (seção "Fork com personalizações").

## Personalizar o visual de um fork

Quando o aluno pedir para mudar cores, tema (claro ou escuro), fonte, logo ou favicon do **fork dele**, mexa **somente** nestes quatro lugares. Assim o "Sync fork" do GitHub nunca dá conflito:

1. `apps/web/src/styles/custom-theme.css`: redefina tokens `:root` (`--accent-rgb`, `--mint`, `--ink`, `--font-body` etc.), ative o tema claro com `@import "./themes/light.css";` no topo e declare `@font-face` de fonte própria (arquivos em `apps/web/public/brand/fonts/`).
2. `apps/web/public/brand/`: `logo.svg` e `favicon.svg` (sempre com esses nomes).
3. Variáveis `BRAND_*` na Vercel (`BRAND_LOGO_URL=/brand/logo.svg`, `BRAND_FAVICON_URL=/brand/favicon.svg`): só depois que os arquivos estiverem na `main` do fork.
4. `docs/PERSONALIZACAO.md`: registre tudo o que foi feito (modelo em `docs/CUSTOMIZATION.md`).

**Nunca edite** os CSS do repositório (`globals.css`, `layout-system.css`, `glass.css`, `crm.css`, `density-*.css`, `public-report.css`) nem remova o rodapé `RastrackDash · powered by PalmUP`. Detalhes e a lista de tokens: `docs/CUSTOMIZATION.md`, seção "Tema visual do fork".

## Prompt de partida (aluno cola na IA)

O prompt oficial e completo — com as perguntas obrigatórias antes de qualquer comando, as regras de segredo e o checklist final — vive em [`docs/AI_ONBOARDING_PROMPT.pt-BR.md`](AI_ONBOARDING_PROMPT.pt-BR.md). Use-o como a fonte da verdade; não crie uma versão resumida divergente. Ordem operacional resumida: ambiente → banco/Redis → migrations → `LICENSE_*` → primeiro admin → primeiro workspace → Meta manual → WhatsApp → marca opcional → deploy → verificação pós-deploy.

## Stack atual

- `apps/web` Next.js
- `apps/api` NestJS + Prisma + PostgreSQL + Redis + BullMQ
- `packages/shared` contratos Zod
- Deploy aluno: Vercel (web) + VPS/Dokploy (api/db/redis)
