import { Inject, Injectable, Optional } from "@nestjs/common";
import { normalizePhoneIdentity } from "../../../common/phone/phone-identity";

/**
 * Stevo, API Alternativa / SM v2 (https://docs.stevo.chat). Cada instancia tem
 * o proprio servidor e a propria API Key (card "Dados para integracao" da
 * instancia). API Key no header `apikey`:
 *
 *   GET <serverUrl>/instance/profile  -> jid, number, profileName (400
 *                                        "Session not logged in" desconectada)
 *   GET <serverUrl>/label/list        -> etiquetas da instancia (id -> nome)
 *   POST <serverUrl>/send/text        -> texto {number, text}; usado so nos
 *                                        Alertas WhatsApp, pela instancia do
 *                                        ambiente da API, nunca a do cliente
 *
 * O host vem do cliente, entao so e aceito https num dominio permitido
 * (padrao `.stevo.chat`; STEVO_ALLOWED_HOST_SUFFIXES amplia), sem redirect,
 * com timeout e resposta limitada. A API Key so vai no header: nunca num log,
 * numa mensagem de erro ou num valor devolvido.
 */
export const STEVO_FETCH = Symbol("STEVO_FETCH");
export const STEVO_DEFAULT_HOST_SUFFIXES = [".stevo.chat"] as const;
export const STEVO_MAX_RESPONSE_BYTES = 1_000_000;
const TIMEOUT_MS = 8_000;

export type StevoProfile = {
  jid: string | null;
  number: string;
  profileName: string | null;
};

export type StevoLabel = { id: string; name: string };

export type StevoApiErrorCode =
  | "stevo_server_url_invalid"
  | "stevo_unauthorized"
  | "stevo_not_logged_in"
  | "stevo_transport"
  | "stevo_invalid_response";

export class StevoApiError extends Error {
  constructor(readonly code: StevoApiErrorCode) {
    super(code);
    this.name = "StevoApiError";
  }
}

/** Mensagem para a tela (portugues, sem detalhe tecnico nem segredo). */
export function stevoApiErrorMessage(code: StevoApiErrorCode): string {
  switch (code) {
    case "stevo_server_url_invalid":
      return "Servidor Stevo inválido. Copie o Servidor em Dados para integração, na instância (ex.: sm-exemplo.stevo.chat).";
    case "stevo_unauthorized":
      return "A Stevo recusou a API Key. Copie de novo a API Key da instância no painel da Stevo.";
    case "stevo_not_logged_in":
      return "A instância Stevo está desconectada do WhatsApp. Conecte o número no painel da Stevo e tente de novo.";
    case "stevo_invalid_response":
      return "A Stevo respondeu num formato inesperado. Confira se a URL é a do servidor da instância.";
    case "stevo_transport":
    default:
      return "Não foi possível falar com o servidor Stevo. Confira a URL e tente de novo.";
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, maximumLength = 255): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized && normalized.length <= maximumLength ? normalized : null;
}

function pick(source: Record<string, unknown> | null, keys: string[]) {
  if (!source) return null;
  for (const key of keys) {
    const value = text(source[key]);
    if (value) return value;
  }
  return null;
}

export function allowedStevoHostSuffixes(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const configured = (env.STEVO_ALLOWED_HOST_SUFFIXES ?? "")
    .split(",")
    .map((suffix) => suffix.trim().toLowerCase())
    .filter((suffix) => /^\.[a-z0-9.-]+\.[a-z]{2,}$/u.test(suffix));
  return [...new Set([...STEVO_DEFAULT_HOST_SUFFIXES, ...configured])];
}

/**
 * Origem canonica do servidor (https://host, sem caminho). Null quando a URL
 * nao e https, aponta para IP/localhost ou fica fora dos dominios permitidos.
 */
export function normalizeStevoServerUrl(
  value: unknown,
  suffixes: readonly string[] = STEVO_DEFAULT_HOST_SUFFIXES,
): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  const host = url.hostname.toLowerCase();
  // Plain DNS labels only: no IPv4/IPv6 literal, no trailing dot.
  if (
    !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/u.test(host)
  ) {
    return null;
  }
  if (!suffixes.some((suffix) => host.endsWith(suffix) && host !== suffix.slice(1))) {
    return null;
  }
  return `https://${host}`;
}

