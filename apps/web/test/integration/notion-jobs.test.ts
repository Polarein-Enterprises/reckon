import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSql, setQueryObserver } from "../../src/db/client";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { getBoss, stopBoss } from "../../src/server/jobs/boss";
import { handlers } from "../../src/server/jobs/handlers";
import { QUEUE } from "../../src/server/jobs/queues";
import { createNotionClient, RequestQueue } from "../../src/server/notion/client";
import { runWriteBackJob } from "../../src/server/notion/jobs";
import { runNotionPoll } from "../../src/server/notion/poll-job";
import { runSyncDetached } from "../../src/server/notion/sync";
import { processPendingEvents } from "../../src/server/notion/webhook";
import { setTaskStatus, updateTask } from "../../src/server/services/tasks";
import { clientFor, connectAndImport, inWorkspace } from "../support/notion-harness";
import { createMockNotion, IDS, makePage, type MockNotion } from "../support/notion-mock";
import { closeDb, seedWorkspace, type Seeded } from "./helpers";

const PAGE = (n: number) => `p0000001-0000-4000-8000-00000000000${n}`;
const T0 = () => new Date("2026-12-10T00:00:00.000Z");

let A: Seeded;
let mock: MockNotion;
let connectionId: string;
let projectId: string;

const task = async (n: number) => (await inWorkspace(A, (tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)))).find((t) => t.externalId === PAGE(n))!;
const edit = (n: number, fn: (p: ReturnType<typeof makePage>) => void, edited = "2026-12-11T09:00:00.000Z") => {
  const p = mock.state.pages.get(PAGE(n))!;
  fn(p);
  p.last_edited_time = edited;
};
const setStatus = (n: number, name: string, edited?: string) =>
  edit(n, (p) => ((p.properties.Status as unknown as { status: unknown }).status = { id: "x", name, color: "default" }), edited);

beforeAll(async () => {
  A = await seedWorkspace("notion-jobs");
  mock = createMockNotion();
  const r = await connectAndImport(A, mock, T0);
  connectionId = r.import.connectionId;
  projectId = r.import.projectId;
});
afterAll(async () => {
  await stopBoss();
  await closeDb();
});

/** Other test files leave workspaces behind: connections that are not ours get a client that always fails, never our mock. */
const failingClient = () =>
  createNotionClient({ token: "x", fetch: (async () => new Response(JSON.stringify({ object: "error", status: 500, code: "internal_server_error", message: "down" }), { status: 500, headers: { "content-type": "application/json" } })) as typeof fetch, queue: new RequestQueue({ minIntervalMs: 0 }), retry: false });
const POLL_AT = () => new Date("2026-12-11T09:30:00.000Z");
const only = (own: Map<string, ReturnType<typeof clientFor>>) => ({
  now: POLL_AT,
  clientFor: (_w: string, c: string) => own.get(c) ?? failingClient(),
});

/** Idle-in-transaction backends of the app role seen while a Notion request is in flight. */
function guardedClient(m: MockNotion, seen: number[]) {
  const guarded: typeof fetch = async (input, init) => {
    const [row] = await getSql()`select count(*)::int as n from pg_stat_activity where datname = current_database() and usename = current_user and state like 'idle in transaction%'`;
    seen.push(row.n as number);
    return m.fetch(input, init);
  };
  return createNotionClient({ token: m.state.validToken, fetch: guarded, queue: new RequestQueue({ minIntervalMs: 0 }), retry: false });
}

