# Stevo — WhatsApp pela URL do servidor e API Key

A Stevo é um provedor de WhatsApp não oficial (derivado do Evolution GO). Com esta integração, o lead que chega pelo anúncio (clique para o WhatsApp) aparece em **Leads** e no **CRM**, e a frase gatilho enviada pela equipe e as etiquetas do WhatsApp viram conversões pelas regras de **Conversões**, como na Uazapi.

A conexão é feita com a URL do servidor e a API Key da instância.

## 1. Pegue os dados na Stevo

No painel da Stevo, abra a instância do número:

- **URL do servidor**: o endereço do seu servidor, por exemplo `https://suaempresa.stevo.chat`.
- **API Key**: a chave da instância.

A instância precisa estar conectada ao WhatsApp. Se estiver desconectada, a plataforma avisa e não cria a conexão.

## 2. Conecte na plataforma

1. Abra **Integrações**, aba **WhatsApp**, e clique no card **Stevo**.
2. Informe a **URL do servidor** e a **API Key**. O nome da conexão é opcional: se ficar vazio, usamos o nome do perfil do WhatsApp.
3. Clique em **Validar e conectar**. A plataforma confere com a Stevo e mostra o número e o nome conectados.

A API Key fica guardada com criptografia e não volta a aparecer. Para trocar, remova a conexão e conecte de novo.

## 3. Cole a URL do webhook na Stevo

Logo depois de conectar, aparece a **URL do webhook** com o botão **Copiar URL**. Ela só é mostrada uma vez (se perder, abra a conexão e use **Gerar nova URL**).

1. Na Stevo, abra **Webhooks** da instância.
2. Cole a URL.
3. Marque **Mensagens** e **Etiquetas**.
4. Salve.

## 4. Mande um lead de teste pelo anúncio

Toda conexão Stevo começa **Em observação**: nada é enviado à Meta nem ao Google até você ativar.

1. Clique no anúncio (clique para o WhatsApp) e mande uma mensagem para o número.
2. Abra a conexão e confira em **Eventos recebidos**:
   - o **lead** de anúncio foi reconhecido (ele também aparece em **Leads** e no **CRM**, com o selo **Em observação**);
   - a **frase** gatilho, enviada pela equipe, apareceu (se você usa regra de frase);
   - a **etiqueta** aplicada na conversa apareceu (se você usa regra de etiqueta).

Em cada evento, **Ver dados recebidos** mostra o que a Stevo enviou (chaves e tokens ficam ocultos) e **Apagar** apaga os dados guardados, depois de confirmar. Um lead de teste pode ser apagado em **Leads**.

## 5. Ative o envio

1. Na própria conexão, abra o número e confira o **Roteamento Meta**: precisa haver ao menos uma rota salva (a BM do cliente). Sem rota, o painel avisa e não ativa.
2. O dono ou admin clica em **Ativar envio**. Um clique ativa a conexão e o número.
3. Faça um teste com um **lead novo** (novo clique no anúncio). Quem entrou durante a observação continua marcado **Em observação** e não é enviado depois, mesmo que receba a frase ou a etiqueta.

Criar ou editar uma regra em **Conversões** nunca ativa a Stevo sozinha.

## O que a plataforma lê

- **Mensagens recebidas**: com anúncio (CTWA), o lead entra atribuído ao anúncio. O anúncio é lido em qualquer tipo de mensagem (texto, imagem, vídeo...). Vale o primeiro anúncio de cada contato.
- **Mensagens enviadas pela equipe**: usadas na regra de **frase gatilho** (ex.: "Pagamento confirmado").
- **Etiquetas**: aplicar uma etiqueta na conversa dispara a regra por etiqueta; remover não dispara.
- **Grupos** são ignorados.
- As retentativas da Stevo não duplicam eventos.

Só lead pago entra nas conversões: conversa sem anúncio não vira conversão para a Meta.

## Para quem opera a instalação

- As migrations são aditivas e rodam na atualização da API.
- Variável opcional na API: `STEVO_ALLOWED_HOST_SUFFIXES` (domínios aceitos para a URL do servidor, separados por vírgula; padrão `.stevo.chat`). Só servidores HTTPS nesses domínios são aceitos.
- A API Key é criptografada com a mesma chave dos payloads de webhook (`INBOUND_WEBHOOK_ENCRYPTION_KEY`).
- O leitor `inbound_parser_stevo_v1` já vem certificado pela migration.
- O formato dos eventos de etiqueta ainda não foi conferido com um exemplo real. Confira o primeiro em **Eventos recebidos** antes de ativar o envio.
