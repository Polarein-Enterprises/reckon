import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setQueryObserver } from "../../src/db/client";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import * as B from "../../src/server/services/baselines";
import { createCheckin } from "../../src/server/services/checkins";
import * as M from "../../src/server/services/milestones";
import * as P from "../../src/server/services/projects";
import { taskDraft } from "../../src/server/services/schemas";
import * as T from "../../src/server/services/tasks";
import { closeDb, rows } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

let f: Fixture;
let other: Fixture;
afterAll(closeDb);
beforeAll(async () => {
  f = await newFixture("proj");
  other = await newFixture("proj-other");
});

const draft = (title: string, over: Record<string, unknown> = {}) => taskDraft.parse({ title, ...over });
async function rejects(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof ServiceError) return e;
    throw e;
  }
  throw new Error("expected a ServiceError");
}

describe("project create, baselines", () => {
  it("an empty project has no baseline until the plan is committed (idempotent)", async () => {
    const p = await newProject(f, { name: "Empty" });
    expect(await f.run((tx, ctx) => B.latestBaseline(tx, ctx, p.id))).toBeNull();
    const b1 = await f.run((tx, ctx) => B.commitPlan(tx, ctx, p.id));
    const b2 = await f.run((tx, ctx) => B.commitPlan(tx, ctx, p.id));
    expect(b1.version).toBe(1);
    expect(b2.id).toBe(b1.id);
  });

  it("creating with a plan freezes baseline v1 with the plan's scope", async () => {
    const r = await f.run((tx, ctx) =>
      P.createProject(tx, ctx, {
        name: "Planned",
        progressMethod: "weighted_effort",
        startDate: "2026-12-01",
        targetDate: "2027-02-01",
        milestones: [{ name: "Alpha", weight: 2, dueDate: "2026-12-20" }, { name: "Beta", weight: 1 }],
        tasks: [
          { ...draft("One", { estimatePoints: 3 }), milestoneIndex: 0 },
          { ...draft("Two", { estimatePoints: 2.5 }), milestoneIndex: 1 },
          draft("Three"),
        ],
      }),
    );
    expect(r.baseline).toMatchObject({ version: 1, totalPoints: "5.50", taskCount: 3, plannedStart: "2026-12-01", plannedEnd: "2027-02-01" });
    const detail = await f.run((tx, ctx) => P.getProjectDetail(tx, ctx, r.project.id));
    expect(detail.milestones.map((m) => m.name)).toEqual(["Alpha", "Beta"]);
    expect(detail.tasks).toHaveLength(3);
    expect(detail.tasks.find((t) => t.title === "One")?.milestoneId).toBe(r.milestoneIds[0]);
    const ev = await f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.projectId, r.project.id)));
    expect(ev.filter((e) => e.kind === "created")).toHaveLength(3);
  });

  it("rebaseline requires a reason and keeps history", async () => {
    const r = await f.run((tx, ctx) => P.createProject(tx, ctx, { name: "Rebase", progressMethod: "task_count", tasks: [draft("a", { estimatePoints: 1 })] }));
    const id = r.project.id;
    expect((await rejects(f.run((tx, ctx) => B.rebaseline(tx, ctx, id, "  ")))).code).toBe("validation");
    await f.run((tx, ctx) => T.createTask(tx, ctx, id, draft("scope creep", { estimatePoints: 4 })));
    const v2 = await f.run((tx, ctx) => B.rebaseline(tx, ctx, id, "Client added the blog"));
    expect(v2).toMatchObject({ version: 2, reason: "Client added the blog", totalPoints: "5.00", taskCount: 2 });
    const all = await f.run((tx, ctx) => B.listBaselines(tx, ctx, id));
    expect(all.map((b) => [b.version, b.totalPoints])).toEqual([[2, "5.00"], [1, "1.00"]]);
  });

  it("rejects a target date before the start date", async () => {
    const p = await newProject(f);
    const e = await rejects(f.run((tx, ctx) => P.updateProject(tx, ctx, { projectId: p.id, startDate: "2026-12-10", targetDate: "2026-12-01" })));
    expect(e.code).toBe("validation");
  });

  it("archive and unarchive hide and show the project in the list", async () => {
    const p = await newProject(f, { name: "To archive" });
    await f.run((tx, ctx) => P.archiveProject(tx, ctx, p.id));
    const visible = await f.run((tx, ctx) => P.listProjectsForDashboard(tx, ctx, { includeArchived: false, sort: "name" }));
    expect(visible.find((x) => x.id === p.id)).toBeUndefined();
    const all = await f.run((tx, ctx) => P.listProjectsForDashboard(tx, ctx, { includeArchived: true, sort: "name" }));
    expect(all.find((x) => x.id === p.id)?.archivedAt).not.toBeNull();
    await f.run((tx, ctx) => P.unarchiveProject(tx, ctx, p.id));
    const back = await f.run((tx, ctx) => P.listProjectsForDashboard(tx, ctx, { includeArchived: false, sort: "name" }));
    expect(back.find((x) => x.id === p.id)?.archivedAt).toBeNull();
  });

  it("deletes a project with tasks, subtasks, milestones, events and baselines (cascade)", async () => {
    const r = await f.run((tx, ctx) =>
      P.createProject(tx, ctx, {
        name: "Doomed",
        progressMethod: "weighted_effort",
        milestones: [{ name: "M", weight: 1 }],
        tasks: [{ ...draft("t", { estimatePoints: 1 }), milestoneIndex: 0 }],
      }),
    );
    const id = r.project.id;
    const parent = (await f.run((tx, ctx) => T.loadTaskDtos(tx, ctx, { projectId: id })))[0];
    const child = await f.run((tx, ctx) => T.createTask(tx, ctx, id, draft("child", { parentId: parent.id, milestoneId: r.milestoneIds[0] })));
    await f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: child.id, dependsOnTaskId: parent.id }));
    await f.run((tx, ctx) => createCheckin(tx, ctx, { projectId: id, note: "x", taskMoves: [] }));
    await f.run((tx, ctx) => P.deleteProject(tx, ctx, id));
    const left = await f.run((tx) =>
      rows<{ n: number }>(
        tx,
        sql`select (select count(*) from tasks where project_id = ${id}) + (select count(*) from task_events where project_id = ${id}) + (select count(*) from milestones where project_id = ${id}) + (select count(*) from project_baselines where project_id = ${id}) + (select count(*) from status_updates where project_id = ${id}) as n`,
      ),
    );
    expect(Number(left[0].n)).toBe(0);
    const audit = await f.run((tx) => tx.select().from(s.activityLog).where(and(eq(s.activityLog.entityId, id), eq(s.activityLog.action, "project.deleted"))));
    expect(audit).toHaveLength(1);
  });
});

