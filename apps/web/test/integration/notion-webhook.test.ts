import { signWebhookPayload } from "@notionhq/client";
import { and, eq } from "drizzle-orm";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setRateLimitClock, withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { generateToken } from "../../src/server/crypto";
import { handleNotionWebhook, processPendingEvents } from "../../src/server/notion/webhook";
import { cancelWebhookSetup, confirmWebhookToken, getWebhookSetup, revealWebhookToken, startWebhookSetup, WebhookSetupError } from "../../src/server/notion/webhook-setup";
import type { WebhookJob } from "../../src/server/notion/enqueue";
import { clientFor, connectAndImport } from "../support/notion-harness";
import { createMockNotion, IDS, type MockNotion } from "../support/notion-mock";
import { closeDb, seedWorkspace, type Seeded } from "./helpers";

const ENV_TOKEN = `secret_${generateToken(24)}`;
process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN = ENV_TOKEN;

const NOTION_WS = "ws-notion-webhook-test";
let A: Seeded;
let mock: MockNotion;
let connectionId: string;
let projectId: string;
const PAGE = (n: number) => `p0000001-0000-4000-8000-00000000000${n}`;
const T0 = () => new Date("2026-12-10T00:00:00.000Z");
let integrationId: string;
let eventCounter = 0;

const eventBody = (type: string, pageId: string, id = `evt-${++eventCounter}-${generateToken(6)}`) =>
  JSON.stringify({
    id,
    timestamp: "2026-12-11T08:00:00.000Z",
    workspace_id: NOTION_WS,
    subscription_id: "sub-1",
    integration_id: "int-1",
    type,
    authors: [{ id: IDS.userAnna, type: "person" }],
    attempt_number: 1,
    entity: { id: pageId, type: "page" },
    data: { parent: { id: IDS.db, type: "database", data_source_id: IDS.ds } },
  });

async function post(body: string, token: string | null = ENV_TOKEN, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (token) headers["x-notion-signature"] = await signWebhookPayload({ body, verificationToken: token });
  const queue: (() => Promise<unknown>)[] = [];
  const res = await handleNotionWebhook(new Request("http://localhost/api/webhooks/notion", { method: "POST", headers, body }), {
    // The route enqueues a pg-boss job; here the job is collected and run by hand, as the worker would.
    enqueue: async (job: WebhookJob) => {
      queue.push(() => processPendingEvents(job.workspaceId, job.connectionId, { client: clientFor(mock) }));
    },
    client: clientFor(mock),
    log: () => {},
    rateLimit: false,
  });
  return { res, json: (await res.json()) as Record<string, unknown>, queue };
}

