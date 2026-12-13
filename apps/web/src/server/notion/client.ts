import "server-only";
import { Client } from "@notionhq/client";
import { decrypt } from "../crypto";
import { getEnv } from "../env";

/** Pinned: the SDK still defaults to 2025-09-03. 2026-12-01 returns only the title unless filter_properties is passed. */
export const NOTION_VERSION = "2026-12-01";

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface RateLimiterOptions {
  /** Minimum gap between request starts. 340 ms is about 3 requests per second. */
  minIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * One queue per Notion connection. Requests start at least `minIntervalMs` apart, and when
 * Notion answers 429/529 with Retry-After the whole queue pauses until that time. The SDK
 * retries (and sleeps) on its own; this layer makes sure the retry and every other queued
 * request respect the same pause instead of each waiting separately.
 */
export class RequestQueue {
  private nextSlot = 0;
  private blockedUntil = 0;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: RateLimiterOptions = {}) {
    this.minIntervalMs = opts.minIntervalMs ?? 340;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  /** Resolves when the caller may send its request. Slots are handed out synchronously, so order is FIFO. */
  async acquire(): Promise<void> {
    const t = this.now();
    const start = Math.max(t, this.nextSlot, this.blockedUntil);
    this.nextSlot = start + this.minIntervalMs;
    const wait = start - t;
    if (wait > 0) await this.sleep(wait);
  }

  /** Pause everything until `ms` from now (Retry-After). Never shortens an existing pause. */
  pauseFor(ms: number): void {
    const until = this.now() + ms;
    if (until > this.blockedUntil) this.blockedUntil = until;
    if (until > this.nextSlot) this.nextSlot = until;
  }

  /** Test hook. */
  get pausedUntil(): number {
    return this.blockedUntil;
  }
}

/** Seconds (integer) or an HTTP date. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** Wraps a fetch so every call goes through the queue and 429/529 responses pause it. */
export function queuedFetch(queue: RequestQueue, base: FetchLike = fetch): FetchLike {
  return async (input, init) => {
    await queue.acquire();
    const res = await base(input, init);
    if (res.status === 429 || res.status === 529) {
      const wait = parseRetryAfter(res.headers.get("retry-after"));
      queue.pauseFor(wait ?? 1000);
    }
    return res;
  };
}

const queues = new Map<string, RequestQueue>();

export interface CreateNotionClientOptions {
  token: string;
  /** Share one queue between clients of the same connection (limits are per connection). */
  connectionKey?: string;
  fetch?: FetchLike;
  queue?: RequestQueue;
  /** SDK retry settings; tests use small delays. */
  retry?: { maxRetries?: number; initialRetryDelayMs?: number; maxRetryDelayMs?: number } | false;
  baseUrl?: string;
}

/**
 * NOTION_API_BASE (development and e2e only; env.ts refuses it in production). Read from the
 * validated env, and only when the variable is set, so code without a full env still loads.
 */
export function notionApiBase(): string | undefined {
  if (!process.env.NOTION_API_BASE) return undefined;
  return getEnv().NOTION_API_BASE;
}

export function createNotionClient(opts: CreateNotionClientOptions): Client {
  let queue = opts.queue;
  if (!queue && opts.connectionKey) {
    queue = queues.get(opts.connectionKey);
    if (!queue) {
      queue = new RequestQueue();
      queues.set(opts.connectionKey, queue);
    }
  }
  queue ??= new RequestQueue();
  const baseUrl = opts.baseUrl ?? notionApiBase();
  return new Client({
    auth: opts.token,
    notionVersion: NOTION_VERSION,
    fetch: queuedFetch(queue, opts.fetch) as never,
    retry: opts.retry ?? { maxRetries: 3 },
    ...(baseUrl ? { baseUrl } : {}),
  });
}

/** AAD binding a stored token to its integration row. */
export const tokenAad = (integrationId: string) => `integration:${integrationId}`;

export function decryptIntegrationToken(row: { id: string; encryptedAccessToken: string | null }): string {
  if (!row.encryptedAccessToken) throw new Error("This Notion connection has no stored token. Reconnect it.");
  return decrypt(row.encryptedAccessToken, { aad: tokenAad(row.id) });
}

export type { Client as NotionClient };
