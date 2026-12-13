import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import { createTaskInput, taskDraft } from "../../src/server/services/schemas";
import * as T from "../../src/server/services/tasks";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

let f: Fixture;
let projectId: string;
beforeAll(async () => {
  f = await newFixture("tasks");
  projectId = (await newProject(f)).id;
});
afterAll(closeDb);

const draft = (title: string, over: Record<string, unknown> = {}) => taskDraft.parse({ title, ...over });
const events = (taskId: string) =>
  f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, taskId)).orderBy(asc(s.taskEvents.occurredAt), asc(s.taskEvents.id)));
const project = () => f.run(async (tx) => (await tx.select().from(s.projects).where(eq(s.projects.id, projectId)))[0]);

async function rejects(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof ServiceError) return e;
    throw e;
  }
  throw new Error("expected a ServiceError");
}

describe("task lifecycle: events and timestamps", () => {
  let taskId: string;

  it("creates a task with a created event and a position", async () => {
    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Write brief", { estimatePoints: 3, size: "M" })));
    taskId = t.id;
    expect(t.status).toBe("todo");
    expect(t.estimatePoints).toBe("3.00");
    expect(t.startedAt).toBeNull();
    const ev = await events(taskId);
    expect(ev.map((e) => e.kind)).toEqual(["created"]);
    expect(ev[0].actorUserId).toBe(f.ctx.userId);
  });

  it("first move into in_progress sets started_at and writes from/to", async () => {
    const before = (await project()).updatedAt;
    const r = await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, taskId, "in_progress"));
    expect(r.changed).toEqual(["status"]);
    expect(r.task.startedAt).not.toBeNull();
    const ev = (await events(taskId)).at(-1)!;
    expect(ev).toMatchObject({ kind: "status_changed", fromValue: "todo", toValue: "in_progress" });
    expect((await project()).updatedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  it("moving on to in_review keeps the original started_at", async () => {
    const started = (await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.id, taskId))))[0].startedAt;
    const r = await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, taskId, "in_review"));
    expect(r.task.startedAt).toBe(started!.toISOString());
  });

  it("done sets completed_at; reopening clears it, counts the reopen and records the move from done", async () => {
    const done = await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, taskId, "done"));
    expect(done.task.completedAt).not.toBeNull();
    expect(done.task.reopenCount).toBe(0);

    const reopened = await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, taskId, "in_progress"));
    expect(reopened.task.completedAt).toBeNull();
    expect(reopened.task.reopenCount).toBe(1);
    const last = (await events(taskId)).at(-1)!;
    expect(last).toMatchObject({ kind: "status_changed", fromValue: "done", toValue: "in_progress" });

    await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, taskId, "done"));
    const again = await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, taskId, "todo"));
    expect(again.task.reopenCount).toBe(2);
    expect(again.task.completedAt).toBeNull();
  });

  it("cancelling a done task clears completed_at without counting a reopen", async () => {
    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Drop me", { status: "done" })));
    expect(t.completedAt).not.toBeNull();
    const r = await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, t.id, "cancelled"));
    expect(r.task.completedAt).toBeNull();
    expect(r.task.reopenCount).toBe(0);
  });

  it("a no-op update writes nothing", async () => {
    const n = (await events(taskId)).length;
    const r = await f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId, status: "todo", title: "Write brief" }));
    expect(r.changed).toEqual([]);
    expect((await events(taskId)).length).toBe(n);
  });

  it("estimate, size, due, milestone, title and blocked changes each write an event with from/to", async () => {
    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Events", { estimatePoints: 2 })));
    await f.run((tx, ctx) =>
      T.updateTask(tx, ctx, { taskId: t.id, estimatePoints: 5, size: "L", dueDate: "2026-12-24", title: "Events 2", blockedReason: "Waiting on legal" }),
    );
    await f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId: t.id, blockedReason: null }));
    const ev = await events(t.id);
    const by = (k: string) => ev.filter((e) => e.kind === k);
    expect(by("estimate_changed")[0]).toMatchObject({ fromValue: 2, toValue: 5 });
    expect(by("size_changed")[0]).toMatchObject({ fromValue: null, toValue: "L" });
    expect(by("due_changed")[0]).toMatchObject({ fromValue: null, toValue: "2026-12-24" });
    expect(by("title_changed")[0]).toMatchObject({ fromValue: "Events", toValue: "Events 2" });
    expect(by("blocked")[0]).toMatchObject({ toValue: "Waiting on legal" });
    expect(by("unblocked")[0]).toMatchObject({ fromValue: "Waiting on legal" });
  });

  it("appends to activity_log for every change", async () => {
    const rows = await f.run((tx) =>
      tx.select().from(s.activityLog).where(and(eq(s.activityLog.entityId, taskId), eq(s.activityLog.projectId, projectId))),
    );
    const actions = rows.map((r) => r.action);
    expect(actions).toContain("task.created");
    expect(actions).toContain("task.status_changed");
  });

  it("soft delete and restore write events and hide the task from lists", async () => {
    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Temp")));
    await f.run((tx, ctx) => T.deleteTask(tx, ctx, t.id));
    expect((await f.run((tx, ctx) => T.loadTaskDtos(tx, ctx, { projectId }))).some((x) => x.id === t.id)).toBe(false);
    await f.run((tx, ctx) => T.restoreTask(tx, ctx, t.id));
    expect((await f.run((tx, ctx) => T.loadTaskDtos(tx, ctx, { projectId }))).some((x) => x.id === t.id)).toBe(true);
    expect((await events(t.id)).map((e) => e.kind)).toEqual(["created", "deleted", "restored"]);
  });

  it("backdated writes (seed, import) use the given time", async () => {
    const at = new Date("2026-10-01T09:00:00Z");
    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Old"), { at }));
    await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, t.id, "in_progress", { at: new Date("2026-10-02T09:00:00Z") }));
    const done = await f.run((tx, ctx) => T.setTaskStatus(tx, ctx, t.id, "done", { at: new Date("2026-10-05T09:00:00Z") }));
    expect(done.task.startedAt).toBe("2026-10-02T09:00:00.000Z");
    expect(done.task.completedAt).toBe("2026-10-05T09:00:00.000Z");
    expect((await events(t.id)).map((e) => e.occurredAt.toISOString())).toEqual([
      "2026-10-01T09:00:00.000Z",
      "2026-10-02T09:00:00.000Z",
      "2026-10-05T09:00:00.000Z",
    ]);
  });
});