const statusOf = async (n: number) => {
  const rows = await withWorkspace({ workspaceId: A.workspaceId, userId: null }, (tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
  return rows.find((t) => t.externalId === PAGE(n))!;
};

beforeAll(async () => {
  const o = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  await o.end({ timeout: 5 });
  A = await seedWorkspace("notion-hook");
  mock = createMockNotion(undefined, { workspaceId: NOTION_WS });
  const r = await connectAndImport(A, mock, T0);
  connectionId = r.import.connectionId;
  projectId = r.import.projectId;
  integrationId = r.integrationId;
});
afterAll(closeDb);

describe("signature", () => {
  it("accepts a correctly signed event, queues it and refetches the page after the response", async () => {
    mock.state.pages.get(PAGE(3))!.last_edited_time = "2026-12-11T09:00:00.000Z";
    (mock.state.pages.get(PAGE(3))!.properties.Status as unknown as { status: unknown }).status = { id: "o4", name: "Done", color: "default" };
    const before = mock.state.calls.length;
    const { res, json, queue } = await post(eventBody("page.properties_updated", PAGE(3)));
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ ok: true, matched: 1, queued: 1 });
    expect(mock.state.calls.length).toBe(before); // answered without calling Notion
    expect(queue).toHaveLength(1);
    await queue[0]();
    expect((await statusOf(3)).status).toBe("done");
    const runs = await withWorkspace({ workspaceId: A.workspaceId, userId: null }, (tx) => tx.select().from(s.syncRuns).where(eq(s.syncRuns.connectionId, connectionId)));
    expect(runs.find((r) => r.trigger === "webhook")).toMatchObject({ status: "succeeded", updated: 1 });
    const ev = await withWorkspace({ workspaceId: A.workspaceId, userId: null }, (tx) => tx.select().from(s.notionWebhookEvents).where(eq(s.notionWebhookEvents.connectionId, connectionId)));
    expect(ev[0].processedAt).not.toBeNull();
  });

  it("rejects a wrong token, a missing signature and a tampered body with 401 and queues nothing", async () => {
    const body = eventBody("page.properties_updated", PAGE(1));
    const wrong = await post(body, "secret_not_the_token");
    expect(wrong.res.status).toBe(401);
    const missing = await post(body, null);
    expect(missing.res.status).toBe(401);

    // sign one body, send another
    const sig = await signWebhookPayload({ body, verificationToken: ENV_TOKEN });
    const tampered = await handleNotionWebhook(
      new Request("http://localhost/x", { method: "POST", headers: { "x-notion-signature": sig }, body: body.replace(PAGE(1), PAGE(2)) }),
      { enqueue: async () => {}, log: () => {}, rateLimit: false },
    );
    expect(tampered.status).toBe(401);
    const malformed = await handleNotionWebhook(new Request("http://localhost/x", { method: "POST", headers: { "x-notion-signature": "sha256=zz" }, body }), { enqueue: async () => {}, log: () => {}, rateLimit: false });
    expect(malformed.status).toBe(401);
    expect(wrong.queue.length + missing.queue.length).toBe(0);
  });

  it("answers 400 to a body that is not JSON (even when signed)", async () => {
    expect((await post("not json")).res.status).toBe(400);
  });

  it("answers 413 to an oversized body, also when it is chunked (no Content-Length)", async () => {
    const big = new Uint8Array(1_000_001).fill(0x20);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < big.length; i += 65_536) c.enqueue(big.subarray(i, i + 65_536));
        c.close();
      },
    });
    const req = new Request("http://localhost/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    const res = await handleNotionWebhook(req, { enqueue: async () => {}, log: () => {}, rateLimit: false });
    expect(res.status).toBe(413);
  });
});

describe("events", () => {
  it("dedupes by event id: a redelivery does not queue another refetch", async () => {
    const body = eventBody("page.properties_updated", PAGE(2), "evt-dup-1");
    const first = await post(body);
    const second = await post(body);
    expect(first.json.queued).toBe(1);
    expect(second.json).toMatchObject({ ok: true, queued: 0 });
    await first.queue[0]();
  });

  it("answers 503 when the queue is down so Notion redelivers, and the redelivery is queued even though the event is already stored", async () => {
    const body = eventBody("page.properties_updated", PAGE(2), "evt-503-1");
    const sig = await signWebhookPayload({ body, verificationToken: ENV_TOKEN });
    const send = (enqueue: (j: WebhookJob) => Promise<void>) =>
      handleNotionWebhook(new Request("http://localhost/x", { method: "POST", headers: { "x-notion-signature": sig }, body }), { enqueue, log: () => {}, rateLimit: false });
    const down = await send(async () => {
      throw new Error("queue down");
    });
    expect(down.status).toBe(503);
    const jobs: WebhookJob[] = [];
    const again = await send(async (j) => void jobs.push(j));
    expect(again.status).toBe(200);
    expect(jobs).toHaveLength(1);
    await processPendingEvents(A.workspaceId, connectionId, { client: clientFor(mock) });
    const third = await send(async (j) => void jobs.push(j));
    expect(third.status).toBe(200);
    expect(jobs).toHaveLength(1); // processed now: a late duplicate does not queue again
  });

  it("page.deleted refetches the trashed page and soft-deletes the task", async () => {
    const page = mock.state.pages.get(PAGE(6))!;
    page.in_trash = true;
    page.last_edited_time = "2026-12-11T10:00:00.000Z";
    const { queue } = await post(eventBody("page.deleted", PAGE(6)));
    await queue[0]();
    expect((await statusOf(6)).deletedAt).not.toBeNull();
  });

  it("records but ignores event types we do not act on; acks events for unknown workspaces", async () => {
    const ignored = await post(eventBody("comment.created", PAGE(1)));
    expect(ignored.json).toMatchObject({ matched: 1, queued: 0 });
    expect(ignored.queue).toHaveLength(0);
    const other = JSON.parse(eventBody("page.created", PAGE(1))) as Record<string, unknown>;
    other.workspace_id = "some-other-notion-workspace";
    other.data = { parent: { type: "database", id: "zzz" } };
    const r = await post(JSON.stringify(other));
    expect(r.res.status).toBe(200);
    expect(r.json).toMatchObject({ matched: 0, queued: 0 });
  });

  it("data_source.schema_updated triggers a full re-read", async () => {
    const body = JSON.stringify({ id: `evt-schema-${generateToken(4)}`, type: "data_source.schema_updated", workspace_id: NOTION_WS, entity: { id: IDS.ds, type: "data_source" }, data: { parent: { id: IDS.db, type: "database" } } });
    const { json, queue } = await post(body);
    expect(json.queued).toBe(1);
    await queue[0]();
    const runs = await withWorkspace({ workspaceId: A.workspaceId, userId: null }, (tx) => tx.select().from(s.syncRuns).where(eq(s.syncRuns.connectionId, connectionId)));
    const last = runs.filter((r) => r.trigger === "webhook").sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0];
    expect(last.status).toBe("succeeded");
  });

  it("two overlapping processors never handle the same event twice", async () => {
    const { queue } = await post(eventBody("page.properties_updated", PAGE(1)));
    expect(queue).toHaveLength(1);
    const [a, b] = await Promise.all([
      processPendingEvents(A.workspaceId, connectionId, { client: clientFor(mock) }),
      processPendingEvents(A.workspaceId, connectionId, { client: clientFor(mock) }),
    ]);
    expect(a.events + b.events).toBe(1);
  });
});

