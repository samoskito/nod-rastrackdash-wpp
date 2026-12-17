export const REPORT_LINK_CACHE_TTL_MS = 60_000;
const MAX_ENTRIES = 500;

/**
 * Same link, route and filters within 60s answer from memory: a client
 * refreshing the page (or the GHL iframe reloading) does not hit Postgres.
 * Query keys are sorted, so the same filters in another order share an entry.
 */
export function reportLinkCacheKey(
  linkId: string,
  route: string,
  query: Record<string, unknown>,
): string {
  // JSON of [key, value] pairs sorted by key: values containing & or = (or
  // commas) cannot collide with another query.
  const normalized = JSON.stringify(
    Object.keys(query)
      .sort()
      .map((key) => {
        const value = query[key];
        return [
          key,
          Array.isArray(value) ? value.map(String) : String(value ?? ""),
        ];
      }),
  );

  return `${linkId}|${route}|${normalized}`;
}

export class ReportLinkResponseCache {
  private readonly entries = new Map<string, { at: number; value: unknown }>();

  async getOrLoad<T>(
    key: string,
    load: () => Promise<T>,
    now = Date.now(),
  ): Promise<T> {
    const hit = this.entries.get(key);

    if (hit && now - hit.at < REPORT_LINK_CACHE_TTL_MS) {
      return hit.value as T;
    }

    const value = await load();
    this.entries.delete(key);
    this.entries.set(key, { at: now, value });

    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;

      if (oldest === undefined) {
        break;
      }

      this.entries.delete(oldest);
    }

    return value;
  }
}