describe("assignees", () => {
  it("adds by name, creating the person once, and removes with events", async () => {
    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Assign me")));
    const a = await f.run((tx, ctx) => T.addAssignee(tx, ctx, { taskId: t.id, name: "Mina Okafor" }));
    expect(a.assignees.map((p) => p.displayName)).toEqual(["Mina Okafor"]);
    const t2 = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Assign me too")));
    const b = await f.run((tx, ctx) => T.addAssignee(tx, ctx, { taskId: t2.id, name: "mina  okafor" }));
    expect(b.assignees[0].id).toBe(a.assignees[0].id);
    const dup = await f.run((tx, ctx) => T.addAssignee(tx, ctx, { taskId: t.id, personId: a.assignees[0].id }));
    expect(dup.assignees).toHaveLength(1);
    const removed = await f.run((tx, ctx) => T.removeAssignee(tx, ctx, { taskId: t.id, personId: a.assignees[0].id }));
    expect(removed.assignees).toHaveLength(0);
    expect((await events(t.id)).map((e) => e.kind)).toEqual(["created", "assignee_added", "assignee_removed"]);
  });
});

describe("dependencies and parents", () => {
  it("rejects self, cycles (direct and transitive) and cross-project dependencies", async () => {
    const [a, b, c] = await f.run(async (tx, ctx) => [
      await T.createTask(tx, ctx, projectId, draft("A")),
      await T.createTask(tx, ctx, projectId, draft("B")),
      await T.createTask(tx, ctx, projectId, draft("C")),
    ]);
    await f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: a.id, dependsOnTaskId: b.id }));
    await f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: b.id, dependsOnTaskId: c.id }));

    expect((await rejects(f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: a.id, dependsOnTaskId: a.id })))).code).toBe("validation");
    expect((await rejects(f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: b.id, dependsOnTaskId: a.id })))).code).toBe("conflict");
    const transitive = await rejects(f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: c.id, dependsOnTaskId: a.id })));
    expect(transitive.code).toBe("conflict");
    expect(transitive.message).toMatch(/loop/);

    const other = await newProject(f, { name: "Other" });
    const foreign = await f.run((tx, ctx) => T.createTask(tx, ctx, other.id, draft("Elsewhere")));
    expect((await rejects(f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: a.id, dependsOnTaskId: foreign.id })))).code).toBe("validation");

    // a legal diamond is fine, and removal frees the edge
    await f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: a.id, dependsOnTaskId: c.id }));
    const loaded = (await f.run((tx, ctx) => T.loadTaskDtos(tx, ctx, { ids: [a.id] })))[0];
    expect(loaded.dependsOn.sort()).toEqual([b.id, c.id].sort());
    await f.run((tx, ctx) => T.removeDependency(tx, ctx, { taskId: b.id, dependsOnTaskId: c.id }));
    await f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: c.id, dependsOnTaskId: b.id }));
  });

  it("rejects parent loops", async () => {
    const p = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Parent")));
    const c = await f.run((tx, ctx) => T.createTask(tx, ctx, projectId, draft("Child", { parentId: p.id })));
    expect((await rejects(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId: p.id, parentId: c.id })))).code).toBe("validation");
    expect((await rejects(f.run((tx, ctx) => T.updateTask(tx, ctx, { taskId: p.id, parentId: p.id })))).code).toBe("validation");
  });
});