describe("handshake (RF1)", () => {
  const as = <T>(w: Seeded, fn: Parameters<typeof withWorkspace<T>>[1]) => withWorkspace({ workspaceId: w.workspaceId, userId: w.userId }, fn);
  // Notion's handshake arrives on the per-integration URL the settings page shows (R2).
  const handshake = (token: string, forIntegration: string = integrationId) =>
    handleNotionWebhook(new Request("http://localhost/api/webhooks/notion/k", { method: "POST", body: JSON.stringify({ verification_token: token }) }), {
      enqueue: async () => {},
      log: () => {},
      rateLimit: false,
      integrationId: forIntegration,
    });

  it("drops a handshake that arrives while no setup is pending, and stores nothing", async () => {
    const logs: string[] = [];
    const token = `secret_${generateToken(24)}`;
    const res = await handleNotionWebhook(
      new Request("http://localhost/api/webhooks/notion", { method: "POST", body: JSON.stringify({ verification_token: token }) }),
      { enqueue: async () => {}, log: (m) => logs.push(m), rateLimit: false },
    );
    expect(res.status).toBe(200); // Notion must not be able to tell
    expect(logs.join("\n")).toMatch(/dropped a verification token/);
    const stored = await as(A, (tx) => tx.select().from(s.notionWebhookSlots));
    expect(stored.filter((r) => r.tokenHash !== null)).toHaveLength(0);
    // And a signature made with it verifies nothing.
    expect((await post(eventBody("page.created", PAGE(1)), token)).res.status).toBe(401);
  });

  it("a pending slot takes the token encrypted; it is inert until the admin confirms the last four characters", async () => {
    await as(A, (tx) => startWebhookSetup(tx, { workspaceId: A.workspaceId, integrationId, userId: A.userId }));
    expect(await as(A, (tx) => getWebhookSetup(tx, integrationId))).toMatchObject({ status: "pending" });

    const token = `secret_${generateToken(24)}`;
    expect((await handshake(token)).status).toBe(200);

    const [slot] = await as(A, (tx) => tx.select().from(s.notionWebhookSlots).where(eq(s.notionWebhookSlots.status, "received")));
    expect(slot.encryptedToken).toMatch(/^v1\./);
    expect(slot.encryptedToken).not.toContain(token);
    expect(slot.tokenLast4).toBe(token.slice(-4));

    // Received but not confirmed: not trusted.
    expect(await as(A, (tx) => getWebhookSetup(tx, integrationId))).toEqual({ status: "received", last4: token.slice(-4), receivedAt: expect.any(String) });
    expect((await post(eventBody("page.created", PAGE(1)), token)).res.status).toBe(401);

    // The admin copies it into Notion, then confirms with what they saw.
    expect(await as(A, (tx) => revealWebhookToken(tx, integrationId, A))).toBe(token);
    // R2: reveal is repeatable (a reload shows it again) until the token is confirmed, then never.
    expect(await as(A, (tx) => revealWebhookToken(tx, integrationId, A))).toBe(token);
    await expect(as(A, (tx) => confirmWebhookToken(tx, { integrationId, last4: "zzzz" }))).rejects.toMatchObject({ code: "mismatch" });
    await as(A, (tx) => confirmWebhookToken(tx, { integrationId, last4: token.slice(-4) }));
    await expect(as(A, (tx) => revealWebhookToken(tx, integrationId, A))).rejects.toBeInstanceOf(WebhookSetupError);

    // RV6: each successful reveal is in the audit log (actor, time, integration), never the token.
    const audit = await as(A, (tx) =>
      tx
        .select()
        .from(s.activityLog)
        .where(and(eq(s.activityLog.action, "notion.webhook_token_revealed"), eq(s.activityLog.entityId, integrationId))),
    );
    expect(audit).toHaveLength(2);
    for (const row of audit) {
      expect(row).toMatchObject({ actorUserId: A.userId, entityType: "integration", projectId: null, details: { slotId: slot.id } });
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(JSON.stringify(row)).not.toContain(token.slice(-4));
    }

    const after = await post(eventBody("page.properties_updated", PAGE(1)), token);
    expect(after.res.status).toBe(200);
    expect(after.json.matched).toBe(1);
  });

  it("a second handshake after the first is dropped: the slot is no longer pending, so the first token cannot be swapped", async () => {
    await as(A, (tx) => startWebhookSetup(tx, { workspaceId: A.workspaceId, integrationId, userId: A.userId }));
    const real = `secret_${generateToken(24)}`;
    const forged = `secret_${generateToken(24)}`;
    await handshake(real);
    await handshake(forged);
    expect(await as(A, (tx) => revealWebhookToken(tx, integrationId, A))).toBe(real);
    await as(A, (tx) => cancelWebhookSetup(tx, integrationId));
  });

  it("an expired slot takes nothing", async () => {
    await as(A, (tx) => startWebhookSetup(tx, { workspaceId: A.workspaceId, integrationId, userId: A.userId }, new Date(Date.now() - 11 * 60_000)));
    expect(await as(A, (tx) => getWebhookSetup(tx, integrationId))).toMatchObject({ status: "expired" });
    await handshake(`secret_${generateToken(24)}`);
    await expect(as(A, (tx) => revealWebhookToken(tx, integrationId, A))).rejects.toBeInstanceOf(WebhookSetupError);
    await as(A, (tx) => cancelWebhookSetup(tx, integrationId));
  });

  it("a token confirmed for one workspace's integration verifies nothing for another's, and no global limit hides older ones", async () => {
    const B = await seedWorkspace("notion-hook-b");
    const mockB = createMockNotion(undefined, { workspaceId: NOTION_WS });
    const rb = await connectAndImport(B, mockB, T0);
    const tokens: string[] = [];
    // More workspaces than the old LIMIT 20 would have kept; A's token must keep verifying.
    const tokenA = `secret_${generateToken(24)}`;
    await as(A, (tx) => startWebhookSetup(tx, { workspaceId: A.workspaceId, integrationId, userId: A.userId }));
    await handshake(tokenA);
    await as(A, (tx) => confirmWebhookToken(tx, { integrationId, last4: tokenA.slice(-4) }));
    for (let i = 0; i < 22; i++) {
      const t = `secret_${generateToken(24)}`;
      tokens.push(t);
      await as(B, (tx) => startWebhookSetup(tx, { workspaceId: B.workspaceId, integrationId: rb.integrationId, userId: B.userId }));
      await handshake(t, rb.integrationId);
      await as(B, (tx) => confirmWebhookToken(tx, { integrationId: rb.integrationId, last4: t.slice(-4) }));
    }
    expect((await post(eventBody("page.properties_updated", PAGE(1)), tokenA)).res.status).toBe(200);
    // B's newest confirmed token verifies, but only resolves B's connection (same Notion workspace id, same data source).
    const viaB = await post(eventBody("page.properties_updated", PAGE(1)), tokens[tokens.length - 1]);
    expect(viaB.res.status).toBe(200);
    expect(viaB.json.matched).toBe(1);
    // Replaced tokens are gone.
    expect((await post(eventBody("page.properties_updated", PAGE(1)), tokens[0])).res.status).toBe(401);
  });

  it("R2: a handshake reaches only the pending slot of the integration its URL names, never another workspace's", async () => {
    const C = await seedWorkspace("notion-hook-c");
    const rc = await connectAndImport(C, createMockNotion(undefined, { workspaceId: "ws-notion-other" }), T0);
    await as(A, (tx) => startWebhookSetup(tx, { workspaceId: A.workspaceId, integrationId, userId: A.userId }));
    await as(C, (tx) => startWebhookSetup(tx, { workspaceId: C.workspaceId, integrationId: rc.integrationId, userId: C.userId }));
    const cToken = `secret_${generateToken(24)}`;
    await handshake(cToken, rc.integrationId);
    // Before 0011 this token was stored in A's pending slot too, and A's admin could reveal it.
    expect(await as(A, (tx) => getWebhookSetup(tx, integrationId))).toMatchObject({ status: "pending" });
    await expect(as(A, (tx) => revealWebhookToken(tx, integrationId, A))).rejects.toBeInstanceOf(WebhookSetupError);
    expect(await as(C, (tx) => revealWebhookToken(tx, rc.integrationId, C))).toBe(cToken);
    await as(A, (tx) => cancelWebhookSetup(tx, integrationId));
    await as(C, (tx) => cancelWebhookSetup(tx, rc.integrationId));
  });

  it("R2: a handshake on the shared URL (no integration) is dropped even while a slot is pending", async () => {
    await as(A, (tx) => startWebhookSetup(tx, { workspaceId: A.workspaceId, integrationId, userId: A.userId }));
    const logs: string[] = [];
    const res = await handleNotionWebhook(
      new Request("http://localhost/api/webhooks/notion", { method: "POST", body: JSON.stringify({ verification_token: `secret_${generateToken(24)}` }) }),
      { enqueue: async () => {}, log: (m) => logs.push(m), rateLimit: false },
    );
    expect(res.status).toBe(200);
    expect(logs.join("\n")).toMatch(/shared URL/);
    expect(await as(A, (tx) => getWebhookSetup(tx, integrationId))).toMatchObject({ status: "pending" });
    await as(A, (tx) => cancelWebhookSetup(tx, integrationId));
  });

  it("R2: the per-integration route answers 404 for a key it did not issue", async () => {
    const { POST } = await import("../../src/app/api/webhooks/notion/[key]/route");
    const { webhookPathKey, parseWebhookPathKey } = await import("../../src/server/notion/webhook-url");
    const key = webhookPathKey(integrationId);
    expect(parseWebhookPathKey(key)).toBe(integrationId);
    const body = JSON.stringify({ verification_token: `secret_${generateToken(24)}` });
    const forged = `${integrationId}.${"A".repeat(32)}`;
    const res = await POST(new Request("http://localhost/x", { method: "POST", body }), { params: Promise.resolve({ key: forged }) });
    expect(res.status).toBe(404);
    expect(parseWebhookPathKey(integrationId)).toBeNull();
  });

  it("rejects handshake bodies that are not a token, and app code cannot read the token column of another workspace", async () => {
    expect((await post(JSON.stringify({ verification_token: 5 }), null)).res.status).toBe(400);
    const { getSql } = await import("../../src/db/client");
    // No workspace context: row level security hides every slot.
    expect((await getSql()`select count(*)::int as n from notion_webhook_slots`)[0].n).toBe(0);
  });

  it("handshake and event POSTs are rate limited per route", async () => {
    const limit = { limit: 2, windowSeconds: 60 };
    const make = () =>
      handleNotionWebhook(new Request("http://localhost/api/webhooks/notion", { method: "POST", headers: { "x-test": `${Math.random()}` }, body: JSON.stringify({ verification_token: "tok_12345678" }) }), {
        enqueue: async () => {},
        log: () => {},
        rateLimit: limit,
      });
    // The bucket is "webhook:notion:bare" (the bare URL, no TRUST_PROXY in tests), so the third call within the window is refused.
    const first = await make();
    const second = await make();
    const third = await make();
    expect([first.status, second.status].every((st) => st === 200 || st === 429)).toBe(true);
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBe("60");
  });
});

