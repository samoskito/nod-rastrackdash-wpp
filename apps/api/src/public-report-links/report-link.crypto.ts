import { createHash, randomBytes } from "node:crypto";

/**
 * Public report link secret. Format: "rpl_" + 43 base64url characters
 * (32 random bytes). Only the SHA-256 hex is stored; the display prefix
 * ("rpl_AbCd1234") cannot rebuild the secret.
 */
export const REPORT_LINK_PREFIX = "rpl_";
const TOKEN_PATTERN = /^rpl_[A-Za-z0-9_-]{43}$/;

export function generateReportLinkToken(): string {
  return `${REPORT_LINK_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function hashReportLinkToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isReportLinkTokenShape(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

export function reportLinkDisplayPrefix(token: string): string {
  return token.slice(0, REPORT_LINK_PREFIX.length + 8);
}