describe("paste list", () => {
  it("creates one task per line with shorthand, subtasks and events, in one call", async () => {
    const r = await f.run((tx, ctx) =>
      T.createTasksFromText(tx, ctx, {
        projectId,
        status: "backlog",
        text: "- Plan sitemap [5]\n  - Draft IA (S)\n- [x] Kick-off (XS)\n# ignored heading\n3) Wireframes [8 pts] (L)",
      }),
    );
    expect(r.tasks.map((t) => t.title)).toEqual(["Plan sitemap", "Draft IA", "Kick-off", "Wireframes"]);
    const byTitle = Object.fromEntries(r.tasks.map((t) => [t.title, t]));
    expect(byTitle["Plan sitemap"]).toMatchObject({ estimatePoints: "5.00", status: "backlog" });
    expect(byTitle["Draft IA"]).toMatchObject({ size: "S", parentId: byTitle["Plan sitemap"].id });
    expect(byTitle["Kick-off"]).toMatchObject({ status: "done", size: "XS" });
    expect(byTitle["Kick-off"].completedAt).not.toBeNull();
    expect(byTitle["Wireframes"]).toMatchObject({ estimatePoints: "8.00", size: "L" });
    expect(r.skipped.map((x) => x.line)).toEqual([4]);
    const ev = await events(byTitle["Kick-off"].id);
    // both happen at the same instant, so compare as a set
    expect(ev.map((e) => e.kind).sort()).toEqual(["created", "status_changed"]);
  });

  it("rejects an empty paste", async () => {
    expect((await rejects(f.run((tx, ctx) => T.createTasksFromText(tx, ctx, { projectId, text: "\n \n", status: "todo" })))).code).toBe("validation");
  });
});

describe("validation", () => {
  it("rejects negative points and bad dates at the schema", () => {
    expect(createTaskInput.safeParse({ projectId: crypto.randomUUID(), title: "x", estimatePoints: -1 }).success).toBe(false);
    expect(createTaskInput.safeParse({ projectId: crypto.randomUUID(), title: "x", dueDate: "2026-02-30" }).success).toBe(false);
    expect(createTaskInput.safeParse({ projectId: crypto.randomUUID(), title: "  " }).success).toBe(false);
  });
});
