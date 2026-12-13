import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Calendar } from "@reckon/metrics";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import * as C from "../../src/server/services/categories";
import { commitTaskCsv, parseTaskCsv, previewTaskCsv } from "../../src/server/services/csv";
import { exportProjectCsv } from "../../src/server/services/export";
import { nextDueDate, runRecurrences, setTaskRecurrence, skipMissed } from "../../src/server/services/recurrences";
import { addAssignee, createTask, loadTaskDtos, moveTasks, updateTask } from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import { closeDb, pgError } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

afterAll(closeDb);

async function code<T>(p: Promise<T>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ServiceError ? e.code : `throw:${String(e)}`;
  }
}

let f: Fixture;
let admin: Ctx;
let member: Ctx;
let lead: Ctx;
let guest: Ctx;
let viewer: Ctx;
let shared: string;
let hidden: string;

beforeAll(async () => {
  f = await newFixture("a5-cat");
  admin = await f.addMember("admin");
  member = await f.addMember("member");
  lead = await f.addMember("team_lead");
  guest = await f.addMember("guest");
  viewer = await f.addMember("viewer");
  shared = (await newProject(f, { name: "Shared" })).id;
  hidden = (await newProject(f, { name: "Hidden" })).id;
  await f.run((tx, ctx) => tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId: shared, userId: guest.userId, role: "editor" }));
});

describe("task categories (MATH_SPEC 21)", () => {
  it("a new workspace starts with the default categories, in order", async () => {
    const list = await f.run((tx, ctx) => C.listTaskCategories(tx, ctx));
    expect(list.map((c) => c.name)).toEqual(C.DEFAULT_TASK_CATEGORIES.map((c) => c.name));
    expect(list.map((c) => c.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("founders and admins manage them; nobody else", async () => {
    expect(await code(f.run((tx, ctx) => C.createTaskCategory(tx, ctx, { name: "  Sales   calls " }), admin))).toBe("ok");
    for (const as of [member, lead, viewer, guest]) {
      expect(await code(f.run((tx, ctx) => C.createTaskCategory(tx, ctx, { name: `By ${as.role}` }), as)), as.role).toBe("forbidden");
    }
    const list = await f.run((tx, ctx) => C.listTaskCategories(tx, ctx));
    const sales = list.find((c) => c.name === "Sales calls")!;
    expect(sales.position).toBe(9);
    expect(await code(f.run((tx, ctx) => C.createTaskCategory(tx, ctx, { name: "sales CALLS" })))).toBe("conflict");
    const renamed = await f.run((tx, ctx) => C.updateTaskCategory(tx, ctx, { categoryId: sales.id, name: "Sales" }));
    expect(renamed).toMatchObject({ id: sales.id, name: "Sales", archived: false });
    const order = await f.run((tx, ctx) => C.reorderTaskCategories(tx, ctx, { orderedIds: [sales.id] }));
    expect(order[0]!.id).toBe(sales.id);
    expect(order.map((c) => c.position)).toEqual(order.map((_, i) => i));
    expect(await code(f.run((tx, ctx) => C.updateTaskCategory(tx, ctx, { categoryId: sales.id, archived: true }), member))).toBe("forbidden");
  });

  it("editors set a task's category and hours: no task event, no forecast change; archived categories are refused", async () => {
    const cats = await f.run((tx, ctx) => C.listTaskCategories(tx, ctx));
    const design = cats.find((c) => c.name === "Design")!;
    const t = await f.run((tx, ctx) => createTask(tx, ctx, shared, { title: "Logo" }), member);
    const r = await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, categoryId: design.id, estimateHours: 3.25 }), member);
    expect(r.changed.sort()).toEqual(["categoryId", "estimateHours"]);
    expect(r.affectsForecast).toBe(false);
    expect(r.task).toMatchObject({ categoryId: design.id, estimateHours: "3.25", recurrenceId: null });
    const evs = await f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, t.id)));
    expect(evs.map((e) => e.kind)).toEqual(["created"]);
    expect(await code(f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, categoryId: design.id }), viewer))).toBe("forbidden");

    const old = await f.run((tx, ctx) => C.createTaskCategory(tx, ctx, { name: "Old kind" }));
    await f.run((tx, ctx) => C.updateTaskCategory(tx, ctx, { categoryId: old.id, archived: true }));
    expect(await code(f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, categoryId: old.id }), member))).toBe("validation");
    expect(await code(f.run((tx, ctx) => createTask(tx, ctx, shared, { title: "x", categoryId: old.id }), member))).toBe("validation");
    // Archived ones stay listed for settings, with their task count.
    const all = await f.run((tx, ctx) => C.listTaskCategories(tx, ctx, { includeArchived: true }));
    expect(all.find((c) => c.id === old.id)).toMatchObject({ archived: true, taskCount: 0 });
    expect(all.find((c) => c.id === design.id)!.taskCount).toBe(1);
  });

  it("RLS: a guest sees only categories on tasks it can read, and cannot write categories", async () => {
    const cats = await f.run((tx, ctx) => C.listTaskCategories(tx, ctx));
    const research = cats.find((c) => c.name === "Research")!;
    await f.run((tx, ctx) => createTask(tx, ctx, hidden, { title: "Secret study", categoryId: research.id }));
    const seen = await f.run((tx, ctx) => C.listTaskCategories(tx, ctx, { includeArchived: true }), guest);
    expect(seen.map((c) => c.name)).toEqual(["Design"]); // only the category of the shared project's task
    expect(await pgError(f.run((tx) => tx.insert(s.taskCategories).values({ workspaceId: f.workspaceId, name: "Guest kind" }), guest))).toMatch(/row-level security/);
    const upd = await f.run((tx) => tx.update(s.taskCategories).set({ name: "Hacked" }).where(eq(s.taskCategories.workspaceId, f.workspaceId)).returning(), guest);
    expect(upd).toHaveLength(0);
    const del = await f.run((tx) => tx.delete(s.taskCategories).where(eq(s.taskCategories.workspaceId, f.workspaceId)).returning(), guest);
    expect(del).toHaveLength(0);
  });
});

