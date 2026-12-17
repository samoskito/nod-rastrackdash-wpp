import { BadRequestException } from "@nestjs/common";
import {
  reportCampaignIdsSchema,
  reportSortSchema,
  type ReportSortDto,
} from "@wpptrack/shared";

/**
 * Query parsers shared by the logged reports (`/reports/*`) and the public
 * report link (`/public/report-links/*`). Moved out of ReportingController
 * without behavior changes: same defaults, same messages, same limits.
 */

export type ReportPeriod = {
  since: string;
  until: string;
  rangeLabel: string;
};

export type ReportPagination = {
  page: number;
  pageSize: number;
};

export type WhatsappClassificationFilter =
  "whatsapp" | "needs_review" | "excluded" | "all";
export type ReportNameScope = "campaign" | "adset" | "ad";
export type ReportStatusFilter = "all" | "active" | "paused";
export type ReportDeliveryFilter = "all" | "had_delivery";

export type ReportFilters = {
  businessId?: string;
  adAccountId?: string;
  adAccountIds?: string[];
  campaignId?: string;
  campaignIds?: string[];
  adSetId?: string;
  adId?: string;
  nameScope?: ReportNameScope;
  nameContains?: string;
  status?: ReportStatusFilter;
  delivery?: ReportDeliveryFilter;
  selectedEntityIds?: string[];
  whatsappClassification?: WhatsappClassificationFilter;
  whatsappInstanceId?: string;
};

/** Report time zone (one for the whole platform today). */
export function reportTimeZone(): string {
  return process.env.WPPTRACK_REPORT_TIMEZONE ?? "America/Sao_Paulo";
}

