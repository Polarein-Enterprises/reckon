import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "../../src/db/client";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { loadForecastRecords } from "../../src/server/services/calibration";
import { getProjectMetrics, recomputeProjectInTx } from "../../src/server/services/forecast";
import { getProjectView } from "../../src/server/services/project-view";
import { createProject } from "../../src/server/services/projects";
import { START_TEXT_DAYS } from "../../src/server/services/start-inputs";
import { runDailySnapshots } from "../../src/server/services/snapshots";
import { createTask, updateTask } from "../../src/server/services/tasks";
import { taskDraft } from "../../src/server/services/schemas";
import { updateWorkspaceSettings } from "../../src/server/services/workspace";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

const NOW = new Date("2026-12-11T15:00:00Z");
const at = (d: string, h = 10) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00Z`);

/** Ten tasks since 30 Nov, two done and two started: too little for the release model or the Monte Carlo of 7.1. */
async function young(f: Fixture): Promise<string> {
  return f.run(async (tx, ctx) => {
    const { project } = await createProject(tx, ctx, { name: "Young", progressMethod: "weighted_effort", startDate: "2026-11-30", targetDate: "2027-02-26" } as never, { at: at("2026-11-30", 8) });
    for (let i = 0; i < 10; i++) {
      const t = await createTask(tx, ctx, project.id, taskDraft.parse({ title: `Task ${i}`, dueDate: i === 2 ? "2026-12-31" : null }), { at: at("2026-11-30", 9) });
      if (i < 4) await updateTask(tx, ctx, { taskId: t.id, status: "in_progress" }, { at: at("2026-12-02", 9 + i) });
      if (i < 2) await updateTask(tx, ctx, { taskId: t.id, status: "done" }, { at: at("2026-12-08", 9 + i) });
    }
    return project.id;
  });
}

afterAll(closeDb);

describe("trained predictions in the app (MATH_SPEC 28)", () => {
  it("are on by default, go back to the previous method with the setting, and never share a cache entry or a calibration record", async () => {
    const f = await newFixture("ml-pred");
    const id = await young(f);
    const get = () => f.run((tx) => getProjectMetrics(tx, id, { now: NOW }));
    const ml = await get();
    expect(ml.metrics.forecast.primary).toBe("monte_carlo");
    expect(ml.metrics.forecast.monte_carlo).toMatchObject({ available: true, model: "pace" });
    expect(ml.summary.forecast.methodName).toBe("Finish date at this pace");
    const view = await f.run((tx, ctx) => getProjectView(tx, ctx, id, { now: NOW, persist: false }));
    const due = Object.values(view.taskSignals).find((x) => x.dueChance);
    expect(due!.dueChance).toMatchObject({ status: "estimated", source: "learned", interval: null });
    expect(due!.dueChance!.explanation).toContain("model trained on finished tasks");
    await f.run((tx) => recomputeProjectInTx(tx, id, { now: NOW }));

    await f.run((tx, ctx) => updateWorkspaceSettings(tx, ctx, { mlPredictions: false }));
    const old = await get();
    expect(old.computed).toBe(true);
    expect(old.hash).not.toBe(ml.hash);
    expect(old.metrics.forecast.monte_carlo).not.toMatchObject({ model: "pace" });

    // Finish the project: only records made the way the workspace predicts now count.
    const [snap] = await f.run((tx) => tx.select().from(s.progressSnapshots).where(and(eq(s.progressSnapshots.projectId, id), eq(s.progressSnapshots.date, "2026-12-11"))));
    expect(snap!.details).toMatchObject({ prediction: "ml", finishModel: "pace" });
    await f.run(async (tx) => {
      const { id: _id, ...row } = snap as Record<string, unknown> & { id?: string };
      const base = { ...row, details: { finished: null } } as never as typeof s.progressSnapshots.$inferInsert;
      await tx.insert(s.progressSnapshots).values({ ...base, date: "2026-12-10" }); // as written before 2.0.0
      await tx.insert(s.progressSnapshots).values({ ...base, date: "2026-12-30", forecastPrimary: "done", details: { finished: "2026-12-30" } });
    });
    const made = async () => (await f.run((tx) => loadForecastRecords(tx, f.workspaceId))).map((r) => r.made_on);
    expect(await made()).toEqual(["2026-12-10"]);
    await f.run((tx, ctx) => updateWorkspaceSettings(tx, ctx, { mlPredictions: true }));
    expect(await made()).toEqual(["2026-12-11"]);
    // 2.2.0: judged by the day as many tasks were finished as were open, not by the end of the project; 2.1.0 rows never count.
    await f.run(async (tx) => {
      const { id: _id, ...row } = snap as Record<string, unknown> & { id?: string };
      const base = row as never as typeof s.progressSnapshots.$inferInsert;
      await tx.insert(s.progressSnapshots).values({ ...base, date: "2026-12-09", details: { prediction: "ml", finishModel: "any_stage" } });
      await tx.insert(s.progressSnapshots).values({ ...base, date: "2026-12-21", tasksDone: snap!.tasksTotal, details: { finished: null } });
    });
    const records = await f.run((tx) => loadForecastRecords(tx, f.workspaceId));
    expect(records.map((r) => [r.made_on, r.actual_finish])).toEqual([["2026-12-11", "2026-12-21"]]);
  });

  it("a date is not kept when the rest of the work was cancelled long after it", async () => {
    const f = await newFixture("ml-cancelled");
    const run = <T>(fn: Parameters<typeof withWorkspace<T>>[1]) => withWorkspace({ workspaceId: f.workspaceId, userId: null }, fn);
    const { id, tasks } = await f.run(async (tx, ctx) => {
      const { project } = await createProject(tx, ctx, { name: "Cancelled", progressMethod: "weighted_effort", startDate: "2026-11-02", targetDate: "2027-03-01" } as never, { at: at("2026-11-02", 8) });
      const tasks: string[] = [];
      for (let i = 0; i < 15; i++) {
        const t = await createTask(tx, ctx, project.id, taskDraft.parse({ title: `T${i}` }), { at: at("2026-11-02", 9) });
        tasks.push(t.id);
        if (i < 5) await updateTask(tx, ctx, { taskId: t.id, status: "in_progress" }, { at: at(`2026-11-0${3 + i}`) });
        if (i < 5) await updateTask(tx, ctx, { taskId: t.id, status: "done" }, { at: at(`2026-11-${10 + i}`) });
      }
      return { id: project.id, tasks };
    });
    const snapshot = (d: string) => run((tx) => recomputeProjectInTx(tx, id, { now: at(d, 15) }));
    await snapshot("2026-11-20");
    await f.run(async (tx, ctx) => {
      for (const t of tasks.slice(5, 10)) await updateTask(tx, ctx, { taskId: t, status: "done" }, { at: at("2026-11-24") });
    });
    await snapshot("2026-11-24");
    await f.run(async (tx, ctx) => {
      for (const t of tasks.slice(10)) await updateTask(tx, ctx, { taskId: t, status: "cancelled" }, { at: at("2027-06-15") });
    });
    await snapshot("2027-06-15");
    const records = await f.run((tx) => loadForecastRecords(tx, f.workspaceId));
    expect(records.map((r) => [r.made_on, r.actual_finish])).toEqual([["2026-11-20", "2027-06-15"], ["2026-11-24", "2027-06-15"]]);
    expect(records.every((r) => (r.p85_date ?? "9") < "2027-06-15")).toBe(true); // both dates were missed
  });

  it("a new version of the rules sends no health alert, a real change does", async () => {
    const f = await newFixture("ml-alert");
    const id = await young(f);
    const run = (d: string) => withWorkspace({ workspaceId: f.workspaceId, userId: null }, (tx) => recomputeProjectInTx(tx, id, { now: at(d, 15) }));
    const before = async (health: "on_track" | "off_track", version: string | null) =>
      f.run((tx) => tx.execute(sql`update progress_snapshots set health = ${health}, spec_version = coalesce(${version}, spec_version) where project_id = ${id}`));
    const { health } = await run("2026-12-10");
    const other = health === "off_track" ? "on_track" : "off_track";
    expect(["on_track", "at_risk", "off_track"]).toContain(health);
    await before(other, "2.1.0");
    expect((await run("2026-12-11")).healthChange).toBeNull();
    await f.run((tx) => tx.execute(sql`delete from progress_snapshots where project_id = ${id} and date < '2026-12-11'`));
    await before(other, null);
    expect((await run("2026-12-14")).healthChange).toMatchObject({ from: other });
  });

  it("the daily job erases start-day text kept too long, also in a workspace whose snapshots fail", async () => {
    const f = await newFixture("ml-expire");
    const { id: projectId } = await newProject(f);
    const t = await f.run((tx, ctx) => createTask(tx, ctx, projectId, taskDraft.parse({ title: "Kept text" })));
    await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, status: "in_progress" }));
    const row = async () => (await f.run((tx) => tx.select().from(s.taskStartInputs).where(eq(s.taskStartInputs.taskId, t.id))))[0]!;
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const age = async (days: number) => {
      await owner`alter table task_start_inputs disable trigger task_start_inputs_frozen`;
      try {
        await f.run((tx) => tx.execute(sql`update task_start_inputs set captured_at = now() - make_interval(hours => ${days * 24 + 1}) where task_id = ${t.id}`));
      } finally {
        await owner`alter table task_start_inputs enable trigger task_start_inputs_frozen`;
      }
    };
    // Nothing recomputes an archived project.
    await f.run((tx) => tx.execute(sql`update projects set archived_at = now() where id = ${projectId}`));
    const settings = (v: string) => f.run((tx) => tx.execute(sql`update workspaces set settings = ${v}::jsonb where id = ${f.workspaceId}`));
    const job = () => runDailySnapshots({ force: true, workspaceId: f.workspaceId });
    try {
      await age(START_TEXT_DAYS - 1);
      expect((await job()).failures).toBe(0);
      expect((await row()).title).toBe("Kept text");
      await age(START_TEXT_DAYS);
      await settings('{"timezone": 7}');
      await job();
      expect(await row()).toMatchObject({ title: null, description: null });
    } finally {
      await settings("{}");
      await owner.end({ timeout: 5 });
    }
  });

  it("the daily snapshots of a healthy workspace are written whatever is wrong with another one", async () => {
    const pair = [await newFixture("ml-snap-a"), await newFixture("ml-snap-b")];
    // The job works through the workspaces in this order: break the first of the two, check the second.
    const order = Array.from(await getDb().execute<{ id: string }>(sql`select t.id from app_list_workspace_ids() as t(id)`)).map((r) => r.id);
    const [bad, good] = pair.sort((a, b) => order.indexOf(a.workspaceId) - order.indexOf(b.workspaceId)) as [Fixture, Fixture];
    const id = await young(good);
    const write = (v: string) => bad.run((tx) => tx.execute(sql`update workspaces set settings = ${v}::jsonb where id = ${bad.workspaceId}`));
    try {
      await write('"not an object"');
      const r = await runDailySnapshots({ now: NOW, force: true });
      expect(r.failures).toBeGreaterThanOrEqual(1);
      const rows = await good.run((tx) => tx.select({ date: s.progressSnapshots.date }).from(s.progressSnapshots).where(eq(s.progressSnapshots.projectId, id)));
      expect(rows.map((x) => x.date)).toContain("2026-12-11");
    } finally {
      await write("{}"); // other files share this database
    }
  });
});