/** Numero da instancia: `number`, ou a parte do usuario do `jid`. */
export function readStevoProfile(body: unknown): StevoProfile | null {
  const root = record(body);
  const data = record(root?.data) ?? record(root?.profile) ?? root;
  const jid = pick(data, ["jid", "JID", "Jid", "wid", "id"]);
  const rawNumber =
    pick(data, ["number", "Number", "phone", "phoneNumber"]) ??
    (jid ? jid.split("@", 1)[0].split(":", 1)[0] : null);
  const number = rawNumber ? normalizePhoneIdentity(rawNumber) : undefined;
  if (!number) return null;
  return {
    jid,
    number,
    profileName: pick(data, [
      "profileName",
      "ProfileName",
      "pushName",
      "PushName",
      "name",
      "Name",
      "businessName",
    ]),
  };
}

/** Lista de etiquetas, tolerante ao envelope ({data: [...]}, [...] ...). */
export function readStevoLabels(body: unknown): StevoLabel[] {
  const root = record(body);
  const list = Array.isArray(body)
    ? body
    : Array.isArray(root?.data)
      ? root?.data
      : Array.isArray(root?.labels)
        ? root?.labels
        : Array.isArray(record(root?.data)?.labels)
          ? record(root?.data)?.labels
          : null;
  if (!Array.isArray(list)) return [];
  const labels: StevoLabel[] = [];
  for (const item of list) {
    const label = record(item);
    const id = pick(label, ["id", "ID", "Id", "labelId", "LabelID", "label_id"]);
    const name = pick(label, ["name", "Name", "label", "title"]);
    if (id && name) labels.push({ id, name });
  }
  return labels;
}

/**
 * Reads the body counting bytes as they arrive and stops (cancelling the
 * stream) as soon as the cap is passed: a huge response never sits in memory.
 */
async function readBoundedBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > STEVO_MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new StevoApiError("stevo_invalid_response");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > STEVO_MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new StevoApiError("stevo_invalid_response");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

@Injectable()
export class StevoApiAdapter {
  constructor(
    @Optional()
    @Inject(STEVO_FETCH)
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async getProfile(serverUrl: string, apiKey: string): Promise<StevoProfile> {
    const body = await this.get(serverUrl, "/instance/profile", apiKey);
    const profile = readStevoProfile(body);
    if (!profile) throw new StevoApiError("stevo_invalid_response");
    return profile;
  }

  async listLabels(serverUrl: string, apiKey: string): Promise<StevoLabel[]> {
    return readStevoLabels(await this.get(serverUrl, "/label/list", apiKey));
  }

  /** Operational alert only. Throws StevoApiError when it was not accepted. */
  async sendText(
    serverUrl: string,
    apiKey: string,
    number: string,
    message: string,
  ): Promise<void> {
    await this.request(serverUrl, "/send/text", apiKey, {
      number,
      text: message,
    });
  }

  private async get(
    serverUrl: string,
    path: string,
    apiKey: string,
  ): Promise<unknown> {
    const raw = await this.request(serverUrl, path, apiKey);
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new StevoApiError("stevo_invalid_response");
    }
  }

  private async request(
    serverUrl: string,
    path: string,
    apiKey: string,
    body?: Record<string, string>,
  ): Promise<string> {
    const origin = normalizeStevoServerUrl(serverUrl, allowedStevoHostSuffixes());
    if (!origin) throw new StevoApiError("stevo_server_url_invalid");
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, origin), {
        method: body ? "POST" : "GET",
        headers: {
          apikey: apiKey,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new StevoApiError("stevo_transport");
    }
    let raw: string;
    try {
      raw = await readBoundedBody(response);
    } catch (error) {
      if (error instanceof StevoApiError) throw error;
      throw new StevoApiError("stevo_transport");
    }
    if (response.status === 401 || response.status === 403) {
      throw new StevoApiError("stevo_unauthorized");
    }
    if (response.status === 400 && /not\s+logged\s+in/iu.test(raw)) {
      throw new StevoApiError("stevo_not_logged_in");
    }
    if (!response.ok) throw new StevoApiError("stevo_transport");
    return raw;
  }
}
