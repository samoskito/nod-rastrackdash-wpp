import { z } from "zod";
import { leadStatuses } from "./leads";

// Links publicos de relatorio (Configuracoes -> Links de relatorio)

export const reportLinkContactModeSchema = z.enum(["masked", "full"]);
export const reportLinkStatusSchema = z.enum(["active", "expired", "revoked"]);

export const reportLinkSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Display prefix only; the secret is never returned after creation. */
  tokenPrefix: z.string().min(1),
  status: reportLinkStatusSchema,
  contactMode: reportLinkContactModeSchema,
  maxLookbackDays: z.number().int(),
  hasPassword: z.boolean(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
  createdByName: z.string().nullable().optional(),
});

export const reportLinkListSchema = z.object({
  canManage: z.boolean(),
  links: z.array(reportLinkSchema),
});

export const reportLinkCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  expiresAt: z.string().datetime({ offset: true }).optional(),
  password: z.string().min(4).max(128).optional(),
  contactMode: reportLinkContactModeSchema.default("masked"),
  maxLookbackDays: z.number().int().min(1).max(365).default(90),
});

export const reportLinkCreateResultSchema = z.object({
  /** Full public URL (".../r/<token>"). Shown once; only the hash is stored. */
  url: z.string().min(1),
  link: reportLinkSchema,
});

export type ReportLinkContactMode = z.infer<typeof reportLinkContactModeSchema>;
export type ReportLinkStatus = z.infer<typeof reportLinkStatusSchema>;
export type ReportLinkDto = z.infer<typeof reportLinkSchema>;
export type ReportLinkListDto = z.infer<typeof reportLinkListSchema>;
export type ReportLinkCreateInputDto = z.input<
  typeof reportLinkCreateInputSchema
>;
export type ReportLinkCreateResultDto = z.infer<
  typeof reportLinkCreateResultSchema
>;

// Link publico: rotas /public/report-links/* (Bearer rpl_...)

export const reportLinkUnlockInputSchema = z.object({
  password: z.string().min(1).max(128),
});

export const reportLinkUnlockResultSchema = z.object({
  /** HMAC ticket for `?k=` (12h). Never stored in a cookie. */
  ticket: z.string().min(1),
  expiresAt: z.string(),
});

export const reportLinkContextSchema = z.object({
  linkName: z.string(),
  workspaceName: z.string(),
  /** Workspace conversion currency first, then the ad account currencies. */
  currencies: z.array(z.string()),
  maxLookbackDays: z.number().int(),
  contactMode: reportLinkContactModeSchema,
  defaultPeriod: z.object({ since: z.string(), until: z.string() }),
  /** Oldest day the link shows and today, in the report time zone. */
  minSince: z.string(),
  today: z.string(),
});

export const REPORT_LINK_PASSWORD_REQUIRED_CODE = "report_link_password_required";
export const REPORT_LINK_UNAVAILABLE_CODE = "report_link_unavailable";

export type ReportLinkUnlockResultDto = z.infer<
  typeof reportLinkUnlockResultSchema
>;
export type ReportLinkContextDto = z.infer<typeof reportLinkContextSchema>;

// Link publico: aba Leads (so leitura). Nada de id, hash, workspace, nota ou
// payload: so o que a lista logada mostra. Em "masked", telefone e e-mail ja
// chegam mascarados da API (o nome continua).

export const publicReportLeadSchema = z.object({
  name: z.string().nullable(),
  /** Telefone (ou e-mail, quando o lead nao tem telefone). */
  contact: z.string().nullable(),
  contactMasked: z.boolean(),
  status: z.enum(leadStatuses),
  lastEventName: z.string().nullable(),
  /** Campanha Meta. */
  campaignLabel: z.string().nullable(),
  sourceLabel: z.string(),
  labels: z.array(z.string()),
  observationOnly: z.boolean(),
  firstMessageAt: z.string().nullable(),
  lastMessageAt: z.string().nullable(),
});

export const publicReportLeadPageSchema = z.object({
  items: z.array(publicReportLeadSchema),
  pagination: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    totalItems: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  }),
  attributionCounts: z
    .object({ paid: z.number().int(), organic: z.number().int() })
    .optional(),
  contactMode: reportLinkContactModeSchema,
  /** "name": busca so pelo nome (modo mascarado). */
  searchScope: z.enum(["name", "name_contact"]),
  appliedPeriod: z.object({
    since: z.string(),
    until: z.string(),
    minSince: z.string(),
    today: z.string(),
    clamped: z.boolean(),
  }),
});

export const PUBLIC_REPORT_LEADS_MAX_PAGE_SIZE = 50;

export type PublicReportLeadDto = z.infer<typeof publicReportLeadSchema>;
export type PublicReportLeadPageDto = z.infer<typeof publicReportLeadPageSchema>;
