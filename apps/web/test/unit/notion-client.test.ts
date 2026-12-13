import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNotionClient, parseRetryAfter, RequestQueue } from "../../src/server/notion/client";
import { createMockNotion, IDS } from "../support/notion-mock";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("RequestQueue", () => {
  it("spaces request starts about 340 ms apart (3 per second)", async () => {
    const q = new RequestQueue();
    const starts: number[] = [];
    const run = async () => {
      await q.acquire();
      starts.push(Date.now());
    };
    const all = Promise.all([run(), run(), run(), run()]);
    await vi.advanceTimersByTimeAsync(2000);
    await all;
    const gaps = starts.slice(1).map((t, i) => t - starts[i]);
    expect(gaps.every((g) => g >= 340)).toBe(true);
    expect(starts[3] - starts[0]).toBeLessThan(1100);
  });

  it("pauses everything until Retry-After has passed", async () => {
    const q = new RequestQueue();
    await q.acquire();
    q.pauseFor(5000);
    let started = false;
    const p = q.acquire().then(() => (started = true));
    await vi.advanceTimersByTimeAsync(4900);
    expect(started).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await p;
    expect(started).toBe(true);
  });

  it("never shortens an existing pause", () => {
    const q = new RequestQueue();
    q.pauseFor(10_000);
    const until = q.pausedUntil;
    q.pauseFor(1000);
    expect(q.pausedUntil).toBe(until);
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds and HTTP dates", () => {
    expect(parseRetryAfter("7")).toBe(7000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("Wed, 21 Oct 2026 07:28:05 GMT", Date.parse("Wed, 21 Oct 2026 07:28:00 GMT"))).toBe(5000);
    expect(parseRetryAfter("soon")).toBeUndefined();
  });
});

describe("client rate limiting end to end", () => {
  it("waits for Retry-After on a 429, then succeeds, and stays on the pinned API version", async () => {
    const mock = createMockNotion();
    mock.state.failures.push({ match: /GET \/v1\/databases/, status: 429, headers: { "retry-after": "4" }, times: 1 });
    const client = createNotionClient({ token: mock.state.validToken, fetch: mock.fetch, retry: { maxRetries: 2, initialRetryDelayMs: 10 } });
    let done = false;
    const p = client.databases.retrieve({ database_id: IDS.db }).then((r) => {
      done = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(3500);
    expect(done).toBe(false); // still waiting out Retry-After: 4
    await vi.advanceTimersByTimeAsync(1500);
    const res = await p;
    expect(res.id).toBe(IDS.db);
    const gets = mock.state.calls.filter((c) => c.path.startsWith("/v1/databases"));
    expect(gets).toHaveLength(2);
    expect(gets[1].headers.get("notion-version")).toBe("2026-12-01");
  });

  it("retries a 500 on a read, and gives up after maxRetries", async () => {
    const mock = createMockNotion();
    mock.state.failures.push({ match: /GET \/v1\/databases/, status: 500, times: 10 });
    const client = createNotionClient({ token: mock.state.validToken, fetch: mock.fetch, retry: { maxRetries: 2, initialRetryDelayMs: 10, maxRetryDelayMs: 50 } });
    const p = client.databases.retrieve({ database_id: IDS.db }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5000);
    const e = (await p) as { status?: number };
    expect(e.status).toBe(500);
    expect(mock.state.calls.filter((c) => c.path.startsWith("/v1/databases"))).toHaveLength(3);
  });
});
