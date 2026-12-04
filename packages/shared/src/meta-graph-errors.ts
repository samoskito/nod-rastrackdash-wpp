import { z } from "zod";

/**
 * Erro real da Meta (Graph API) guardado na conta de anúncios, na BM e no
 * log de integração. Nunca contém token, segredo ou a URL com query string:
 * só o caminho da chamada (ex.: /act_123/insights) e o nome da etapa.
 */

export const metaGraphCallStepSchema = z.enum([
  "token",
  "business",
  "account",
  "campaigns",
  "adsets",
  "ads",
  "insights",
  "report_run",
  "creatives",
  "destination",
  "other",
]);

export const metaGraphErrorKindSchema = z.enum([
  "credential",
  "account",
  "rate_limited",
  "transient",
  "no_access",
  "other",
]);

export const metaGraphErrorDetailSchema = z.object({
  kind: metaGraphErrorKindSchema,
  code: z.number().int().nullable(),
  subcode: z.number().int().nullable(),
  type: z.string().max(80).nullable(),
  httpStatus: z.number().int().nullable(),
  /** Mensagem técnica da Meta (inglês), sem token. */
  message: z.string().max(500).nullable(),
  userTitle: z.string().max(200).nullable(),
  userMessage: z.string().max(1000).nullable(),
  fbtraceId: z.string().max(64).nullable(),
  step: metaGraphCallStepSchema.nullable(),
  /** Caminho da chamada, sem versão, query string ou token. */
  endpoint: z.string().max(200).nullable(),
  occurredAt: z.string().datetime(),
});

export type MetaGraphCallStep = z.infer<typeof metaGraphCallStepSchema>;
export type MetaGraphErrorKind = z.infer<typeof metaGraphErrorKindSchema>;
export type MetaGraphErrorDetailDto = z.infer<
  typeof metaGraphErrorDetailSchema
>;

export type MetaGraphErrorExplanation = {
  /** Rótulo curto para o selo (ex.: "Sem permissão"). */
  label: string;
  /** O que aconteceu, em pt-BR, para o dono da conta. */
  message: string;
  /** O que fazer. */
  action: string;
  /** true quando só uma nova conexão (login) resolve. */
  reconnect: boolean;
};

export const metaGraphStepLabels: Record<MetaGraphCallStep, string> = {
  token: "Validação do acesso",
  business: "Leitura da BM",
  account: "Leitura da conta de anúncios",
  campaigns: "Campanhas",
  adsets: "Conjuntos de anúncios",
  ads: "Anúncios",
  insights: "Métricas (Insights)",
  report_run: "Relatório assíncrono",
  creatives: "Criativos",
  destination: "Pixel e Página",
  other: "Outra chamada",
};

const RECONNECT_ACTION =
  "Clique em Reconectar e entre com o mesmo usuário do Facebook que conectou antes.";

/** Mensagens do erro 190 (token inválido) por subcódigo. */
const TOKEN_SUBCODE_EXPLANATIONS: Record<number, MetaGraphErrorExplanation> = {
  458: {
    label: "App removido",
    message:
      "O usuário do Facebook removeu o RastrackDash das integrações dele, e a Meta cancelou o acesso.",
    action:
      "Clique em Reconectar e autorize o RastrackDash de novo com esse usuário.",
    reconnect: true,
  },
  460: {
    label: "Senha trocada",
    message:
      "A senha do Facebook foi trocada, e a Meta cancelou o acesso que existia.",
    action: RECONNECT_ACTION,
    reconnect: true,
  },
  463: {
    label: "Acesso expirado",
    message: "O acesso do Facebook expirou.",
    action: RECONNECT_ACTION,
    reconnect: true,
  },
  464: {
    label: "Usuário não confirmado",
    message:
      "A conta do Facebook usada na conexão ainda não foi confirmada (e-mail ou telefone).",
    action: "Confirme a conta no Facebook e depois clique em Reconectar.",
    reconnect: true,
  },
  467: {
    label: "Acesso expirado",
    message:
      "O acesso do Facebook não vale mais (a pessoa saiu da conta ou a sessão foi encerrada).",
    action: RECONNECT_ACTION,
    reconnect: true,
  },
  492: {
    label: "Sessão inválida",
    message:
      "A Meta encerrou a sessão deste login. Isso acontece quando o usuário perde o papel na BM ou na Página.",
    action:
      "Confirme que o usuário ainda tem acesso à BM e clique em Reconectar.",
    reconnect: true,
  },
};

const RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 613]);

function isRateLimit(code: number | null): boolean {
  return (
    code !== null &&
    (RATE_LIMIT_CODES.has(code) || (code >= 80000 && code <= 80014))
  );
}

/** Texto que a Meta escreveu para o usuário (título + mensagem), se veio. */
export function metaGraphUserText(
  detail: Partial<Pick<MetaGraphErrorDetailDto, "userTitle" | "userMessage">>,
): string | null {
  const title = detail.userTitle?.trim() || null;
  const message = detail.userMessage?.trim() || null;

  if (title && message) {
    return /[.!?]$/.test(title)
      ? `${title} ${message}`
      : `${title}: ${message}`;
  }

  return title ?? message;
}

const DISABLED_ACCOUNT_PATTERN =
  /disabled|desativad|desabilitad|account_status/i;

