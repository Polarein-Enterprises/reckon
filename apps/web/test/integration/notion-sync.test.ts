import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { decrypt } from "../../src/server/crypto";
import { tokenAad } from "../../src/server/notion/client";
import { runSync } from "../../src/server/notion/sync";
import { writeBackStatus } from "../../src/server/notion/writeback";
import { DONE_BLOCKER_NOTE } from "../../src/server/services/tasks";
import { createMockNotion, IDS, standardPages, type MockNotion } from "../support/notion-mock";
import { clientFor, connectAndImport, inWorkspace } from "../support/notion-harness";
import { closeDb, seedWorkspace, type Seeded } from "./helpers";

let A: Seeded;
let mock: MockNotion;
let connectionId: string;
let projectId: string;
let integrationId: string;
const T0 = () => new Date("2026-12-10T00:00:00.000Z");
const T1 = () => new Date("2026-12-10T12:00:00.000Z");
const PAGE = (n: number) => `p0000001-0000-4000-8000-00000000000${n}`;

const taskRows = () => inWorkspace(A, (tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
const events = () => inWorkspace(A, (tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.projectId, projectId)));
// Rows come back in heap order, which is not insertion order once space is reused: compare by id, never by position.
const eventIds = async () => new Set((await events()).map((e) => e.id));
const eventsSince = async (seen: Set<string>) => (await events()).filter((e) => !seen.has(e.id));
const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
const taskFor = async (n: number) => (await taskRows()).find((t) => t.externalId === PAGE(n))!;
const edit = (n: number, fn: (p: ReturnType<typeof standardPages>[number]) => void, edited = "2026-12-11T08:00:00.000Z") => {
  const p = mock.state.pages.get(PAGE(n))!;
  fn(p);
  p.last_edited_time = edited;
};
const sync = (opts: Parameters<typeof runSync>[2]) => inWorkspace(A, (tx) => runSync(tx, connectionId, { client: clientFor(mock), now: T1, ...opts }));

beforeAll(async () => {
  A = await seedWorkspace("notion-sync");
  mock = createMockNotion();
  mock.state.pageSize = 2; // forces pagination
  const r = await connectAndImport(A, mock, T0);
  connectionId = r.import.connectionId;
  projectId = r.import.projectId;
  integrationId = r.integrationId;
});
afterAll(closeDb);

describe("connect", () => {
  it("stores the token encrypted, bound to the integration row, and reads the Notion workspace id", async () => {
    const [row] = await inWorkspace(A, (tx) => tx.select().from(s.integrations).where(eq(s.integrations.id, integrationId)));
    expect(row.encryptedAccessToken).toMatch(/^v1\./);
    expect(row.encryptedAccessToken).not.toContain(mock.state.validToken);
    expect(decrypt(row.encryptedAccessToken!, { aad: tokenAad(row.id) })).toBe(mock.state.validToken);
    expect(() => decrypt(row.encryptedAccessToken!, { aad: tokenAad("someone-else") })).toThrow();
    expect(row.externalWorkspaceId).toBe(IDS.workspace);
    expect(JSON.stringify(row.config)).not.toContain(mock.state.validToken);
  });

  it("reuses the integration when the same Notion workspace connects again", async () => {
    const { connectWithToken } = await import("../../src/server/notion/connect");
    const { dbUrl } = await import("../support/notion-harness");
    const again = await inWorkspace(A, (tx) => connectWithToken(tx, { workspaceId: A.workspaceId, userId: A.userId, token: mock.state.validToken, url: dbUrl, client: clientFor(mock) }));
    expect(again.integrationId).toBe(integrationId);
  });
});

describe("initial import", () => {
  it("creates a notion project, all tasks (through pagination), people and milestones", async () => {
    const [project] = await inWorkspace(A, (tx) => tx.select().from(s.projects).where(eq(s.projects.id, projectId)));
    expect(project.source).toBe("notion");
    const tasks = await taskRows();
    expect(tasks).toHaveLength(6);
    expect(tasks.every((t) => t.externalSource === "notion" && t.externalId)).toBe(true);
    const byTitle = Object.fromEntries(tasks.map((t) => [t.title, t]));
    expect(byTitle["Design schema"]).toMatchObject({ status: "done", priority: "high", dueDate: "2026-12-10", estimatePoints: "5.00" });
    expect(byTitle["Design schema"].completedAt).not.toBeNull();
    expect(byTitle["Build importer"].status).toBe("in_progress");
    expect(byTitle["Review PRs"].status).toBe("in_review");
    expect(byTitle["Drop legacy export"].status).toBe("cancelled");
    expect(byTitle["Ideas"].status).toBe("backlog");

    const ppl = await inWorkspace(A, (tx) => tx.select().from(s.people).where(eq(s.people.externalSource, "notion")));
    expect(ppl.map((p) => p.displayName).sort()).toEqual(["Anna Lee", "Ben Ortiz", "Notion user ab12"]);

    const ms = await inWorkspace(A, (tx) => tx.select().from(s.milestones).where(eq(s.milestones.projectId, projectId)));
    expect(ms.map((m) => m.name).sort()).toEqual(["Beta launch", "Docs release"]);
    expect(byTitle["Build importer"].milestoneId).toBe(ms.find((m) => m.name === "Beta launch")!.id);
  });

  it("writes one created event per task, logs the run and freezes baseline v1", async () => {
    const ev = await events();
    expect(ev).toHaveLength(6);
    expect(ev.every((e) => e.kind === "created" && e.source === "notion")).toBe(true);
    const [run] = await inWorkspace(A, (tx) => tx.select().from(s.syncRuns).where(eq(s.syncRuns.connectionId, connectionId)));
    expect(run).toMatchObject({ trigger: "initial", status: "succeeded", created: 6, updated: 0, deleted: 0 });
    expect(run.finishedAt).not.toBeNull();
    const [b] = await inWorkspace(A, (tx) => tx.select().from(s.projectBaselines).where(eq(s.projectBaselines.projectId, projectId)));
    expect(b).toMatchObject({ version: 1, taskCount: 5, totalPoints: "18.00", plannedEnd: "2026-12-18" });
    const [conn] = await inWorkspace(A, (tx) => tx.select().from(s.notionConnections).where(eq(s.notionConnections.id, connectionId)));
    expect(conn.lastSyncedAt).not.toBeNull();
    expect(conn.lastError).toBeNull();
  });

  it("always asks Notion for the mapped properties and for trashed rows", () => {
    const queries = mock.state.calls.filter((c) => c.path.endsWith("/query"));
    expect(queries.length).toBeGreaterThanOrEqual(3);
    for (const q of queries) {
      expect(q.query.getAll("filter_properties").length).toBe(7);
      expect(q.body?.archive_status).toBe("all");
    }
  });
});

describe("idempotency", () => {
  it("a second full sync with the same remote data changes nothing", async () => {
    const before = { tasks: await taskRows(), events: await events() };
    const r = await sync({ trigger: "manual", full: true });
    expect(r).toMatchObject({ status: "succeeded", created: 0, updated: 0, deleted: 0, unchanged: 6 });
    const after = { tasks: await taskRows(), events: await events() };
    expect(after.events).toHaveLength(before.events.length);
    expect(byId(after.tasks).map((t) => [t.id, t.updatedAt.getTime()])).toEqual(byId(before.tasks).map((t) => [t.id, t.updatedAt.getTime()]));
  });

  it("an incremental poll and a targeted webhook refresh are no-ops too", async () => {
    const poll = await sync({ trigger: "poll" });
    expect(poll).toMatchObject({ status: "succeeded", created: 0, updated: 0, deleted: 0 });
    const hook = await sync({ trigger: "webhook", pageIds: [PAGE(1), PAGE(2)] });
    expect(hook).toMatchObject({ status: "succeeded", created: 0, updated: 0, unchanged: 2 });
    expect(await events()).toHaveLength(6);
  });

  it("a page that was only edited in its body (same mapped values) is unchanged and writes no event", async () => {
    edit(1, () => {}, "2026-12-11T07:00:00.000Z");
    const r = await sync({ trigger: "poll" });
    expect(r).toMatchObject({ updated: 0, unchanged: 1 });
    expect(await events()).toHaveLength(6);
  });
});

describe("changes", () => {
  it("a status change produces exactly one status_changed event and moves the task", async () => {
    edit(2, (p) => {
      (p.properties.Status as unknown as { status: unknown }).status = { id: "o3", name: "In review", color: "default" };
    });
    const before = await eventIds();
    const r = await sync({ trigger: "poll" });
    expect(r).toMatchObject({ updated: 1, created: 0, deleted: 0 });
    const ev = await eventsSince(before);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ kind: "status_changed", fromValue: "in_progress", toValue: "in_review", source: "notion" });
    expect(ev[0].occurredAt.toISOString()).toBe("2026-12-11T08:00:00.000Z");
    expect((await taskFor(2)).status).toBe("in_review");
    expect((await taskFor(2)).startedAt).not.toBeNull();
    // and again: nothing
    expect(await sync({ trigger: "poll" })).toMatchObject({ updated: 0 });
    expect(await events()).toHaveLength(before.size + 1);
  });

  it("reopening a done task counts a reopen and clears completed_at", async () => {
    edit(1, (p) => {
      (p.properties.Status as unknown as { status: unknown }).status = { id: "o2", name: "In progress", color: "default" };
    }, "2026-12-11T09:00:00.000Z");
    await sync({ trigger: "poll" });
    const t = await taskFor(1);
    expect(t).toMatchObject({ status: "in_progress", reopenCount: 1, completedAt: null });
  });

  it("due, points, assignee and milestone changes each produce their own event", async () => {
    const before = await eventIds();
    edit(3, (p) => {
      (p.properties["Due date"] as unknown as { date: unknown }).date = { start: "2026-12-30", end: null };
      (p.properties["Story points"] as unknown as { number: unknown }).number = 5;
      (p.properties.Assignee as unknown as { people: unknown }).people = [{ object: "user", id: IDS.userBen, name: "Ben Ortiz", person: {} }];
      (p.properties.Epic as unknown as { relation: unknown }).relation = [{ id: IDS.epicA }];
    }, "2026-12-11T10:00:00.000Z");
    const r = await sync({ trigger: "poll" });
    expect(r.updated).toBe(1);
    const kinds = (await eventsSince(before)).map((e) => e.kind).sort();
    expect(kinds).toEqual(["assignee_added", "assignee_removed", "due_changed", "estimate_changed", "milestone_changed"]);
    const t = await taskFor(3);
    expect(t).toMatchObject({ dueDate: "2026-12-30", estimatePoints: "5.00" });
    const assignees = await inWorkspace(A, (tx) => tx.select().from(s.taskAssignees).where(eq(s.taskAssignees.taskId, t.id)));
    expect(assignees).toHaveLength(1);
  });

  it("ignores a stale delivery (older last_edited_time than what we hold)", async () => {
    edit(4, (p) => {
      (p.properties.Name as unknown as { title: { plain_text: string }[] }).title = [{ plain_text: "Old title" }];
    }, "2026-12-01T00:00:00.000Z");
    const r = await sync({ trigger: "webhook", pageIds: [PAGE(4)] });
    expect(r).toMatchObject({ updated: 0, unchanged: 1 });
    expect((await taskFor(4)).title).toBe("Review PRs");
  });

  it("R5-7: a completion synced from Notion resolves the task's open blockers, as a completion in Reckon does", async () => {
    const t = await taskFor(3);
    expect(t.status).not.toBe("done");
    await inWorkspace(A, async (tx) => {
      await tx.insert(s.taskRequests).values({ workspaceId: A.workspaceId, projectId, taskId: t.id, kind: "blocker", title: "Waiting on keys", createdByUserId: A.userId });
      await tx.update(s.tasks).set({ blockedReason: "Waiting on keys" }).where(eq(s.tasks.id, t.id));
    });
    edit(3, (p) => {
      (p.properties.Status as unknown as { status: unknown }).status = { id: "o4", name: "Done", color: "default" };
    }, "2026-12-11T10:30:00.000Z");
    const before = await eventIds();
    await sync({ trigger: "poll" });
    const [req] = await inWorkspace(A, (tx) => tx.select().from(s.taskRequests).where(eq(s.taskRequests.taskId, t.id)));
    expect(req).toMatchObject({ status: "resolved", resolutionNote: DONE_BLOCKER_NOTE, resolvedByUserId: null });
    const after = await taskFor(3);
    expect(after).toMatchObject({ status: "done", blockedReason: null });
    expect((await eventsSince(before)).filter((e) => e.kind === "unblocked")).toHaveLength(1);
  });
});

