import { BadRequestException } from "@nestjs/common";
import {
  defaultUntil,
  isDateOnly,
  type ReportPeriod,
} from "../reporting/report-query-parsers";

export type AppliedReportPeriod = ReportPeriod & {
  /** Oldest day this link may show (today − maxLookbackDays). */
  minSince: string;
  /** Today in the report time zone. */
  today: string;
  /** True when the requested period was cut to the link's limit. */
  clamped: boolean;
};

function shiftDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);

  return value.toISOString().slice(0, 10);
}

/** Default period of the public report: last 7 days, inside the limit. */
export function defaultReportLinkPeriod(
  maxLookbackDays: number,
  today = defaultUntil(),
): { since: string; until: string } {
  const minSince = shiftDays(today, -maxLookbackDays);
  const since = shiftDays(today, -6);

  return { since: since < minSince ? minSince : since, until: today };
}

/**
 * `since >= today − maxLookbackDays` and `until <= today`, in the report
 * time zone. A period entirely before the limit collapses to the limit day;
 * an inverted or malformed period is still a 400, as in the logged app.
 */
export function clampReportLinkPeriod(
  input: { since?: string; until?: string },
  maxLookbackDays: number,
  today = defaultUntil(),
): AppliedReportPeriod {
  const minSince = shiftDays(today, -maxLookbackDays);

  if (!input.since && !input.until) {
    const period = defaultReportLinkPeriod(maxLookbackDays, today);

    return {
      ...period,
      rangeLabel:
        period.since === shiftDays(today, -6)
          ? "Últimos 7 dias"
          : `${period.since} a ${period.until}`,
      minSince,
      today,
      clamped: false,
    };
  }

  if (!isDateOnly(input.since) || !isDateOnly(input.until)) {
    throw new BadRequestException("Período inválido");
  }

  if (input.since > input.until) {
    throw new BadRequestException("Período inválido");
  }

  let since = input.since < minSince ? minSince : input.since;
  let until = input.until > today ? today : input.until;

  if (since > today) {
    since = today;
  }

  if (until < since) {
    until = since;
  }

  return {
    since,
    until,
    rangeLabel: `${since} a ${until}`,
    minSince,
    today,
    clamped: since !== input.since || until !== input.until,
  };
}