describe("recurring tasks (MATH_SPEC 21.3)", () => {
  const cal = new Calendar({ working_weekdays: [1, 2, 3, 4, 5], holidays: ["2026-12-25"] });

  it("date rules: weekly, monthly on the anchor's day (clamped), working days on the calendar; missed periods skipped", () => {
    expect(nextDueDate("2026-12-14", "weekly", 2, "2026-12-14", cal)).toBe("2026-12-28");
    expect(nextDueDate("2027-01-31", "monthly", 1, "2027-01-31", cal)).toBe("2027-02-28");
    expect(nextDueDate("2027-02-28", "monthly", 1, "2027-01-31", cal)).toBe("2027-03-31");
    expect(nextDueDate("2026-11-30", "monthly", 3, "2026-11-30", cal)).toBe("2027-02-28");
    expect(nextDueDate("2026-12-24", "working_days", 1, "2026-12-24", cal)).toBe("2026-12-28"); // skips the holiday and the weekend
    expect(skipMissed("2026-11-02", "2026-12-10", { rule: "weekly", everyN: 1, anchorDate: "2026-11-02" }, cal)).toBe("2026-12-14");
  });

  it("completing an occurrence creates the next one, a copy due one period later", async () => {
    const cats = await f.run((tx, ctx) => C.listTaskCategories(tx, ctx));
    const operate = cats.find((c) => c.name === "Operate")!;
    const people = await f.run((tx) => tx.select().from(s.people).where(and(eq(s.people.workspaceId, f.workspaceId), eq(s.people.userId, member.userId))));
    const t = await f.run(
      (tx, ctx) => createTask(tx, ctx, shared, { title: "Check backups", estimatePoints: 1, estimateHours: 0.5, categoryId: operate.id, dueDate: "2026-12-14" }, { at: new Date("2026-12-07T09:00:00Z") }),
      member,
    );
    await f.run((tx, ctx) => addAssignee(tx, ctx, { taskId: t.id, personId: people[0]!.id }), member);
    expect(await code(f.run((tx, ctx) => setTaskRecurrence(tx, ctx, { taskId: t.id, rule: "weekly" }), viewer))).toBe("forbidden");
    const series = (await f.run((tx, ctx) => setTaskRecurrence(tx, ctx, { taskId: t.id, rule: "weekly" }, { at: new Date("2026-12-07T10:00:00Z") }), member))!;
    expect(series).toMatchObject({ rule: "weekly", everyN: 1, anchorDate: "2026-12-14", nextDue: "2026-12-21", active: true, label: "Every week" });

    await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, status: "done" }, { at: new Date("2026-12-14T15:00:00Z") }), member);
    const occ = (await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId: shared }))).filter((x) => x.recurrenceId === series.id);
    expect(occ).toHaveLength(2);
    const next = occ.find((x) => x.id !== t.id)!;
    expect(next).toMatchObject({ title: "Check backups", status: "todo", dueDate: "2026-12-21", estimatePoints: "1.00", estimateHours: "0.50", categoryId: operate.id });
    expect(next.assignees.map((a) => a.id)).toEqual([people[0]!.id]);
    const after = await f.run((tx) => tx.select().from(s.taskRecurrences).where(eq(s.taskRecurrences.id, series.id)));
    expect(after[0]!.nextDue).toBe("2026-12-28");

    // A bulk move to done (check-in) also rolls the series on.
    await f.run((tx, ctx) => moveTasks(tx, ctx, shared, [{ taskId: next.id, status: "done" }], { at: new Date("2026-12-21T15:00:00Z") }), member);
    const occ3 = (await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId: shared }))).filter((x) => x.recurrenceId === series.id);
    expect(occ3.map((x) => x.dueDate).sort()).toEqual(["2026-12-14", "2026-12-21", "2026-12-28"]);

    // The daily job: nothing is due yet; once the open occurrence's due date arrives it adds the next one, once.
    expect(await f.run((tx) => runRecurrences(tx, f.workspaceId, new Date("2026-12-27T01:00:00Z")))).toBe(0);
    expect(await f.run((tx) => runRecurrences(tx, f.workspaceId, new Date("2026-12-28T01:00:00Z")))).toBe(1);
    expect(await f.run((tx) => runRecurrences(tx, f.workspaceId, new Date("2026-12-28T02:00:00Z")))).toBe(0);
    const occ4 = (await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId: shared }))).filter((x) => x.recurrenceId === series.id);
    expect(occ4.map((x) => x.dueDate).sort()).toEqual(["2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04"]);
    const sys = await f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, occ4.find((x) => x.dueDate === "2027-01-04")!.id)));
    expect(sys.every((e) => e.source === "system" && e.actorUserId === null)).toBe(true);

    // A series idle for weeks skips the missed periods.
    expect(await f.run((tx) => runRecurrences(tx, f.workspaceId, new Date("2027-01-20T01:00:00Z")))).toBe(1);
    const dues = (await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId: shared }))).filter((x) => x.recurrenceId === series.id).map((x) => x.dueDate);
    expect(dues).toContain("2027-01-25");
    expect(dues).not.toContain("2027-01-11");

    // Stopping keeps the tasks and creates nothing more.
    const stopped = await f.run((tx, ctx) => setTaskRecurrence(tx, ctx, { taskId: t.id, rule: null }), member);
    expect(stopped?.active).toBe(false);
    expect(await f.run((tx) => runRecurrences(tx, f.workspaceId, new Date("2027-03-01T01:00:00Z")))).toBe(0);
  });

  it("RLS: a guest sees only the series of projects shared with it", async () => {
    const t = await f.run((tx, ctx) => createTask(tx, ctx, hidden, { title: "Hidden weekly", dueDate: "2026-12-14" }));
    await f.run((tx, ctx) => setTaskRecurrence(tx, ctx, { taskId: t.id, rule: "monthly" }));
    const all = await f.run((tx) => tx.select().from(s.taskRecurrences));
    const mine = await f.run((tx) => tx.select().from(s.taskRecurrences), guest);
    expect(all.some((r) => r.projectId === hidden)).toBe(true);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.projectId === shared)).toBe(true);
  });
});

