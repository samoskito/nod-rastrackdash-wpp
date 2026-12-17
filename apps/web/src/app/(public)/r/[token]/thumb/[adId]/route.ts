import { isAllowedCreativeAdId } from "../../../../../../lib/creative-thumbnail";
import {
  isPublicReportTokenShape,
  publicReportRawFetch,
} from "../../../../../../lib/public-report-api";

const allowedContentTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/**
 * Same-origin proxy of the persisted creative thumbnail for the public
 * report link. The browser sends the ticket as `?k=`; the API checks the
 * link (guard, rate limit) and serves only the link workspace's image. It
 * never reaches Meta and never forwards a session cookie.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ token: string; adId: string }> },
) {
  const { token, adId } = await context.params;

  if (!isPublicReportTokenShape(token) || !isAllowedCreativeAdId(adId)) {
    return new Response(null, { status: 400 });
  }

  const ticket = new URL(request.url).searchParams.get("k") ?? undefined;
  let response: Response;

  try {
    response = await publicReportRawFetch(
      { token, ticket },
      `/reports/creative-thumbnails/ads/${encodeURIComponent(adId)}`,
    );
  } catch {
    return new Response(null, { status: 502 });
  }

  const contentType = (response.headers.get("Content-Type") ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();

  if (!response.ok || !contentType || !allowedContentTypes.has(contentType)) {
    return new Response(null, {
      status: response.ok ? 502 : response.status,
      headers: { "Cache-Control": "no-store" },
    });
  }

  return new Response(await response.arrayBuffer(), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control":
        response.headers.get("Cache-Control") ??
        "private, max-age=10800",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
