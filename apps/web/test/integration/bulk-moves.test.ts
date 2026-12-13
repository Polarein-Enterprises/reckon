import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setQueryObserver } from "../../src/db/client";
import * as s from "../../src/db/schema";
import { createCheckin } from "../../src/server/services/checkins";
import * as T from "../../src/server/services/tasks";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

let f: Fixture;
beforeAll(async () => {
  f = await newFixture("bulk");
});
afterAll(closeDb);

async function projectWithTasks(n: number) {
  const p = await newProject(f);
  const made = await f.run((tx, ctx) =>
    T.createTasksFromText(tx, ctx, { projectId: p.id, text: Array.from({ length: n }, (_, i) => `Task ${i + 1} [2]`).join("\n"), status: "todo" }),
  );
  return { projectId: p.id, ids: made.tasks.map((t) => t.id) };
}

/** Every statement sent to Postgres while `fn` runs (BEGIN, set_config and COMMIT included). */
async function statements(fn: () => Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  setQueryObserver((q) => seen.push(q));
  try {
    await fn();
  } finally {
    setQueryObserver(undefined);
  }
  return seen;
}

// RF5: the number of statements for a bulk move does not grow with the number of tasks.
const BOUND = 11 + 3; // 11 statements of work (R5: +1 for the task code totals in loadTaskDtos) plus BEGIN, set_config and COMMIT

describe("bulk moves (RF5)", () => {
  it("moving 100 tasks to another status takes a fixed handful of statements, the same as moving 10", async () => {
    const big = await projectWithTasks(100);
    const small = await projectWithTasks(10);
    const bigSql = await statements(() => f.run((tx, ctx) => T.reorderTasks(tx, ctx, { projectId: big.projectId, orderedIds: big.ids, status: "in_progress" })));
    const smallSql = await statements(() => f.run((tx, ctx) => T.reorderTasks(tx, ctx, { projectId: small.projectId, orderedIds: small.ids, status: "in_progress" })));
    expect(bigSql.length).toBeLessThanOrEqual(BOUND);
    expect(bigSql.length).toBe(smallSql.length);
    // One UPDATE of tasks for the status change and the new order together, one INSERT for the events.
    expect(bigSql.filter((q) => /^\s*update\s+"?tasks"?/i.test(q))).toHaveLength(1);
    expect(bigSql.filter((q) => /insert into "task_events"/i.test(q))).toHaveLength(1);
  });

  it("writes the same facts as moving them one by one: status, started_at, events, activity", async () => {
    const { projectId, ids } = await projectWithTasks(100);
    const at = new Date("2026-12-10T12:00:00.000Z");
    await f.run((tx, ctx) => T.reorderTasks(tx, ctx, { projectId, orderedIds: ids, status: "in_progress" }, { at }));
    const rows = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
    expect(rows.every((t) => t.status === "in_progress" && t.startedAt?.getTime() === at.getTime() && t.completedAt === null)).toBe(true);
    const ev = await f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.projectId, projectId)));
    expect(ev.filter((e) => e.kind === "status_changed")).toHaveLength(100);
    expect(ev.filter((e) => e.kind === "status_changed").every((e) => e.fromValue === "todo" && e.toValue === "in_progress")).toBe(true);
    const act = await f.run((tx) => tx.select().from(s.activityLog).where(eq(s.activityLog.projectId, projectId)));
    expect(act.filter((a) => a.action === "task.status_changed")).toHaveLength(100);

    // done, then reopened: completed_at set, then cleared with reopen_count + 1
    await f.run((tx, ctx) => T.reorderTasks(tx, ctx, { projectId, orderedIds: ids, status: "done" }, { at }));
    let after = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
    expect(after.every((t) => t.completedAt?.getTime() === at.getTime())).toBe(true);
    await f.run((tx, ctx) => T.reorderTasks(tx, ctx, { projectId, orderedIds: ids, status: "todo" }));
    after = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
    expect(after.every((t) => t.completedAt === null && t.reopenCount === 1 && t.status === "todo")).toBe(true);
  });

  it("a move that changes nothing writes nothing", async () => {
    const { projectId, ids } = await projectWithTasks(20);
    const seen = await statements(() => f.run((tx, ctx) => T.reorderTasks(tx, ctx, { projectId, orderedIds: ids, status: "todo" })));
    expect(seen.filter((q) => /insert into "task_events"/i.test(q))).toHaveLength(0);
  });

  it("moves tasks to a milestone in the same bulk statement, and rejects a milestone of another project", async () => {
    const { projectId, ids } = await projectWithTasks(30);
    const ms = await f.run((tx, ctx) => tx.insert(s.milestones).values({ workspaceId: ctx.workspaceId, projectId, name: "M" }).returning({ id: s.milestones.id }));
    await f.run((tx, ctx) => T.reorderTasks(tx, ctx, { projectId, orderedIds: ids, milestoneId: ms[0].id }));
    const rows = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
    expect(rows.every((t) => t.milestoneId === ms[0].id)).toBe(true);
    const other = await newProject(f);
    const foreign = await f.run((tx, ctx) => tx.insert(s.milestones).values({ workspaceId: ctx.workspaceId, projectId: other.id, name: "X" }).returning({ id: s.milestones.id }));
    await expect(f.run((tx, ctx) => T.reorderTasks(tx, ctx, { projectId, orderedIds: ids, milestoneId: foreign[0].id }))).rejects.toThrow(/milestone/i);
  });

  it("check-in task moves (up to 100, mixed statuses) are set-based too", async () => {
    const { projectId, ids } = await projectWithTasks(100);
    const statuses = ["in_progress", "done", "in_review", "todo"] as const;
    const taskMoves = ids.map((taskId, i) => ({ taskId, status: statuses[i % 4] }));
    const seen = await statements(() => f.run((tx, ctx) => createCheckin(tx, ctx, { projectId, note: "big update", taskMoves })));
    const few = await projectWithTasks(10);
    const seenFew = await statements(() => f.run((tx, ctx) => createCheckin(tx, ctx, { projectId: few.projectId, note: "small update", taskMoves: few.ids.map((taskId, i) => ({ taskId, status: statuses[i % 4] })) })));
    expect(seen.length).toBe(seenFew.length); // does not grow with the number of moves
    expect(seen.length).toBeLessThanOrEqual(20);
    expect(seen.filter((q) => /insert into "task_events"/i.test(q))).toHaveLength(1);
    const rows = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
    expect(rows.filter((t) => t.status === "done")).toHaveLength(25);
    expect(rows.filter((t) => t.status === "in_progress")).toHaveLength(25);
  });

  it("refuses a check-in move of a task from another project", async () => {
    const a = await projectWithTasks(2);
    const b = await projectWithTasks(2);
    await expect(f.run((tx, ctx) => createCheckin(tx, ctx, { projectId: a.projectId, note: "x", taskMoves: [{ taskId: b.ids[0], status: "done" }] }))).rejects.toThrow(/another project/);
    const [t] = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.id, b.ids[0])));
    expect(t.status).toBe("todo");
  });
});