describe("notion.poll (RF2)", () => {
  it("is wired to the job handler, not a stub", async () => {
    expect(handlers[QUEUE.notionPoll].toString()).not.toMatch(/stub/);
  });

  it("polls every active connection of every workspace and applies what changed, in the poll's own short transactions", async () => {
    setStatus(3, "Done");
    const seen: number[] = [];
    const out = await runNotionPoll(only(new Map([[connectionId, guardedClient(mock, seen)]])));
    expect(out.succeeded).toBeGreaterThanOrEqual(1); // (connections left behind by other test files get a failing client, so `failed` can be non-zero)
    expect((await task(3)).status).toBe("done");
    const runs = await inWorkspace(A, (tx) => tx.select().from(s.syncRuns).where(eq(s.syncRuns.connectionId, connectionId)));
    expect(runs.find((r) => r.trigger === "poll")).toMatchObject({ status: "succeeded", updated: 1 });
    // The point of RF2: no database transaction was open while Notion was being called.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((n) => n === 0)).toBe(true);
  });

  it("skips disconnected integrations", async () => {
    const B = await seedWorkspace("notion-jobs-b");
    const mockB = createMockNotion();
    await connectAndImport(B, mockB, T0);
    await inWorkspace(B, (tx) => tx.update(s.integrations).set({ status: "disconnected" }));
    const before = mockB.state.calls.length;
    await runNotionPoll(only(new Map([[connectionId, clientFor(mock)]])));
    expect(mockB.state.calls.length).toBe(before);
  });

  it("repairs an event whose processing failed: the next poll picks the change up and settles the event", async () => {
    setStatus(2, "Done", "2026-12-11T10:00:00.000Z");
    // The webhook event is stored; processing meets a Notion outage.
    const ev = await inWorkspace(A, (tx) =>
      tx.insert(s.notionWebhookEvents).values({ workspaceId: A.workspaceId, connectionId, eventId: "evt-repair-1", eventType: "page.properties_updated", entityId: PAGE(2), entityType: "page" }).returning(),
    );
    mock.state.failures.push({ match: /GET \/v1\/pages\//, status: 500, times: 5 });
    const failed = await processPendingEvents(A.workspaceId, connectionId, { client: clientFor(mock) });
    expect(failed.events).toBe(1);
    expect((await task(2)).status).toBe("in_progress"); // not applied
    const [evAfter] = await inWorkspace(A, (tx) => tx.select().from(s.notionWebhookEvents).where(eq(s.notionWebhookEvents.id, ev[0].id)));
    expect(evAfter.error).toBeTruthy();

    mock.state.failures.length = 0;
    await runNotionPoll(only(new Map([[connectionId, clientFor(mock)]])));
    expect((await task(2)).status).toBe("done");
    const [settled] = await inWorkspace(A, (tx) => tx.select().from(s.notionWebhookEvents).where(eq(s.notionWebhookEvents.id, ev[0].id)));
    expect(settled.processedAt).not.toBeNull();
    expect(settled.error).toBeNull();
  });

  it("one failing connection does not stop the others", async () => {
    const C = await seedWorkspace("notion-jobs-c");
    const mockC = createMockNotion();
    const cImport = await connectAndImport(C, mockC, T0);
    setStatus(1, "In progress", "2026-12-11T13:00:00.000Z");
    // C's Notion is down for this poll; A's works.
    mockC.state.failures.push({ match: /POST \/v1\/data_sources\/.*\/query/, status: 500, times: 10 });
    const out = await runNotionPoll(only(new Map([[connectionId, clientFor(mock)], [cImport.import.connectionId, clientFor(mockC)]])));
    expect(out.failed).toBeGreaterThanOrEqual(1);
    expect(out.succeeded).toBeGreaterThanOrEqual(1);
    expect((await task(1)).status).toBe("in_progress");
    const [conn] = await inWorkspace(C, (tx) => tx.select().from(s.notionConnections).where(eq(s.notionConnections.id, cImport.import.connectionId)));
    expect(conn.lastError).toBeTruthy();
  });
});

describe("detached sync (RF2): Notion is never called inside a transaction", () => {
  it("a manual full sync and a targeted webhook sync leave no transaction open during any Notion request", async () => {
    const seen: number[] = [];
    edit(1, (p) => ((p.properties.Name as unknown as { title: unknown }).title = [{ type: "text", plain_text: "Design schema v2", text: { content: "Design schema v2" } }]), "2026-12-11T14:00:00.000Z");
    await runSyncDetached(A.workspaceId, connectionId, { trigger: "manual", full: true, client: guardedClient(mock, seen) });
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.every((n) => n === 0)).toBe(true);
    expect((await task(1)).title).toBe("Design schema v2");

    seen.length = 0;
    setStatus(4, "Done", "2026-12-11T15:00:00.000Z");
    const r = await runSyncDetached(A.workspaceId, connectionId, { trigger: "webhook", pageIds: [PAGE(4)], client: guardedClient(mock, seen) });
    expect(r.updated).toBe(1);
    expect(seen.every((n) => n === 0)).toBe(true);
  });
});

describe("Notion sync is set-based (RF5)", () => {
  const hundred = (edited: string, status: string) =>
    Array.from({ length: 100 }, (_, i) =>
      makePage({
        id: `p0000002-0000-4000-8000-${String(i).padStart(12, "0")}`,
        title: `Row ${i}`,
        status,
        assignees: [{ id: i % 2 ? IDS.userAnna : IDS.userBen, name: i % 2 ? "Anna Lee" : "Ben Ortiz" }],
        points: 2,
        epic: [IDS.epicA],
        created: "2026-12-01T09:00:00.000Z",
        edited,
      }),
    );
  async function count(fn: () => Promise<unknown>) {
    const seen: string[] = [];
    setQueryObserver((q) => seen.push(q));
    try {
      await fn();
    } finally {
      setQueryObserver(undefined);
    }
    return seen;
  }

  it("creating 100 tasks and then updating 100 tasks takes a fixed number of statements", async () => {
    const W = await seedWorkspace("notion-bulk");
    const m = createMockNotion(hundred("2026-12-02T09:00:00.000Z", "Not started"));
    const imported = await connectAndImport(W, m, T0);
    expect(imported.import.taskCount).toBe(100);
    const cid = imported.import.connectionId;

    // Initial import above ran in one transaction; now count a detached sync that changes every row.
    for (const p of m.state.pages.values()) {
      (p.properties.Status as unknown as { status: unknown }).status = { id: "x", name: "In progress", color: "default" };
      p.last_edited_time = "2026-12-11T09:00:00.000Z";
    }
    const seen = await count(() => runSyncDetached(W.workspaceId, cid, { trigger: "manual", full: true, client: clientFor(m) }));
    // The recompute after a sync also rates unrated tasks in one bulk UPDATE (Slice 13 auto difficulty); that is
    // its own set-based statement, not part of the sync, so it is left out of the sync's own count.
    const app = seen.filter((q) => !/^\s*(begin|commit|set transaction)/i.test(q) && !/set_config/.test(q) && !/difficulty_source = v\.src/.test(q));
    expect(app.length).toBeLessThanOrEqual(40);
    expect(app.filter((q) => /^\s*update\s+"?tasks"?/i.test(q))).toHaveLength(1);
    expect(app.filter((q) => /insert into "task_events"/i.test(q))).toHaveLength(1);
    const rows = await inWorkspace(W, (tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, imported.import.projectId)));
    expect(rows.every((t) => t.status === "in_progress")).toBe(true);

    // 100 brand new rows in a fresh project: still a handful of statements.
    const m2 = createMockNotion(hundred("2026-12-02T09:00:00.000Z", "Not started"));
    const W2 = await seedWorkspace("notion-bulk-2");
    const created = await count(async () => {
      await connectAndImport(W2, m2, T0);
    });
    const createdApp = created.filter((q) => !/^\s*(begin|commit|savepoint|release)/i.test(q) && !/set_config/.test(q));
    expect(createdApp.filter((q) => /insert into "tasks"/i.test(q))).toHaveLength(1);
    expect(createdApp.filter((q) => /insert into "task_events"/i.test(q)).length).toBeLessThanOrEqual(2);
  });

  it("a row Notion sends without the fields we rely on is reported as one error; the other rows land (RF8)", async () => {
    const W = await seedWorkspace("notion-bulk-4");
    const pages = hundred("2026-12-02T09:00:00.000Z", "Not started").slice(0, 3);
    const m = createMockNotion(pages);
    const imported = await connectAndImport(W, m, T0);
    delete (m.state.pages.get(pages[1].id) as Record<string, unknown>).last_edited_time;
    for (const id of [0, 2]) {
      const p = m.state.pages.get(pages[id].id)!;
      (p.properties.Status as unknown as { status: unknown }).status = { id: "x", name: "Done", color: "default" };
      p.last_edited_time = "2026-12-11T09:00:00.000Z";
    }
    const r = await runSyncDetached(W.workspaceId, imported.import.connectionId, { trigger: "manual", full: true, client: clientFor(m) });
    expect(r.status).toBe("partial");
    expect(r.updated).toBe(2);
    expect(r.errors[0]).toMatch(/Unexpected response from Notion \(data source row\)/);
  });

  it("a page that cannot be applied fails alone; the rest of the batch still lands", async () => {
    const W = await seedWorkspace("notion-bulk-3");
    const pages = hundred("2026-12-02T09:00:00.000Z", "Not started").slice(0, 5);
    const m = createMockNotion(pages);
    const imported = await connectAndImport(W, m, T0);
    // A page whose title is absurdly long is still fine, but one whose due date is invalid for Postgres is not.
    const bad = m.state.pages.get(pages[2].id)!;
    (bad.properties["Due date"] as unknown as { date: unknown }).date = { start: "not-a-date", end: null, time_zone: null };
    bad.last_edited_time = "2026-12-11T09:00:00.000Z";
    for (const [i, id] of [0, 1, 3, 4].entries()) {
      const p = m.state.pages.get(pages[id].id)!;
      (p.properties.Status as unknown as { status: unknown }).status = { id: "x", name: "Done", color: "default" };
      p.last_edited_time = `2026-12-11T09:0${i}:00.000Z`;
    }
    const r = await runSyncDetached(W.workspaceId, imported.import.connectionId, { trigger: "manual", full: true, client: clientFor(m) });
    expect(r.status).toBe("partial");
    expect(r.updated).toBe(4);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain(pages[2].id);
  });
});