describe("milestones", () => {
  it("creates, updates, reorders and deletes (detaching tasks with events)", async () => {
    const p = await newProject(f, { name: "MS" });
    const [a, b, c] = await f.run(async (tx, ctx) => [
      await M.createMilestone(tx, ctx, { projectId: p.id, name: "A", weight: 1, dueDate: "2026-12-20" }),
      await M.createMilestone(tx, ctx, { projectId: p.id, name: "B", weight: 1 }),
      await M.createMilestone(tx, ctx, { projectId: p.id, name: "C", weight: 1 }),
    ]);
    expect([a.position, b.position, c.position]).toEqual([0, 1, 2]);
    const upd = await f.run((tx, ctx) => M.updateMilestone(tx, ctx, { milestoneId: b.id, weight: 2.5, status: "done" }));
    expect(upd.weight).toBe("2.50");
    expect(upd.completedAt).not.toBeNull();
    const order = await f.run((tx, ctx) => M.reorderMilestones(tx, ctx, p.id, [c.id, a.id, b.id]));
    expect(order.map((m) => m.name)).toEqual(["C", "A", "B"]);
    expect((await rejects(f.run((tx, ctx) => M.reorderMilestones(tx, ctx, p.id, [a.id, b.id])))).code).toBe("validation");

    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, p.id, draft("in A", { milestoneId: a.id })));
    const res = await f.run((tx, ctx) => M.deleteMilestone(tx, ctx, a.id));
    expect(res.detachedTasks).toBe(1);
    const ev = await f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, t.id)));
    expect(ev.find((e) => e.kind === "milestone_changed")).toMatchObject({ fromValue: a.id, toValue: null });
  });
});

