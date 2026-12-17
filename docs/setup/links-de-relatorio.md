# Links de relatório

O link de relatório é um endereço público, **só de leitura**, para o seu cliente acompanhar os resultados sem ter login no painel. Ele mostra a **Visão geral**, os **Relatórios** (campanhas, conjuntos e anúncios) e a lista de **Leads**, do cliente (workspace) em que você criou o link.

O que o cliente **não** vê nem faz pelo link: editar orçamento, pausar ou ativar campanha, sincronizar a Meta, exportar planilha, mudar configurações, abrir Integrações, Conversões, CRM ou o detalhe de um lead.

Só o dono e os administradores do workspace criam e revogam links.

## Criar um link

1. Abra **Configurações → Links de relatório**.
2. Preencha:
   - **Nome**: só para você se organizar (ex.: "Cliente Alfa").
   - **Válido até** (opcional): depois dessa data o link para de abrir. Sem data, vale até você revogar.
   - **Senha** (opcional, mínimo de 4 caracteres e no máximo 72 bytes; letras com acento ocupam mais de um byte): se você definir, quem abrir o link precisa digitar a senha.
   - **Dias máximos para trás**: até quantos dias antes de hoje o cliente consegue olhar (padrão 90, máximo 365). O cliente não consegue escolher um período mais antigo que esse.
   - **Contato do lead**: **Mascarado** (padrão) ou **Completo**.
3. Clique em **Criar link** e **copie o endereço na hora**. Ele aparece **uma única vez**: o sistema guarda só uma impressão digital dele, não consegue mostrar de novo. Se perder, revogue e crie outro.

## Contato mascarado ou completo

- **Mascarado**: o telefone e o e-mail do lead aparecem com parte escondida (ex.: `+55 11 9••••-•321`). O nome continua visível, e a busca na lista de Leads vale **só para o nome**.
- **Completo**: telefone e e-mail aparecem inteiros e a busca acha por nome ou telefone. Use só com quem você confia, porque são dados pessoais dos seus leads.

## Senha

Com senha, quem abre o link vê primeiro uma tela pedindo a senha. Depois de digitar, o acesso vale por **12 horas** e depois a senha é pedida de novo. Há um limite de tentativas por minuto contra chute de senha.

A senha não fica guardada em cookie: o acesso liberado vai no próprio endereço (`?k=...`). Por isso o link com senha também funciona dentro de iframe e com os cookies de terceiros bloqueados. Quem copia o endereço **depois de liberado** repassa o acesso por até 12 horas; para compartilhar, copie sempre o endereço original da criação.

## Revogar

Em **Configurações → Links de relatório**, clique em **Revogar** na linha do link. Quem tem o endereço perde o acesso na hora. O link continua na lista como "Revogado" (para você saber que existiu) e não volta a funcionar. Um link vencido também aparece como "Expirado".

## Colocar o relatório dentro do GoHighLevel (iframe)

O link abre dentro de iframe, em qualquer site ou no GoHighLevel. Os endereços `/r/...` aceitam ser exibidos em qualquer página; o resto do painel continua com as proteções de sempre.

Exemplo no GoHighLevel (os nomes dos menus mudam de tempos em tempos):

1. Crie o link no RastrackDash e copie o endereço.
2. No GoHighLevel, abra o item de menu personalizado da subconta (**Configurações → Itens de menu personalizados**, ou um elemento de código/iframe numa página ou funil).
3. Cole o endereço do relatório como destino e escolha abrir **dentro do GoHighLevel (iframe)**.
4. Abra o item no GoHighLevel e confira que o relatório aparece. Com senha, digite uma vez e siga.

Se o relatório ficar em branco dentro do iframe, abra o endereço direto no navegador: se abrir, o problema é a configuração do menu; se não abrir, confira se o link não foi revogado ou não venceu.

## Variável opcional: `PUBLIC_REPORT_PROXY_SECRET`

Sem ela tudo funciona. Ela serve para o limite de acessos por minuto valer **por visitante** em vez de só por link:

- Sem a variável, a API limita os acessos de cada link (um visitante muito ativo pode "gastar" o limite dos outros).
- Com a variável, o painel (web) repassa para a API o IP do visitante, e a API limita cada visitante separadamente.

Para ligar, crie um texto longo e aleatório (como os outros segredos do projeto, veja [`environment.md`](environment.md)) e coloque o **mesmo valor** nos dois lugares: no `.env` da **API** e nas variáveis do **web** (Vercel). Se os valores forem diferentes, a API ignora o IP e volta a limitar só por link.

## Privacidade

- O endereço do link é o segredo: trate como uma senha e envie só para quem deve ver.
- A página do link pede aos navegadores para **não indexar**, **não guardar cache** e **não enviar o endereço como origem** ao abrir outros sites.
- A marca do painel (nome, logo e cor `BRAND_*`) aparece no relatório; o rodapé `RastrackDash · powered by PalmUP` continua fixo.