/** Conta de anúncios desativada/desabilitada pela Meta (pelo texto do erro). */
export function isMetaDisabledAccountError(
  detail: Partial<
    Pick<MetaGraphErrorDetailDto, "message" | "userTitle" | "userMessage">
  >,
): boolean {
  return [detail.message, detail.userTitle, detail.userMessage].some(
    (text) => typeof text === "string" && DISABLED_ACCOUNT_PATTERN.test(text),
  );
}

type MetaGraphErrorExplainInput = Pick<
  MetaGraphErrorDetailDto,
  "kind" | "code" | "subcode" | "httpStatus"
> &
  Partial<
    Pick<MetaGraphErrorDetailDto, "message" | "userTitle" | "userMessage">
  >;

/**
 * Texto em pt-BR para o dono da conta, a partir do erro real da Meta.
 * Quando a Meta manda error_user_title/error_user_msg, a mensagem principal é
 * a da Meta; o rótulo e a ação continuam os nossos. O texto genérico só
 * aparece quando a Meta não mandou mensagem para o usuário.
 */
export function explainMetaGraphError(
  detail: MetaGraphErrorExplainInput,
): MetaGraphErrorExplanation {
  const explanation = genericMetaGraphExplanation(detail);
  const userText = metaGraphUserText(detail);

  return userText ? { ...explanation, message: userText } : explanation;
}

function genericMetaGraphExplanation(
  detail: MetaGraphErrorExplainInput,
): MetaGraphErrorExplanation {
  const { kind, code, subcode, httpStatus } = detail;

  if (kind === "no_access") {
    return {
      label: "Sem acesso",
      message:
        "O usuário do Facebook conectado agora não tem acesso a esta conta de anúncios.",
      action:
        "Reconecte com quem tem acesso ou peça ao dono da conta para dar acesso a esse usuário no Gerenciador de Negócios.",
      reconnect: true,
    };
  }

  if (kind === "rate_limited" || isRateLimit(code)) {
    return {
      label: "Limite da Meta",
      message: "A Meta pediu uma pausa por excesso de consultas.",
      action: "Não precisa fazer nada: a sincronização volta sozinha.",
      reconnect: false,
    };
  }

  if (code === 190 || code === 102 || kind === "credential") {
    const bySubcode =
      subcode !== null ? TOKEN_SUBCODE_EXPLANATIONS[subcode] : undefined;

    return (
      bySubcode ?? {
        label: "Reconectar",
        message: "A Meta invalidou o acesso deste login.",
        action: RECONNECT_ACTION,
        reconnect: true,
      }
    );
  }

  // Sem subcódigo público e estável para isso: a Meta descreve no texto
  // ("disabled", account_status) ou, em pt-BR, no error_user_title/msg.
  if (isMetaDisabledAccountError(detail)) {
    return {
      label: "Conta desativada",
      message: "A Meta desativou esta conta de anúncios.",
      action:
        "Resolva no Gerenciador de Anúncios (Qualidade da conta); depois clique em Testar.",
      reconnect: false,
    };
  }

  if (
    kind === "account" ||
    code === 10 ||
    (code !== null && code >= 200 && code <= 299)
  ) {
    return {
      label: "Sem permissão",
      message:
        "O usuário conectado não tem permissão para ler esta conta de anúncios (ou ela saiu da BM).",
      action:
        "No Gerenciador de Negócios, atribua esse usuário à conta com acesso a relatórios e clique em Testar.",
      reconnect: false,
    };
  }

  if (
    kind === "transient" ||
    code === 1 ||
    code === 2 ||
    (httpStatus !== null && httpStatus >= 500)
  ) {
    return {
      label: "Instabilidade",
      message: "A Meta ficou instável durante a consulta.",
      action: "Não precisa fazer nada: tentamos de novo automaticamente.",
      reconnect: false,
    };
  }

  if (code === 100) {
    return {
      label: "Consulta recusada",
      message: "A Meta recusou um dado da consulta desta conta.",
      action:
        "Tente sincronizar de novo. Se continuar, envie ao suporte o código abaixo.",
      reconnect: false,
    };
  }

  return {
    label: "Erro da Meta",
    message: "A Meta recusou a sincronização desta conta.",
    action:
      "Tente sincronizar de novo. Se continuar, envie ao suporte o código abaixo.",
    reconnect: false,
  };
}

/** "190 / 463" ou "100" (ou null sem código). */
export function metaGraphErrorCodeLabel(
  detail: Pick<MetaGraphErrorDetailDto, "code" | "subcode">,
): string | null {
  if (detail.code === null) {
    return null;
  }

  return detail.subcode !== null
    ? `${detail.code} / ${detail.subcode}`
    : String(detail.code);
}

/** Lê um detalhe salvo (JSON do banco); null quando inválido. */
export function parseMetaGraphErrorDetail(
  value: unknown,
): MetaGraphErrorDetailDto | null {
  const parsed = metaGraphErrorDetailSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}

/** Aviso de vencimento do acesso aos dados (data_access_expires_at). */
export const META_DATA_ACCESS_WARNING_DAYS = 7;

export function metaDataAccessDaysLeft(
  dataAccessExpiresAt: string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!dataAccessExpiresAt) {
    return null;
  }

  const expiresAt = Date.parse(dataAccessExpiresAt);

  if (!Number.isFinite(expiresAt)) {
    return null;
  }

  return Math.ceil((expiresAt - now.getTime()) / 86_400_000);
}