describe("check-ins", () => {
  it("records the check-in, moves tasks with events, and sets the manual percent for manual projects", async () => {
    const p = await newProject(f, { name: "Manual", progressMethod: "manual" });
    const t = await f.run((tx, ctx) => T.createTask(tx, ctx, p.id, draft("move me")));
    const r = await f.run((tx, ctx) =>
      createCheckin(tx, ctx, {
        projectId: p.id,
        note: "Good week",
        confidence: 4,
        blockers: "none",
        nextSteps: "ship",
        progressPercent: 42.5,
        taskMoves: [{ taskId: t.id, status: "in_progress" }],
      }),
    );
    expect(r.manualPercentSet).toBe(true);
    expect(r.checkin).toMatchObject({ confidence: 4, progressPercent: "42.50" });
    expect(r.movedTasks[0].status).toBe("in_progress");
    const proj = (await f.run((tx) => tx.select().from(s.projects).where(eq(s.projects.id, p.id))))[0];
    expect(proj.manualPercent).toBe("42.50");
    expect(proj.manualPercentSetAt).not.toBeNull();
    const ev = await f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, t.id)));
    expect(ev.some((e) => e.kind === "status_changed" && e.toValue === "in_progress")).toBe(true);
  });

  it("rejects a manual percent on a task-driven project, and tasks from another project, atomically", async () => {
    const p = await newProject(f, { name: "Auto" });
    const q = await newProject(f, { name: "Auto 2" });
    const foreign = await f.run((tx, ctx) => T.createTask(tx, ctx, q.id, draft("foreign")));
    expect((await rejects(f.run((tx, ctx) => createCheckin(tx, ctx, { projectId: p.id, progressPercent: 10, taskMoves: [] })))).code).toBe("validation");
    await rejects(f.run((tx, ctx) => createCheckin(tx, ctx, { projectId: p.id, note: "x", taskMoves: [{ taskId: foreign.id, status: "done" }] })));
    const still = (await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.id, foreign.id))))[0];
    expect(still.status).toBe("todo"); // rolled back
  });
});

