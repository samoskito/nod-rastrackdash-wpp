# CUSTOMIZATION.md

O que o aluno pode personalizar sem quebrar updates (`upstream` + tags).

Para atualizar um fork com personalizações no código sem perder nada, siga [`setup/update.md` → Fork com personalizações](setup/update.md#fork-com-personalizações-layout-cores-textos-logo).

## Seguro editar / configurar

- Nome da agencia, logo, favicon, cor primaria (whitelabel)
- Textos de UI nao marcados como core
- `.env` / secrets **do aluno** (SMTP BYO, Uazapi/WAHA/Z-API BYO, Meta System User do cliente)
- Docs locais de operacao do aluno

## Nao editar (PALMUP-CORE)

- Client de licenca / guards de soft-lock
- Assinatura e verificacao de cache de licenca
- Nucleo de auth multi-tenant, migrations core
- Integracoes core e parsers inbound (a menos que esteja adicionando provider novo no ponto de extensao documentado)
- Footer residual `RastrackDash · powered by PalmUP`

Se precisar customizar core, voce assume o custo de merge em updates futuros.

## Whitelabel (F6.2)

O aluno personaliza a marca via env, sem editar codigo (a URL pode ser um
endereco externo ou, no fork, `/brand/logo.svg`; veja "Tema visual do fork"):

```
BRAND_NAME=Minha Agencia
BRAND_LOGO_URL=https://cdn.example.com/logo.svg
BRAND_FAVICON_URL=https://cdn.example.com/favicon.svg
BRAND_PRIMARY_COLOR=#0F766E
```

- Lido por `apps/web/src/lib/brand.ts` (`getBrandConfig()`), server-side. Vars
  ausentes/invalidas caem em default seguro (`RastrackDash`, cor
  `#0F766E`) — nunca lanca excecao.
- `BRAND_NAME` define titulo, sidebar/login e o texto do rodape.
  `BRAND_LOGO_URL`/`BRAND_FAVICON_URL` sao opcionais; sem eles usa a marca
  padrao/`favicon.svg`. `BRAND_PRIMARY_COLOR` precisa ser hex valido
  (`#rgb` ou `#rrggbb`) ou e ignorado.
- **Regra fixa**: o rodape residual `RastrackDash · powered by PalmUP` (ou
  `{BRAND_NAME} · RastrackDash · powered by PalmUP` quando `BRAND_NAME` esta
  definido) aparece sempre no shell do produto, no login e no backoffice
  (`apps/web/src/components/brand-footer.tsx`). Nao existe env, flag ou prop
  para esconde-lo — nao adicione uma.

## Tema visual do fork (cores, fonte, claro ou escuro)

O fork personaliza o visual em **quatro lugares, e só neles**. Assim o botão **Sync fork** do GitHub nunca dá conflito: o repositório oficial não toca em nenhum destes arquivos depois desta versão, e o fork não edita nenhum dos outros CSS.

| O que | Onde | Conflito no Sync fork? |
|---|---|---|
| Nome, logo, favicon e cor principal | Variáveis `BRAND_*` na Vercel | Nunca (não é código) |
| Logo e favicon (os arquivos) | `apps/web/public/brand/logo.svg` e `apps/web/public/brand/favicon.svg` | Nunca (pasta só do fork) |
| Cores, tema claro, fonte | `apps/web/src/styles/custom-theme.css` | Nunca (arquivo só do fork) |
| Registro do que foi personalizado | `docs/PERSONALIZACAO.md` | Nunca (arquivo só do fork) |

**Nunca edite** `globals.css`, `layout-system.css`, `glass.css`, `crm.css`, `density-*.css` nem `public-report.css`: o repositório oficial muda esses arquivos a cada versão e aí o conflito volta. Se algo do visual não puder ser mudado pelo `custom-theme.css`, avise o time oficial em vez de editar esses arquivos.

### Vercel → Settings → Environment Variables

| Variável | Valor para qualquer fork | Para que serve |
|---|---|---|
| `BRAND_NAME` | O nome da agência (ex.: `Minha Agência`) | Título, sidebar, login e rodapé |
| `BRAND_LOGO_URL` | `/brand/logo.svg` | O símbolo da sidebar e do login |
| `BRAND_FAVICON_URL` | `/brand/favicon.svg` | O ícone da aba do navegador |
| `BRAND_PRIMARY_COLOR` | Cor em hex (ex.: `#2563EB`) | Destaque e botões principais |

- Os nomes dos arquivos são **sempre os mesmos em todo fork**: `logo.svg` e `favicon.svg`, dentro de `apps/web/public/brand/`. Por isso `BRAND_LOGO_URL=/brand/logo.svg` e `BRAND_FAVICON_URL=/brand/favicon.svg` valem para qualquer aluno.
- Esse caminho é o **endereço dentro do próprio painel** (por exemplo, `https://painel.dominio.com/brand/logo.svg`), e não uma pasta do computador. Não escreva `C:\...` nem `apps/web/public/...`.
- **As variáveis só entram depois que os arquivos estiverem na `main` do fork** e o deploy da Vercel terminar. Se você pôr a variável antes, o logo aparece quebrado. Ordem certa: 1) coloque os arquivos em `apps/web/public/brand/` e envie para a `main`; 2) espere o deploy; 3) cadastre as variáveis e faça o redeploy.
- Mudou uma variável na Vercel? Faça um redeploy para valer.
- O rodapé `RastrackDash · powered by PalmUP` continua sempre visível. Não existe opção para escondê-lo.