describe("archived and deleted pages", () => {
  it("a trashed page soft-deletes the task once, and a restored page brings it back", async () => {
    edit(6, (p) => {
      p.in_trash = true;
    }, "2026-12-11T11:00:00.000Z");
    const before = await eventIds();
    const r = await sync({ trigger: "poll" });
    expect(r).toMatchObject({ deleted: 1, updated: 0 });
    const t = await taskFor(6);
    expect(t.deletedAt).not.toBeNull();
    expect((await eventsSince(before)).map((e) => e.kind)).toEqual(["deleted"]);
    expect(await sync({ trigger: "poll" })).toMatchObject({ deleted: 0, updated: 0 });
    expect((await events()).length).toBe(before.size + 1);
    const afterDelete = await eventIds();

    edit(6, (p) => {
      p.in_trash = false;
    }, "2026-12-11T12:00:00.000Z");
    await sync({ trigger: "poll" });
    expect((await taskFor(6)).deletedAt).toBeNull();
    expect((await eventsSince(afterDelete)).map((e) => e.kind)).toEqual(["restored"]);
  });

  it("a page that disappears from the data source is soft-deleted by a full sync; a page-id refresh of a 404 does the same", async () => {
    mock.state.pages.delete(PAGE(5));
    const r = await sync({ trigger: "manual", full: true });
    expect(r.deleted).toBe(1);
    expect((await taskFor(5)).deletedAt).not.toBeNull();

    mock.state.pages.delete(PAGE(4));
    const hook = await sync({ trigger: "webhook", pageIds: [PAGE(4)] });
    expect(hook.deleted).toBe(1);
    expect((await taskFor(4)).deletedAt).not.toBeNull();
  });

  it("a page-id refresh never imports a page that is not a row of the connected data source", async () => {
    // A webhook names a page id; the integration can read it, but it is a standalone page and a row
    // of another database. Neither may become a task.
    const loose = "p0000001-0000-4000-8000-0000000000a1";
    const foreign = "p0000001-0000-4000-8000-0000000000a2";
    mock.state.extraPages.set(loose, { ...standardPages()[0], id: loose, parent: { type: "page_id", page_id: IDS.db } });
    mock.state.extraPages.set(foreign, { ...standardPages()[0], id: foreign, parent: { type: "data_source_id", data_source_id: "other-ds" } });
    const before = (await taskRows()).length;
    const r = await sync({ trigger: "webhook", pageIds: [loose, foreign] });
    expect(r).toMatchObject({ created: 0, updated: 0 });
    expect((await taskRows()).length).toBe(before);
    mock.state.extraPages.delete(loose);
    mock.state.extraPages.delete(foreign);
  });

  it("refuses to mass-delete when Notion returns nothing for a source that had rows", async () => {
    const saved = [...mock.state.pages.entries()];
    mock.state.pages.clear();
    const r = await sync({ trigger: "manual", full: true });
    expect(r.status).toBe("failed");
    expect(r.errors[0]).toMatch(/no rows/);
    const alive = (await taskRows()).filter((t) => !t.deletedAt);
    expect(alive.length).toBeGreaterThan(0);
    for (const [k, v] of saved) mock.state.pages.set(k, v);
  });
});

