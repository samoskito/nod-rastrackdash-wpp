import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Unlock ticket of a password-protected report link. Goes in the page URL
 * (`?k=`), never in a cookie (third-party cookies fail inside the GHL
 * iframe). Payload: link id, expiry and the link's password version, so a
 * new password (future) invalidates every ticket already handed out. The
 * stored password hash enters the signature (never the payload): an install
 * left with the example JWT_REFRESH_SECRET still cannot have tickets forged.
 */
export const REPORT_LINK_TICKET_TTL_MS = 12 * 60 * 60_000;

type TicketPayload = { l: string; e: number; v: number };

/**
 * Derived from the session signing secret (JWT_REFRESH_SECRET): no new env.
 * The context string keeps this key separate from any other use.
 */
export function reportLinkTicketKey(
  env: NodeJS.ProcessEnv = process.env,
): Buffer | null {
  const secret =
    env.JWT_REFRESH_SECRET ??
    (env.NODE_ENV === "production" ? undefined : "wpptrack-dev-refresh-secret");

  if (!secret) {
    return null;
  }

  return createHmac("sha256", secret)
    .update("wpptrack:report-link-ticket:v1")
    .digest();
}

function sign(key: Buffer, body: string, passwordHash: string | null): string {
  return createHmac("sha256", key)
    .update(`${body}.${passwordHash ?? ""}`)
    .digest("base64url");
}

export function issueReportLinkTicket(
  key: Buffer,
  input: {
    linkId: string;
    passwordVersion: number;
    passwordHash: string | null;
  },
  now = Date.now(),
): { ticket: string; expiresAt: string } {
  const expiresAtMs = now + REPORT_LINK_TICKET_TTL_MS;
  const payload: TicketPayload = {
    l: input.linkId,
    e: expiresAtMs,
    v: input.passwordVersion,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");

  return {
    ticket: `${body}.${sign(key, body, input.passwordHash)}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function verifyReportLinkTicket(
  key: Buffer,
  ticket: string | undefined,
  link: { id: string; passwordVersion: number; passwordHash: string | null },
  now = Date.now(),
): boolean {
  if (!ticket || ticket.length > 512) {
    return false;
  }

  const [body, signature, extra] = ticket.split(".");

  if (!body || !signature || extra !== undefined) {
    return false;
  }

  const expected = Buffer.from(sign(key, body, link.passwordHash));
  const received = Buffer.from(signature);

  if (
    expected.length !== received.length ||
    !timingSafeEqual(expected, received)
  ) {
    return false;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Partial<TicketPayload>;

    return (
      payload.l === link.id &&
      payload.v === link.passwordVersion &&
      typeof payload.e === "number" &&
      payload.e > now
    );
  } catch {
    return false;
  }
}