describe("CSV columns category and estimate_hours", () => {
  it("parse, preview new categories, commit (creating them) and round trip through the export", async () => {
    const project = (await newProject(f, { name: "CSV kinds" })).id;
    const csv = ["title,category,estimate_hours", "Draft post,write,1.5", "Call vendor,Vendor calls,2h", "Bad hours,Build,1.234", "Plain,,"].join("\n");
    const parsed = parseTaskCsv(csv);
    expect(parsed.columns).toMatchObject({ title: 0, category: 1, estimate_hours: 2 });
    expect(parsed.rows.map((r) => [r.category, r.estimateHours])).toEqual([
      ["write", 1.5],
      ["Vendor calls", 2],
      ["Build", null],
      [null, null],
    ]);
    expect(parsed.rows[2]!.errors[0]).toMatch(/more than two decimals/);
    const preview = await f.run((tx, ctx) => previewTaskCsv(tx, ctx, { projectId: project, csv }));
    expect(preview.newCategories).toEqual(["Vendor calls"]);
    const r = await f.run((tx, ctx) => commitTaskCsv(tx, ctx, { projectId: project, csv, onError: "skip" }));
    expect(r).toMatchObject({ imported: 3, skipped: 1, createdCategories: 1 });
    const cats = await f.run((tx, ctx) => C.listTaskCategories(tx, ctx));
    const byName = new Map(cats.map((c) => [c.name, c.id]));
    const tasks = await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId: project }));
    const get = (title: string) => tasks.find((t) => t.title === title)!;
    expect(get("Draft post")).toMatchObject({ categoryId: byName.get("Write"), estimateHours: "1.50" });
    expect(get("Call vendor")).toMatchObject({ categoryId: byName.get("Vendor calls"), estimateHours: "2.00" });
    expect(get("Plain")).toMatchObject({ categoryId: null, estimateHours: null });

    const out = await f.run((tx, ctx) => exportProjectCsv(tx, ctx, project));
    const header = out.csv.split("\r\n")[0]!.split(",");
    expect(header.slice(0, 9)).toEqual(["title", "status", "points", "size", "assignee", "due", "milestone", "category", "estimate_hours"]);
    const again = (await newProject(f, { name: "CSV kinds again" })).id;
    const r2 = await f.run((tx, ctx) => commitTaskCsv(tx, ctx, { projectId: again, csv: out.csv, onError: "abort" }));
    expect(r2.createdCategories).toBe(0);
    const back = await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId: again }));
    const pick = (xs: typeof back) => xs.map((t) => [t.title, t.categoryId, t.estimateHours]).sort();
    expect(pick(back)).toEqual(pick(tasks));
  });

  it("a guest editor's unknown category names are left empty (guests cannot create categories)", async () => {
    const csv = ["title,category", "Guest task,Brand new kind", "Guest design,Design"].join("\n");
    const p = await f.run((tx, ctx) => previewTaskCsv(tx, ctx, { projectId: shared, csv }), guest);
    expect(p.newCategories).toEqual([]);
  });
});
