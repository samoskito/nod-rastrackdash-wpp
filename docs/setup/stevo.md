# Stevo — WhatsApp pelo Servidor e API Key da instância

A Stevo é um provedor de WhatsApp não oficial (derivado do Evolution GO). Com esta integração, o lead que chega pelo anúncio (clique para o WhatsApp) aparece em **Leads** e no **CRM**, e a frase gatilho enviada pela equipe e as etiquetas do WhatsApp viram conversões pelas regras de **Conversões**, como na Uazapi.

A conexão é feita com o Servidor e a API Key da instância. Cada número (instância) tem os seus: para conectar dois números, faça duas conexões.

## 1. Pegue os dados na Stevo

No painel da Stevo, abra **Instâncias**, clique no número do cliente e, em **Visão geral**, vá até o card **Dados para integração**:

- **Servidor**: por exemplo `sm-exemplo.stevo.chat` (com ou sem `https://`). Não é `stevo.chat`.
- **API Key**: a chave desse número. Não use a chave geral da conta (menu **API e Webhooks**, começa com `stevo_sk_`).

Serve para instâncias do tipo **WhatsApp QR**. As de **API Oficial** não têm Servidor e não se conectam por aqui.

A instância precisa estar conectada ao WhatsApp. Se estiver desconectada, a plataforma avisa e não cria a conexão.

## 2. Conecte na plataforma

1. Abra **Integrações**, aba **WhatsApp**, e clique no card **Stevo**.
2. Informe o **Servidor** e a **API Key**. O nome da conexão é opcional: se ficar vazio, usamos o nome do perfil do WhatsApp.
3. Clique em **Validar e conectar**. A plataforma confere com a Stevo e mostra o número e o nome conectados.

A API Key fica guardada com criptografia e não volta a aparecer. Para trocar, remova a conexão e conecte de novo.

## 3. Cole a URL do webhook na Stevo

Logo depois de conectar, aparece a **URL do webhook** com o botão **Copiar URL**. Ela só é mostrada uma vez (se perder, abra a conexão e use **Gerar nova URL**).

1. Na Stevo, abra a instância → **Configurações** → **Webhook**.
2. Cole a URL.
3. Marque **MESSAGE**, **SEND_MESSAGE** e **LABEL**. Sem SEND_MESSAGE, a frase enviada pela própria Stevo (painel ou CRM) não chega; sem LABEL, as etiquetas não chegam.
4. Salve. A instância reconecta sozinha em cerca de 10 segundos.

Se a instância já usa um webhook para outro sistema, não troque o endereço sem combinar: ela aceita um só.

## 4. Valide com um lead do anúncio

A conexão já nasce ativa, e a Meta **não** precisa estar conectada para validar o telefone.

1. Clique no anúncio (clique para o WhatsApp) e mande uma mensagem para o número.
2. Abra a conexão e confira em **Eventos recebidos**:
   - o **lead** de anúncio foi reconhecido (ele também aparece em **Leads** e no **CRM**);
   - a **frase** gatilho, enviada pela equipe, apareceu (se você usa regra de frase);
   - a **etiqueta** aplicada na conversa apareceu (se você usa regra de etiqueta).

Em cada evento, **Ver dados recebidos** mostra o que a Stevo enviou (chaves e tokens ficam ocultos) e **Apagar** apaga os dados guardados, depois de confirmar.

## 5. Conecte a Meta

Sem a Meta conectada, o lead aparece com o selo **Não enviado à Meta** e pode ser apagado em **Leads**. Nem ele nem as conversões dele são enviados.

Depois de conectar a Meta do cliente (a BM dona do anúncio), faça um **clique novo no anúncio**: esse lead já é enviado.

Conexões criadas na versão 1.11.0 podem estar **Em observação**: abra a conexão e clique em **Ativar envio** uma vez.

## Aviso de conexão caída

A plataforma confere cada número da Stevo a cada 15 minutos. Depois de duas conferências seguidas com o número desconectado, a conexão mostra **Desconectado** em Integrações. O aviso some quando o número volta.

Para receber também no WhatsApp:

1. Na API, preencha `OPS_ALERT_STEVO_SERVER_URL` e `OPS_ALERT_STEVO_API_KEY` com o Servidor e a API Key de um número **seu**, que vai enviar os avisos, e reinicie a API. Não use o número do cliente: se ele cair, não consegue avisar. Quem já usa `OPS_ALERT_UAZAPI_*` não precisa mudar nada.
2. Em **Configurações → Alertas WhatsApp** de cada cliente, cadastre os telefones que recebem, deixe **Desconexão da instância WhatsApp** marcada e clique em **Salvar alertas**.

Uma API Key trocada ou o servidor da Stevo fora do ar não geram esse aviso. O evento `CONNECTION` do webhook não é necessário.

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
- O formato dos eventos de etiqueta segue a documentação da Stevo, mas ainda não foi conferido com um exemplo real. Confira o primeiro em **Eventos recebidos**.
