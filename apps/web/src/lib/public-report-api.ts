import { headers } from "next/headers";
import { apiBaseUrl } from "./api";
import { ApiRequestError } from "./server-api";

/**
 * Server-side calls of the public report link (`/r/[token]`). Never the
 * session cookie: the link secret goes as `Authorization: Bearer rpl_...`
 * and the password ticket (`?k=`) as `x-report-ticket`.
 *
 * With PUBLIC_REPORT_PROXY_SECRET set (same value in the API), the visitor
 * IP is forwarded so the API limits each visitor (60/min); without it the
 * API limits only per link.
 */
export type PublicReportAuth = { token: string; ticket?: string };

const TOKEN_PATTERN = /^rpl_[A-Za-z0-9_-]{43}$/;

export function isPublicReportTokenShape(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

/** Direct client of the edge proxy first, then the last hop it appended. */
async function visitorHeaders(): Promise<Record<string, string>> {
  const secret = process.env.PUBLIC_REPORT_PROXY_SECRET?.trim();

  if (!secret) {
    return {};
  }

  try {
    const incoming = await headers();
    const forwarded = incoming.get("x-forwarded-for")?.split(",");
    const ip =
      incoming.get("x-real-ip")?.trim() ||
      forwarded?.[forwarded.length - 1]?.trim();

    return ip
      ? { "x-report-proxy-secret": secret, "x-report-visitor-ip": ip }
      : {};
  } catch {
    return {};
  }
}

/** Raw response (images): same auth and visitor headers, no JSON handling. */
export async function publicReportRawFetch(
  auth: PublicReportAuth,
  path: string,
): Promise<Response> {
  return fetch(`${apiBaseUrl}/public/report-links${path}`, {
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${auth.token}`,
      ...(auth.ticket ? { "x-report-ticket": auth.ticket } : {}),
      ...(await visitorHeaders()),
    },
  });
}

export async function publicReportFetch<T>(
  auth: PublicReportAuth,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${apiBaseUrl}/public/report-links${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${auth.token}`,
      ...(auth.ticket ? { "x-report-ticket": auth.ticket } : {}),
      ...(await visitorHeaders()),
    },
  });

  if (!response.ok) {
    let message = `API request failed: ${response.status}`;
    let code: string | undefined;

    try {
      const body = (await response.json()) as {
        message?: unknown;
        code?: unknown;
      };
      message = typeof body.message === "string" ? body.message : message;
      code =
        typeof body.code === "string" && /^[a-z0-9_]{1,80}$/u.test(body.code)
          ? body.code
          : undefined;
    } catch {
      // Keep the generic message.
    }

    throw new ApiRequestError(message, response.status, code);
  }

  const body = await response.text();
  return (body.trim() ? JSON.parse(body) : undefined) as T;
}

/** Fetcher for OverviewView: the same `/reports/...` paths, link-scoped. */
export function publicReportFetcher(auth: PublicReportAuth) {
  return <T,>(path: string) => publicReportFetch<T>(auth, path);
}