### `custom-theme.css` (cores, tema claro e fonte)

O arquivo `apps/web/src/styles/custom-theme.css` nasce só com um comentário e é carregado **por último**, depois de todos os outros estilos. Tudo o que o painel pinta vem de tokens declarados em `:root` (bloco "Camada de tema" do começo de `globals.css`), então basta redefinir o token:

```css
/* apps/web/src/styles/custom-theme.css */
@import "./themes/light.css";   /* opcional: tema claro pronto. @import vai no topo do arquivo. */

:root {
  /* Cor de destaque: três números RGB separados por espaço. Azul de exemplo. */
  --accent-rgb: 37 99 235;
  --accent-strong-rgb: 29 78 216;
}
```

Principais tokens (os canais `*-rgb` são usados como `rgb(var(--accent-rgb) / 0.3)`):

| Token | O que muda |
|---|---|
| `--accent-rgb`, `--accent-strong-rgb` | Cor de destaque (bordas, brilhos, realces) |
| `--mint`, `--mint-strong` | Cor de destaque sólida (textos, ícones, botões) |
| `--graphite-950` ... `--graphite-600` | Fundos da página e das camadas |
| `--surface`, `--surface-2`, `--surface-3` | Cartões e painéis |
| `--ink`, `--ink-soft`, `--ink-muted` | Texto principal, secundário e apagado |
| `--veil-rgb` | Véus de realce sobre o fundo (branco no escuro, escuro no claro) |
| `--shadow-rgb`, `--shadow` | Sombras |
| `--danger-rgb`, `--warning-rgb`, `--info-rgb` | Vermelho, amarelo e azul de alertas |
| `--font-display`, `--font-body` | Fontes de títulos e de texto |

**Tema claro.** Ponha `@import "./themes/light.css";` na primeira linha do `custom-theme.css`. O arquivo `apps/web/src/styles/themes/light.css` já vem pronto (fundo claro, cartões brancos, texto escuro, botões e destaque na cor de `BRAND_PRIMARY_COLOR`). O texto principal e o secundário passam do contraste AA (WCAG, 4,5:1). Se a sua cor principal não for o verde-azulado padrão `#0F766E`, defina também `--accent-rgb` e `--accent-strong-rgb` depois do `@import`.

**Fonte própria.** Coloque os arquivos em `apps/web/public/brand/fonts/` e declare no `custom-theme.css`:

```css
@font-face {
  font-family: "Fonte da Agencia";
  src: url("/brand/fonts/minha-fonte.woff2") format("woff2");
  font-weight: 100 900;
  font-display: swap;
}
:root {
  --font-display: "Fonte da Agencia", "Segoe UI", sans-serif;
  --font-body: "Fonte da Agencia", "Segoe UI", sans-serif;
}
```

### `docs/PERSONALIZACAO.md` (o registro do fork)

O fork registra aqui tudo o que personalizou. A IA lê este arquivo **antes** de qualquer atualização e preserva o que estiver listado. Modelo:

```md
# Personalização deste fork

## Marca (Vercel)
- BRAND_NAME=...
- BRAND_LOGO_URL=/brand/logo.svg
- BRAND_FAVICON_URL=/brand/favicon.svg
- BRAND_PRIMARY_COLOR=#...

## Arquivos do fork
- apps/web/public/brand/logo.svg, favicon.svg (e fonts/, se houver)
- apps/web/src/styles/custom-theme.css (tema claro: sim/não; cores: ...; fonte: ...)

## Fora desse padrão (evitar; cada item pode dar conflito)
- (nada)
```

### Atualizar sem conflito

Com esse modelo (só `custom-theme.css`, `public/brand/`, as variáveis `BRAND_*` e o `PERSONALIZACAO.md`), o **Sync fork** do GitHub funciona direto: clique em **Update branch** e pronto. **Nunca clique em "Discard commits"**: esse botão apaga as suas personalizações. Se o GitHub mostrar conflito, pare e peça ajuda à IA (veja [`setup/update.md`](setup/update.md#fork-com-personalizações-layout-cores-textos-logo)).

## Backoffice (edicao aluno) — F6.1

- Assinaturas/cobranca PalmUP e a area "Operacoes internas" (financeiro,
  saude multi-tenant, CAPI, jobs) foram removidas da navegacao do
  backoffice — sao ferramentas internas da equipe PalmUP, sem uso para o
  aluno.
- A aba **Licenca** (`/backoffice/license`) e somente leitura: mostra
  `status`, `usable`, `softLock`, `hardLock`, tipo de licenca (`interval`),
  `expiresAt`, `validUntil`, `source` e, quando a escrita esta bloqueada,
  `locked`/`lockReason` vindos de `GET /license-client/status` — com as
  instrucoes de ativacao. Nunca exibe `LICENSE_KEY`, identidade de conta ou
  tokens.
- O link de ativacao para o dono do cliente
  (`clientOwnerActivationLinkResultSchema`) so existe hoje como contrato em
  `@wpptrack/shared`; o endpoint que o implementava foi removido na
  sanitizacao do template publico. Fica **deferido** — nao foi reconstruido
  aqui para evitar recriar a stack de administracao multi-tenant da
  PalmUP fora de escopo (ver `.claude-task-f6-1-backoffice.md`).