export function defaultSince(): string {
  const date = new Date(`${defaultUntil()}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 6);

  return date.toISOString().slice(0, 10);
}

export function defaultUntil(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: reportTimeZone(),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = new Map(parts.map((part) => [part.type, part.value]));

  return `${values.get("year")}-${values.get("month")}-${values.get("day")}`;
}

export function parseReportPeriod(since?: string, until?: string): ReportPeriod {
  if (!since && !until) {
    return {
      since: defaultSince(),
      until: defaultUntil(),
      rangeLabel: "Últimos 7 dias",
    };
  }

  if (!isDateOnly(since) || !isDateOnly(until)) {
    throw new BadRequestException("Período inválido");
  }

  if (since > until) {
    throw new BadRequestException("Período inválido");
  }

  return {
    since,
    until,
    rangeLabel: `${since} a ${until}`,
  };
}

export function parseReportPagination(
  page?: string | string[],
  pageSize?: string | string[],
): Partial<ReportPagination> {
  if (page === undefined && pageSize === undefined) {
    return {};
  }

  return {
    page: parsePositiveInteger(page, 1, "Página inválida"),
    pageSize: parsePositiveInteger(
      pageSize,
      10,
      "Tamanho de página inválido",
      100,
    ),
  };
}

export function parseReportSort(
  sort?: unknown,
  dir?: unknown,
): { sort?: ReportSortDto } {
  if (
    (sort !== undefined && typeof sort !== "string") ||
    (dir !== undefined && typeof dir !== "string")
  ) {
    throw new BadRequestException("Ordenação de relatório inválida");
  }

  if (!sort) {
    if (dir) {
      throw new BadRequestException(
        "Direção de ordenação exige campo de ordenação",
      );
    }

    return {};
  }

  const parsed = reportSortSchema.safeParse({
    key: sort,
    ...(dir ? { direction: dir } : {}),
  });

  if (!parsed.success) {
    throw new BadRequestException("Ordenação de relatório inválida");
  }

  return { sort: parsed.data };
}

export function parsePositiveInteger(
  value: string | string[] | undefined,
  fallback: number,
  message: string,
  max?: number,
): number {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro de relatório inválido");
  }

  if (value === undefined || value === "") {
    return fallback;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 1 || (max && parsed > max)) {
    throw new BadRequestException(message);
  }

  return parsed;
}

export function parseBooleanFlag(value?: string | string[]): boolean {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro de relatório inválido");
  }

  return value === "true";
}

export function parseReportFilters(input: {
  businessId?: string | string[];
  adAccountId?: string | string[];
  adAccountIds?: string | string[];
  campaignId?: string | string[];
  campaignIds?: string | string[];
  adSetId?: string | string[];
  adId?: string | string[];
  nameScope?: string | string[];
  nameContains?: string | string[];
  status?: string | string[];
  delivery?: string | string[];
  selectedIds?: string | string[];
  whatsappClassification?: string | string[];
  whatsappInstanceId?: string | string[];
}): ReportFilters {
  const filters: ReportFilters = {};
  const businessId = trimOptional(input.businessId);
  const adAccountId = trimOptional(input.adAccountId);
  const adAccountIds = parseAdAccountIds(input.adAccountIds);
  const campaignId = trimOptional(input.campaignId);
  const campaignIds = parseCampaignIds(input.campaignIds, campaignId);
  const adSetId = trimOptional(input.adSetId);
  const adId = trimOptional(input.adId);
  const nameContains = trimOptional(input.nameContains);
  const nameScope = parseNameScopeFilter(input.nameScope);
  const status = parseStatusFilter(input.status);
  const delivery = parseDeliveryFilter(input.delivery);
  const selectedEntityIds = parseSelectedEntityIds(input.selectedIds);
  const whatsappClassification = parseWhatsappClassificationFilter(
    input.whatsappClassification,
  );
  const whatsappInstanceId = parseWhatsappInstanceId(
    input.whatsappInstanceId,
  );

  if (businessId) {
    filters.businessId = businessId;
  }

  if (adAccountId) {
    filters.adAccountId = adAccountId;
  }

  if (adAccountIds.length > 0) {
    filters.adAccountIds = adAccountIds;
  }

  // campaignId is retained for legacy callers. When campaignIds is present,
  // both sources are merged and deduplicated before the 10-campaign limit.
  if (input.campaignIds === undefined && campaignId) {
    filters.campaignId = campaignId;
  }

  if (input.campaignIds !== undefined && campaignIds.length > 0) {
    filters.campaignIds = campaignIds;
  }

  if (adSetId) {
    filters.adSetId = adSetId;
  }

  if (adId) {
    filters.adId = adId;
  }

  if (nameContains) {
    filters.nameContains = nameContains;
    filters.nameScope = nameScope ?? "campaign";
  }

  if (status) {
    filters.status = status;
  }

  if (delivery) {
    filters.delivery = delivery;
  }

  if (selectedEntityIds.length > 0) {
    filters.selectedEntityIds = selectedEntityIds;
  }

  if (whatsappClassification) {
    filters.whatsappClassification = whatsappClassification;
  }

  if (whatsappInstanceId) {
    filters.whatsappInstanceId = whatsappInstanceId;
  }

  return filters;
}

/**
 * `adAccountIds=act_1,act_2` (or the parameter repeated): several ad
 * accounts. Combined with `adAccountId` when both are sent.
 */
function parseAdAccountIds(value: string | string[] | undefined): string[] {
  const ids = [
    ...new Set(
      (Array.isArray(value) ? value : value === undefined ? [] : [value])
        .flatMap((item) => String(item).split(","))
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];

  if (ids.length > 50 || ids.some((id) => id.length > 120)) {
    throw new BadRequestException("Filtro adAccountIds inválido");
  }

  return ids;
}

function parseCampaignIds(
  value: string | string[] | undefined,
  legacyCampaignId?: string,
): string[] {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro campaignIds inválido");
  }

  const ids = [
    ...(legacyCampaignId ? [legacyCampaignId] : []),
    ...(value === undefined
      ? []
      : value
          .split(",")
          .map((campaignId) => campaignId.trim())
          .filter(Boolean)),
  ];
  const uniqueIds = [...new Set(ids)];
  const parsed = reportCampaignIdsSchema.safeParse(uniqueIds);

  if (!parsed.success) {
    throw new BadRequestException(
      "No máximo 10 campanhas podem ser selecionadas",
    );
  }

  return parsed.data;
}

export function trimOptional(value?: string | string[]): string | undefined {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro de relatório inválido");
  }

  const trimmed = value?.trim();

  return trimmed ? trimmed : undefined;
}

function parseWhatsappInstanceId(
  value?: string | string[],
): string | undefined {
  const parsed = trimOptional(value);

  if (value !== undefined && !parsed) {
    throw new BadRequestException("Instância WhatsApp inválida");
  }

  return parsed;
}

function isWhatsappClassificationFilter(
  value: string,
): value is WhatsappClassificationFilter {
  return ["whatsapp", "needs_review", "excluded", "all"].includes(value);
}

function isNameScopeFilter(value: string): value is ReportNameScope {
  return ["campaign", "adset", "ad"].includes(value);
}

function isStatusFilter(value: string): value is ReportStatusFilter {
  return ["all", "active", "paused"].includes(value);
}

function isDeliveryFilter(value: string): value is ReportDeliveryFilter {
  return ["all", "had_delivery"].includes(value);
}

function parseNameScopeFilter(
  value?: string | string[],
): ReportNameScope | undefined {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro de relatório inválido");
  }

  const trimmed = value?.trim();

  if (!trimmed) {
    return undefined;
  }

  if (isNameScopeFilter(trimmed)) {
    return trimmed;
  }

  throw new BadRequestException("Filtro de nome inválido");
}

function parseStatusFilter(
  value?: string | string[],
): ReportStatusFilter | undefined {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro de relatório inválido");
  }

  const trimmed = value?.trim();

  if (!trimmed) {
    return undefined;
  }

  if (isStatusFilter(trimmed)) {
    return trimmed;
  }

  throw new BadRequestException("Filtro de status inválido");
}

function parseDeliveryFilter(
  value?: string | string[],
): ReportDeliveryFilter | undefined {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro de relatório inválido");
  }

  const trimmed = value?.trim();

  if (!trimmed) {
    return undefined;
  }

  if (isDeliveryFilter(trimmed)) {
    return trimmed;
  }

  throw new BadRequestException("Filtro de veiculação inválido");
}

function parseSelectedEntityIds(value?: string | string[]): string[] {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro de seleção inválido");
  }

  const ids = [
    ...new Set(
      (value ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];

  if (
    ids.length > 200 ||
    ids.some((id) => id.length > 200 || !/^[A-Za-z0-9_.:-]+$/.test(id))
  ) {
    throw new BadRequestException("Filtro de seleção inválido");
  }

  return ids;
}

function parseWhatsappClassificationFilter(
  value?: string | string[],
): WhatsappClassificationFilter | undefined {
  if (Array.isArray(value)) {
    throw new BadRequestException("Filtro de relatório inválido");
  }

  const trimmed = value?.trim();

  if (!trimmed) {
    return undefined;
  }

  if (isWhatsappClassificationFilter(trimmed)) {
    return trimmed;
  }

  throw new BadRequestException("Filtro de classificação inválido");
}

export function isDateOnly(value?: string): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  return (
    !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
  );
}
