import {
  leadSourceLabel,
  type LeadListItemDto,
  type PublicReportLeadDto,
  type ReportLinkContactMode,
} from "@wpptrack/shared";

/**
 * Leads do link público. O mascaramento acontece aqui, na API: no modo
 * "masked" o navegador nunca recebe telefone nem e-mail inteiros.
 *
 * - Telefone: código do país, DDD e os 3 últimos dígitos
 *   (`+55 11 9••••-•321`); fora do Brasil, só os 3 últimos (`+•••••••••321`).
 * - E-mail (só em texto livre): 2 primeiras letras e o domínio (`jo•••@dominio.com`).
 * - Nome, etiquetas e campanha ficam, mas um telefone ou e-mail escrito
 *   dentro deles (contato salvo só com o número) é mascarado do mesmo jeito.
 */
const DOT = "•";

/** Dígitos de qualquer escrita (NFKC leva os de largura total a ASCII). */
const NON_DIGIT = /[^\p{Nd}]/gu;

export function maskReportLinkPhone(value: string): string {
  const normalized = value.normalize("NFKC");
  const hasPlus = normalized.trim().startsWith("+");
  const digits = Array.from(normalized.replace(NON_DIGIT, ""));

  if (digits.length < 6) {
    return DOT.repeat(4);
  }

  const last = digits.slice(-3).join("");
  const brazil =
    digits[0] === "5" &&
    digits[1] === "5" &&
    (digits.length === 12 || digits.length === 13);

  if (brazil) {
    const ddd = digits.slice(2, 4).join("");
    const subscriber = digits.slice(4);
    // Celular: o 9 inicial é igual para todos, não identifica ninguém.
    const lead = subscriber.length === 9 ? subscriber[0] : "";
    const hidden = subscriber.length - lead.length - 3;
    const masked = `${lead}${DOT.repeat(hidden)}${last}`;
    const split = masked.length - 4;

    return `+55 ${ddd} ${masked.slice(0, split)}-${masked.slice(split)}`;
  }

  return `${hasPlus ? "+" : ""}${DOT.repeat(digits.length - 3)}${last}`;
}

export function maskReportLinkEmail(raw: string): string {
  const value = raw.normalize("NFKC");
  const at = value.lastIndexOf("@");

  if (at <= 0) {
    return `${DOT.repeat(3)}`;
  }

  const local = Array.from(value.slice(0, at));
  const domain = value.slice(at + 1);
  const keep = local.length > 2 ? 2 : 1;

  return `${local.slice(0, keep).join("")}${DOT.repeat(3)}@${domain}`;
}

// Com ou sem ponto no domínio ("joao@gmail" também é e-mail).
const EMAIL_IN_TEXT = /[^\s@<>()"',;]+@[^\s@<>()"',;]+/gu;
// 8+ dígitos de qualquer escrita, com espaço, ponto, traço, barra, sublinhado
// ou parênteses no meio (telefone digitado).
const PHONE_IN_TEXT = /\+?\p{Nd}[\p{Nd}\s()./_\p{Pd}]{6,}\p{Nd}/gu;

/**
 * Texto livre (nome, etiqueta, campanha): só o que parece contato muda.
 * NFKC antes: "＠" e dígitos de largura total viram "@" e 0-9.
 */
export function scrubContactLike(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(EMAIL_IN_TEXT, (match) => maskReportLinkEmail(match))
    .replace(PHONE_IN_TEXT, (match) =>
      match.replace(NON_DIGIT, "").length >= 8
        ? maskReportLinkPhone(match)
        : match,
    );
}

/**
 * Busca no modo mascarado: só pelo nome, nunca com dígito (de qualquer
 * escrita) ou "@". Nome que contém "@" fica fora da busca (LeadsService), para
 * o e-mail salvo como nome não ser reconstruído letra por letra.
 */
export function maskedSearchAllowed(search: string): boolean {
  return !/[\p{Nd}@]/u.test(search.normalize("NFKC"));
}

/** Linha da lista pública: só os campos que a lista logada mostra. */
export function toPublicReportLead(
  lead: LeadListItemDto,
  mode: ReportLinkContactMode,
): PublicReportLeadDto {
  const masked = mode === "masked";
  const text = (value: string | null | undefined) =>
    value ? (masked ? scrubContactLike(value) : value) : null;
  const phone = lead.phoneDisplay ?? null;
  const contact = phone && masked ? maskReportLinkPhone(phone) : phone;

  return {
    name: text(lead.name),
    contact,
    contactMasked: masked && contact !== null,
    status: lead.status,
    lastEventName: lead.lastEventName,
    campaignLabel: text(lead.campaignName),
    // Nunca o id do anúncio como texto de origem.
    sourceLabel: text(leadSourceLabel(lead.source, null)) ?? "",
    labels: lead.labels.map((label) => text(label) ?? label),
    observationOnly: lead.stageObservation === true,
    firstMessageAt: lead.firstMessageAt,
    lastMessageAt: lead.lastMessageAt,
  };
}