describe("RV9: webhook rate limits without TRUST_PROXY", () => {
  // Fixed windows: every hit counts at one instant, in a window no other test uses.
  let instant = new Date(Date.now() - 5 * 3600_000);
  beforeAll(() => setRateLimitClock(() => instant));
  afterAll(() => setRateLimitClock(null));

  const narrow = { limit: 2, windowSeconds: 60 };
  /** An unsigned event POST (401 once admitted) to the URL of `integration` (undefined: the bare URL). */
  const hit = (integration: string | undefined, opts: { global?: { limit: number; windowSeconds: number }; hops?: number; xff?: string } = {}) =>
    handleNotionWebhook(
      new Request(`http://localhost/api/webhooks/notion${integration ? `/${integration}` : ""}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(opts.xff ? { "x-forwarded-for": opts.xff } : {}) },
        body: eventBody("page.properties_updated", PAGE(1)),
      }),
      { enqueue: async () => {}, log: () => {}, rateLimit: narrow, globalRateLimit: opts.global, integrationId: integration, trustProxyHops: opts.hops ?? 0 },
    ).then((r) => r.status);

  it("flooding one integration's URL does not slow another integration's or the bare URL", async () => {
    const a = randomUUID();
    const b = randomUUID();
    // Before RV9 all three shared "webhook:notion:shared": b and the bare URL would be 429 here.
    expect([await hit(a), await hit(a), await hit(a), await hit(a)]).toEqual([401, 401, 429, 429]);
    expect([await hit(b), await hit(b), await hit(b)]).toEqual([401, 401, 429]);
    expect(await hit(undefined)).toBe(401);
    // A made-up X-Forwarded-For does not buy a fresh bucket for the flooded URL.
    expect(await hit(a, { xff: "10.0.0.99" })).toBe(429);
  });

  it("the per-integration limit still holds, and the deployment-wide ceiling counts only what it admitted", async () => {
    instant = new Date(instant.getTime() + 3600_000); // a fresh window
    const global = { limit: 3, windowSeconds: 60 };
    const [x, y, z] = [randomUUID(), randomUUID(), randomUUID()];
    // x: 2 admitted (counted towards the ceiling), 2 refused by its own bucket (not counted).
    expect([await hit(x, { global }), await hit(x, { global }), await hit(x, { global }), await hit(x, { global })]).toEqual([401, 401, 429, 429]);
    // y takes the third place under the ceiling; after that every URL is refused until the window ends.
    expect(await hit(y, { global })).toBe(401);
    expect(await hit(z, { global })).toBe(429);
    expect(await hit(undefined, { global })).toBe(429);
    instant = new Date(instant.getTime() + 60_000);
    expect(await hit(z, { global })).toBe(401);
  });

  it("with a trusted client address the bucket stays the address, across integrations", async () => {
    instant = new Date(instant.getTime() + 3600_000);
    const [p, q] = [randomUUID(), randomUUID()];
    const from = (ip: string, i: string) => hit(i, { hops: 1, xff: ip });
    expect([await from("203.0.113.50", p), await from("203.0.113.50", q), await from("203.0.113.50", p)]).toEqual([401, 401, 429]);
    expect(await from("203.0.113.51", p)).toBe(401);
  });
});