describe("sync log and failures", () => {
  it("records every run with counts, and a failed run with its error on the connection", async () => {
    const runs = await inWorkspace(A, (tx) => tx.select().from(s.syncRuns).where(eq(s.syncRuns.connectionId, connectionId)));
    expect(runs.length).toBeGreaterThan(8);
    expect(runs.every((r) => r.finishedAt && r.status !== "running")).toBe(true);
    const failed = runs.find((r) => r.status === "failed");
    expect(failed?.error).toMatch(/no rows/);
    const [conn] = await inWorkspace(A, (tx) => tx.select().from(s.notionConnections).where(eq(s.notionConnections.id, connectionId)));
    expect(conn.lastError).toMatch(/no rows/);
    // the next good run clears it
    await sync({ trigger: "manual", full: true });
    const [after] = await inWorkspace(A, (tx) => tx.select().from(s.notionConnections).where(eq(s.notionConnections.id, connectionId)));
    expect(after.lastError).toBeNull();
  });

  it("fails clearly when a mapped property was removed in Notion", async () => {
    const saved = structuredClone(mock.state.schema);
    delete mock.state.schema.properties["Due date"];
    const r = await sync({ trigger: "manual", full: true });
    expect(r.status).toBe("failed");
    expect(r.errors[0]).toMatch(/due \(Due date\)/);
    mock.state.schema = saved;
  });

  it("one bad page does not stop the rest (partial run)", async () => {
    edit(2, (p) => {
      (p.properties.Name as unknown as { title: unknown }).title = "not-an-array-and-fine";
    }, "2026-12-11T13:00:00.000Z");
    mock.state.pages.set("p0000001-0000-4000-8000-0000000000ff", { ...standardPages()[0], id: "p0000001-0000-4000-8000-0000000000ff", last_edited_time: "bad-date" });
    const r = await sync({ trigger: "manual", full: true });
    expect(r.status).toBe("partial");
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain("p0000001-0000-4000-8000-0000000000ff");
    expect((await taskRows()).some((t) => t.externalId === "p0000001-0000-4000-8000-0000000000ff")).toBe(false); // savepoint rolled back
    const [conn] = await inWorkspace(A, (tx) => tx.select().from(s.notionConnections).where(eq(s.notionConnections.id, connectionId)));
    expect(conn.lastError).toContain("0000ff");
    mock.state.pages.delete("p0000001-0000-4000-8000-0000000000ff");
  });
});