describe("dashboard list", () => {
  it("runs a single statement for any number of projects and returns the card aggregates", async () => {
    const p1 = await newProject(f, { name: "Card A", targetDate: "2027-01-31" });
    const p2 = await newProject(f, { name: "Card B" });
    await f.run(async (tx, ctx) => {
      for (const proj of [p1, p2]) {
        const a = await T.createTask(tx, ctx, proj.id, draft("a", { estimatePoints: 3 }));
        const b = await T.createTask(tx, ctx, proj.id, draft("b", { estimatePoints: 2 }));
        await T.createTask(tx, ctx, proj.id, draft("c"));
        await T.createTask(tx, ctx, proj.id, draft("d", { estimatePoints: 9, status: "cancelled" }));
        await T.setTaskStatus(tx, ctx, a.id, "done");
        await T.updateTask(tx, ctx, { taskId: b.id, blockedReason: "waiting" });
        await T.addAssignee(tx, ctx, { taskId: b.id, name: "Card person" });
      }
    });
    const seen: string[] = [];
    setQueryObserver((q) => seen.push(q));
    const cards = await f.run((tx, ctx) => P.listProjectsForDashboard(tx, ctx, { includeArchived: false, sort: "name" }));
    setQueryObserver(undefined);

    // BEGIN, set_config, the list query, COMMIT: exactly one statement touches app tables.
    const dataStatements = seen.filter((q) => /\bfrom\s+projects\b/i.test(q));
    expect(dataStatements).toHaveLength(1);
    expect(seen.filter((q) => !/set_config|^begin|^commit/i.test(q.trim()))).toHaveLength(1);

    const a = cards.find((c) => c.id === p1.id)!;
    expect(a.taskCounts).toMatchObject({ todo: 2, done: 1, cancelled: 1, total: 4, blocked: 1, unestimated: 1 });
    expect(a.points).toEqual({ total: "5.00", done: "3.00" });
    expect(a.contributors.map((c) => c.displayName)).toEqual(["Card person"]);
    expect(a.latestSnapshot).toBeNull();
    expect(a.latestForecast).toBeNull();
    expect(a.targetDate).toBe("2027-01-31");
    expect(typeof a.lastActivityAt).toBe("string");
    expect(cards.map((c) => c.name)).toEqual([...cards.map((c) => c.name)].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase())));
  });

  it("includes the latest snapshot and forecast when they exist", async () => {
    const p = await newProject(f, { name: "With forecast" });
    await f.run(async (tx, ctx) => {
      await tx.insert(s.progressSnapshots).values([
        { workspaceId: ctx.workspaceId, projectId: p.id, date: "2026-12-01", percentDone: "10", pointsDone: "1", pointsTotal: "10" },
        { workspaceId: ctx.workspaceId, projectId: p.id, date: "2026-12-02", percentDone: "20", pointsDone: "2", pointsTotal: "10", health: "at_risk", forecastP85: "2027-02-01" },
      ]);
      await tx.insert(s.projectForecasts).values({ workspaceId: ctx.workspaceId, projectId: p.id, inputHash: "h1", result: { p50: "2027-01-15" }, asOf: "2026-12-02", summary: { health: "at_risk" } });
    });
    const card = (await f.run((tx, ctx) => P.listProjectsForDashboard(tx, ctx, { includeArchived: false, sort: "name" }))).find((c) => c.id === p.id)!;
    expect(card.latestSnapshot).toMatchObject({ date: "2026-12-02", percentDone: "20.0000", health: "at_risk", forecastP85: "2027-02-01" });
    expect(card.latestForecast).toMatchObject({ inputHash: "h1", asOf: "2026-12-02", summary: { health: "at_risk" } });
  });

  it("respects RLS: another workspace sees none of these projects", async () => {
    const mine = await f.run((tx, ctx) => P.listProjectsForDashboard(tx, ctx, { includeArchived: true, sort: "name" }));
    expect(mine.length).toBeGreaterThan(3);
    const theirs = await other.run((tx, ctx) => P.listProjectsForDashboard(tx, ctx, { includeArchived: true, sort: "name" }));
    expect(theirs).toEqual([]);
    const secret = mine[0].id;
    expect((await rejects(other.run((tx, ctx) => P.getProjectDetail(tx, ctx, secret)))).code).toBe("not_found");
  });
});

describe("detail", () => {
  it("returns project, milestones, tasks with assignees and dependencies, latest check-in and baseline", async () => {
    const r = await f.run((tx, ctx) =>
      P.createProject(tx, ctx, { name: "Detail", progressMethod: "weighted_effort", milestones: [{ name: "Only", weight: 1 }], tasks: [draft("x"), draft("y")] }),
    );
    const [x, y] = await f.run((tx, ctx) => T.loadTaskDtos(tx, ctx, { projectId: r.project.id }));
    await f.run((tx, ctx) => T.addDependency(tx, ctx, { taskId: y.id, dependsOnTaskId: x.id }));
    await f.run((tx, ctx) => T.addAssignee(tx, ctx, { taskId: x.id, name: "Dee" }));
    await f.run((tx, ctx) => createCheckin(tx, ctx, { projectId: r.project.id, note: "first", taskMoves: [] }));
    await f.run((tx, ctx) => createCheckin(tx, ctx, { projectId: r.project.id, note: "second", taskMoves: [] }));
    const d = await f.run((tx, ctx) => P.getProjectDetail(tx, ctx, r.project.id));
    expect(d.tasks.find((t) => t.id === y.id)?.dependsOn).toEqual([x.id]);
    expect(d.tasks.find((t) => t.id === x.id)?.assignees.map((a) => a.displayName)).toEqual(["Dee"]);
    expect(d.latestStatusUpdate?.note).toBe("second");
    expect(d.baseline?.version).toBe(1);
  });
});