describe("write-back after commit (RF2)", () => {
  const ctx = () => ({ userId: A.userId, workspaceId: A.workspaceId, role: "founder" as const });
  async function queued() {
    const boss = await getBoss();
    const jobs = await boss.fetch<{ taskId: string; workspaceId: string }>(QUEUE.notionWriteback, { batchSize: 50 });
    return jobs;
  }
  beforeAll(async () => {
    const boss = await getBoss();
    await boss.deleteAllJobs(QUEUE.notionWriteback);
  });

  it("does nothing while write-back is off", async () => {
    const t = await task(5);
    await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) => setTaskStatus(tx, ctx(), t.id, "todo"));
    expect(await queued()).toHaveLength(0);
  });

  it("queues a job after the commit when it is on, and the job pushes the status to Notion (last write wins)", async () => {
    await inWorkspace(A, (tx) => tx.update(s.notionConnections).set({ writeBack: true }).where(eq(s.notionConnections.id, connectionId)));
    const t = await task(6);
    await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) => setTaskStatus(tx, ctx(), t.id, "in_progress"));
    const jobs = await queued();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toMatchObject({ taskId: t.id, workspaceId: A.workspaceId });

    await runWriteBackJob(jobs[0].data, clientFor(mock));
    const remote = mock.state.pages.get(PAGE(6))!.properties.Status as unknown as { status: { name: string } };
    expect(remote.status.name).toBe("In progress");
    const act = await inWorkspace(A, (tx) => tx.select().from(s.activityLog).where(eq(s.activityLog.entityId, t.id)));
    expect(act.some((a) => a.action.startsWith("notion.write_back"))).toBe(true);
  });

  it("does not queue when the transaction rolls back, nor for a change that came from Notion, nor for a non-status edit", async () => {
    const t = await task(3);
    await expect(
      withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, async (tx) => {
        await setTaskStatus(tx, ctx(), t.id, "backlog");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) => setTaskStatus(tx, ctx(), t.id, "backlog", { source: "notion" }));
    await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) => updateTask(tx, ctx(), { taskId: t.id, title: "renamed" }));
    expect(await queued()).toHaveLength(0);
  });

  it("is not called inside the transaction: the job is enqueued only once the status change is visible", async () => {
    const t = await task(5);
    const boss = await getBoss();
    await withWorkspace({ workspaceId: A.workspaceId, userId: A.userId }, (tx) => setTaskStatus(tx, ctx(), t.id, "done"));
    const [job] = await queued();
    expect(job.data.taskId).toBe(t.id);
    // A worker picking the job up right away already sees the committed status.
    expect((await task(5)).status).toBe("done");
    await boss.deleteAllJobs(QUEUE.notionWriteback);
  });
});
