import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger, Optional } from "@nestjs/common";
import type { Queue } from "bullmq";
import { META_REPORT_SYNC_QUEUE } from "../common/queue/queue.constants";

type RedisLike = {
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<unknown>;
};

/** Per minute. Visitor = link + visitor IP (only with the proxy secret). */
/**
 * Reads: one screen load is the context plus 1-3 report calls (Insights: two
 * rankings), so 180/min per visitor covers about 40 interactions a minute.
 * The per-link ceiling stays at 300.
 */
export const REPORT_LINK_VISITOR_LIMIT = 180;
export const REPORT_LINK_LINK_LIMIT = 300;
/**
 * Creative thumbnails have their own buckets: a page of 100 ads asks for up
 * to 100 images once (the URL is versioned, so the browser keeps them), and
 * that must not eat the budget of the report reads.
 */
export const REPORT_LINK_THUMB_VISITOR_LIMIT = 600;
export const REPORT_LINK_THUMB_LINK_LIMIT = 1200;
export const REPORT_LINK_UNLOCK_LIMIT = 5;
export const REPORT_LINK_UNLOCK_LINK_LIMIT = 20;
const WINDOW_MS = 60_000;
const REDIS_TIMEOUT_MS = 1_500;
const KEY_PREFIX = "wpptrack:report-link:rl:";

/**
 * Fixed one-minute windows shared through Redis (the BullMQ connection, like
 * MetaReportSyncThrottleService). Without Redis it falls back to an
 * in-process counter, so a single instance is still protected.
 */
@Injectable()
export class ReportLinkRateLimitService {
  private readonly logger = new Logger(ReportLinkRateLimitService.name);
  private readonly memory = new Map<string, { window: number; count: number }>();

  constructor(
    @Optional()
    @InjectQueue(META_REPORT_SYNC_QUEUE)
    private readonly queue?: Pick<Queue, "client">,
  ) {}

  /** Counts one hit; false when the bucket is already over `limit`. */
  async hit(bucket: string, limit: number, now = Date.now()): Promise<boolean> {
    const window = Math.floor(now / WINDOW_MS);
    const key = `${KEY_PREFIX}${bucket}:${window}`;
    const redis = await this.redis();

    if (redis) {
      try {
        const count = await this.withTimeout(redis.incr(key));

        if (count === 1) {
          await this.withTimeout(redis.pexpire(key, WINDOW_MS * 2));
        }

        return count <= limit;
      } catch (error) {
        this.logger.warn(
          `report link rate limit fell back to memory: ${error instanceof Error ? error.message : "error"}`,
        );
      }
    }

    return this.hitMemory(bucket, window, limit);
  }

  private hitMemory(bucket: string, window: number, limit: number): boolean {
    const current = this.memory.get(bucket);
    const entry =
      current && current.window === window ? current : { window, count: 0 };

    entry.count += 1;
    this.memory.set(bucket, entry);

    if (this.memory.size > 10_000) {
      for (const [key, value] of this.memory) {
        if (value.window !== window) {
          this.memory.delete(key);
        }
      }
    }

    return entry.count <= limit;
  }

  private async redis(): Promise<RedisLike | null> {
    try {
      const client = this.queue?.client;

      if (!client) {
        return null;
      }

      return (await this.withTimeout(
        Promise.resolve(client),
      )) as unknown as RedisLike;
    } catch {
      return null;
    }
  }

  private async withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("REPORT_LINK_REDIS_TIMEOUT")),
            REDIS_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}