describe("write-back", () => {
  it("does nothing while the connection has write-back off", async () => {
    const t = await taskFor(2);
    const r = await inWorkspace(A, (tx) => writeBackStatus(tx, t.id, { client: clientFor(mock) }));
    expect(r).toEqual({ written: false, reason: "disabled" });
  });

  it("writes the status, and logs an overwrite when Notion had a newer different value", async () => {
    await inWorkspace(A, (tx) => tx.update(s.notionConnections).set({ writeBack: true }).where(eq(s.notionConnections.id, connectionId)));
    await sync({ trigger: "manual", full: true });
    const t = await taskFor(2);
    // Reckon moves the task to done; Notion has not changed since the last sync.
    await inWorkspace(A, (tx) => tx.update(s.tasks).set({ status: "done" }).where(eq(s.tasks.id, t.id)));
    const first = await inWorkspace(A, (tx) => writeBackStatus(tx, t.id, { client: clientFor(mock), actorUserId: A.userId }));
    expect(first).toEqual({ written: true, option: "Done", overwroteRemote: false });
    expect((mock.state.pages.get(PAGE(2))!.properties.Status as unknown as { status: { name: string } }).status.name).toBe("Done");

    // Someone sets it to In progress in Notion after our write; Reckon then says in_review.
    edit(2, (p) => {
      (p.properties.Status as unknown as { status: unknown }).status = { id: "o2", name: "In progress", color: "default" };
    }, "2026-12-21T00:00:00.000Z");
    await inWorkspace(A, (tx) => tx.update(s.tasks).set({ status: "in_review" }).where(eq(s.tasks.id, t.id)));
    const second = await inWorkspace(A, (tx) => writeBackStatus(tx, t.id, { client: clientFor(mock), actorUserId: A.userId }));
    expect(second).toEqual({ written: true, option: "In review", overwroteRemote: true });

    const log = await inWorkspace(A, (tx) => tx.select().from(s.activityLog).where(and(eq(s.activityLog.entityId, t.id))));
    expect(log.map((l) => l.action)).toEqual(["notion.write_back", "notion.write_back_overwrote"]);
    expect(log[1].details).toMatchObject({ from: "In progress", to: "In review", overwroteRemote: true });
  });
});
