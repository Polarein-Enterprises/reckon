import {
  ageingWip,
  Calendar,
  changePoints,
  classSamples,
  computeProjectMetrics,
  criticalPath,
  dayNum,
  MILESTONE_FACTOR,
  milestoneForecast,
  Project,
  SPEC_VERSION,
  taskChance,
  throughputPredictability,
  workConcentration,
  workspaceFactor,
  type ForecastRecord,
} from "@reckon/metrics";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { getCalibration, refreshWorkspaceCalibration } from "../../src/server/services/calibration";
import { recomputeProjectInTx } from "../../src/server/services/forecast";
import { buildProjectInput } from "../../src/server/services/metrics-input";
import { createMilestone } from "../../src/server/services/milestones";
import {
  changePointsDTO,
  computeProjectMeasures,
  concentrationDTO,
  criticalPathDTO,
  loadPoolInputs,
  milestoneRowDTO,
  milestoneSummaryDTO,
  needsPool,
  predictabilityDTO,
  taskSignalsDTO,
  windowDates,
} from "../../src/server/services/project-measures";
import { getProjectView } from "../../src/server/services/project-view";
import { createProject } from "../../src/server/services/projects";
import { createMilestoneInput, taskDraft } from "../../src/server/services/schemas";
import { addAssignee, addDependency, createTask, updateTask } from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

/** Friday 11 Dec 2026, 15:00 UTC (workspaces default to UTC). */
const NOW = new Date("2026-12-11T15:00:00Z");
const TODAY = "2026-12-11";
const at = (d: string, h = 10) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00Z`);

/** Working days back from `d` (Mon-Fri, no holidays). */
const cal = new Calendar({});
const back = (d: string, n: number) => {
  let x = dayNum(d);
  for (let k = 0; k < n; ) {
    x -= 1;
    if (cal.isWorkingDay(x)) k++;
  }
  return new Date(x * 86_400_000).toISOString().slice(0, 10);
};

interface Built {
  projectId: string;
  poolProjectId: string;
  ms: { m1: string; m2: string };
  open: Record<"o1" | "o2" | "o3" | "o4" | "o5" | "o6" | "o7", string>;
}

/** Done dates of the main project (size M, cycle 3 working days each); Ana did 9, Ben 5. */
const DONE = ["2026-10-13", "2026-10-16", "2026-10-22", "2026-10-28", "2026-11-03", "2026-11-06", "2026-11-12", "2026-11-18", "2026-11-20", "2026-11-25", "2026-11-27", "2026-12-02", "2026-12-07", "2026-12-10"];
/** Done dates of the other project (size L, cycle 5 to 9 working days): the fallback pool for L. */
const POOL_DONE = ["2026-10-09", "2026-10-15", "2026-10-21", "2026-10-27", "2026-11-02", "2026-11-05", "2026-11-11", "2026-11-17", "2026-11-23", "2026-11-30", "2026-12-04", "2026-12-08"];

/**
 * Project "Measures" (started 1 Sep 2026): milestones Beta (due 18 Dec) and Launch (due 29 Jan 2027); 14 finished M
 * tasks (6 in Beta), and open work: o1, o2 in Beta (o2 started 23 Nov: open 15 working days), o3 and o4 (size L, no L history
 * in this project) in Launch, o5 -> o3 and o6 -> o5 dependencies, o7 unplanned. Project "History" has 12 finished L tasks.
 * `daysBack(i)`: how many working days before its done date finished M task i started (default 2, a cycle of 3 days).
 */
async function build(f: Fixture, daysBack: (i: number) => number = () => 2): Promise<Built> {
  return f.run(async (tx, ctx) => {
    const { project } = await createProject(tx, ctx, { name: "Measures", progressMethod: "weighted_effort", startDate: "2026-09-01" } as never, { at: at("2026-09-01", 8) });
    const { project: pool } = await createProject(tx, ctx, { name: "History", progressMethod: "weighted_effort", startDate: "2026-09-01" } as never, { at: at("2026-09-01", 8) });
    const m1 = (await createMilestone(tx, ctx, createMilestoneInput.parse({ projectId: project.id, name: "Beta", dueDate: "2026-12-18" }))).id;
    const m2 = (await createMilestone(tx, ctx, createMilestoneInput.parse({ projectId: project.id, name: "Launch", dueDate: "2027-01-29" }))).id;
    const mk = async (projectId: string, title: string, size: "M" | "L", milestoneId: string | null, dueDate: string | null = null) =>
      (await createTask(tx, ctx, projectId, taskDraft.parse({ title, size, milestoneId, dueDate }), { at: at("2026-09-02", 9) })).id;
    const run = async (id: string, start: string, done?: string) => {
      await updateTask(tx, ctx, { taskId: id, status: "in_progress" }, { at: at(start, 9) });
      if (done) await updateTask(tx, ctx, { taskId: id, status: "done" }, { at: at(done, 16) });
    };
    for (const [i, d] of DONE.entries()) {
      const id = await mk(project.id, `Done ${i}`, "M", i < 6 ? m1 : null);
      await run(id, back(d, daysBack(i)), d);
      await addAssignee(tx, ctx, { taskId: id, name: i % 3 === 2 ? "Ben" : "Ana" }, { at: at("2026-09-03") });
    }
    for (const [i, d] of POOL_DONE.entries()) {
      const id = await mk(pool.id, `L ${i}`, "L", null);
      await run(id, back(d, 4 + (i % 5)), d);
    }
    // Open M work, so that this project's median is M and its finished L tasks are size class L.
    for (let i = 0; i < 13; i++) await mk(pool.id, `Open ${i}`, "M", null);
    const o1 = await mk(project.id, "o1", "M", m1, "2026-12-16");
    await run(o1, "2026-12-07");
    await addAssignee(tx, ctx, { taskId: o1, name: "Ana" }, { at: at("2026-12-07") });
    const o2 = await mk(project.id, "o2", "M", m1, "2026-12-14");
    await run(o2, "2026-11-23");
    const o3 = await mk(project.id, "o3", "M", m2, "2027-01-15");
    await run(o3, "2026-12-09");
    const o4 = await mk(project.id, "o4", "L", m2, "2026-12-23");
    await run(o4, "2026-12-02");
    const o5 = await mk(project.id, "o5", "M", m2);
    const o6 = await mk(project.id, "o6", "M", m2);
    const o7 = await mk(project.id, "o7", "M", null);
    await addDependency(tx, ctx, { taskId: o5, dependsOnTaskId: o3 });
    await addDependency(tx, ctx, { taskId: o6, dependsOnTaskId: o5 });
    return { projectId: project.id, poolProjectId: pool.id, ms: { m1, m2 }, open: { o1, o2, o3, o4, o5, o6, o7 } };
  });
}

let f: Fixture;
let main: Built;
afterAll(closeDb);
beforeAll(async () => {
  f = await newFixture("m4m");
  main = await build(f);
}, 120_000);

const json = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe("project measures DTO = engine on the input built from the database", () => {
  it("milestones, predictability, change points, critical path, concentration and per-task signals", async () => {
    const v = await f.run((tx, ctx) => getProjectView(tx, ctx, main.projectId, { now: NOW, persist: false }));
    const b = await f.run((tx) => buildProjectInput(tx, main.projectId, undefined, { now: NOW }));
    const other = await f.run((tx) => buildProjectInput(tx, main.poolProjectId, undefined, { now: NOW }));
    const m = computeProjectMetrics(b.input);
    expect(b.input.dependencies).toEqual([
      { task_id: main.open.o5, depends_on_task_id: main.open.o3 },
      { task_id: main.open.o6, depends_on_task_id: main.open.o5 },
    ].sort((x, y) => (x.task_id < y.task_id ? -1 : 1)));

    const ms = v.measures!;
    expect(ms.specVersion).toBe(SPEC_VERSION);

    // 19.3: per milestone, P50/P85/P95 and "P85 after the milestone date"; the default factor read from the engine.
    const mf = milestoneForecast(b.input);
    expect(mf.available).toBe(true);
    expect(ms.milestoneForecast).toEqual(milestoneSummaryDTO(mf, b.milestoneCalibration));
    expect(ms.milestoneForecast.factor).toMatchObject({ value: MILESTONE_FACTOR.toString(), source: "default" });
    for (const row of mf.milestones) {
      const view = v.milestones.find((x) => x.id === row.milestone_id)!;
      expect(view.forecast).toEqual(milestoneRowDTO(row));
      expect(view.forecastDate).toBe(row.p85_date);
      expect(JSON.stringify({ ...view, forecastNote: null })).not.toMatch(/chance/i); // no percentage per milestone; the shared note explains the date
    }
    expect(v.milestones.find((x) => x.id === main.ms.m1)!.forecast!.p85AfterDue).not.toBeNull();
    expect(new Set(v.milestones.map((x) => x.forecastNote)).size).toBe(1);
    expect(v.milestones[0]!.forecastNote).toMatch(/at this pace there are 17 chances in 20 that as much work as is open in it now is finished by then/);

    // 19.4 and 19.5 (change points on the same daily counts the risks use).
    expect(ms.predictability).toEqual(predictabilityDTO(throughputPredictability(b.input)));
    const cp = changePoints({ counts: [...m.throughput.done_items] });
    expect(ms.changePoints).toEqual(changePointsDTO(cp, windowDates(m, b.input.calendar)));
    expect(ms.changePoints.days).toBe(m.throughput.done_items.length);

    // 20.3 from task_dependencies: o3 -> o5 -> o6.
    const titles = new Map(b.rows.tasks.map((t) => [t.id, t.title]));
    const crit = criticalPath(b.input);
    expect(ms.criticalPath).toEqual(criticalPathDTO(crit, titles));
    expect(ms.criticalPath.status.available).toBe(true);
    expect(ms.criticalPath.chain.map((c) => c.title)).toEqual(["o3", "o5", "o6"]);

    // 20.2 by person, with names.
    const names = new Map(v.contributors.map((c) => [c.personId, c.displayName]));
    expect(ms.concentration).toEqual(concentrationDTO(workConcentration({ project: b.input }), names));
    expect(ms.concentration.people.map((p) => p.displayName).sort()).toEqual(["Ana", "Ben"]);

    // 19.1 / 19.2: the engine on this project plus the workspace's other project (canonical inputs of both).
    const risk = { project_id: main.projectId, projects: [b.input, other.input] };
    const chance = taskChance(risk);
    const ageing = ageingWip(risk);
    expect(v.taskSignals).toEqual(taskSignalsDTO(chance, ageing));
    expect(Object.keys(v.taskSignals).sort()).toEqual([main.open.o1, main.open.o2, main.open.o3, main.open.o4].sort());
    // o4 is size L: none of the workspace's L tasks took longer than its age, so its history has no answer (19.1) and the
    // trained model gives the chance (28.1). The others are read from the history, which proved closer (below).
    expect(v.taskSignals[main.open.o4]!.dueChance).toMatchObject({ status: "estimated", source: "learned" });
    const classic = taskChance({ ...risk, projects: risk.projects.map((p) => ({ ...p, settings: { ...p.settings, mc: { prediction: "classic" as const } } })) });
    expect(classic.tasks.find((t) => t.task_id === main.open.o4)).toMatchObject({ source: "workspace", status: "older_than_history" });
    // Every finished M task took exactly 3 days, so on the tasks that could be checked the workspace's own history was
    // far closer than the learned model, and the track-record switch (MATH_SPEC 27.2.4) hands ageing to it: this
    // project's for M, the workspace's for o4. The next test has a history that does not switch.
    const record = ageing.track_record!;
    expect(record).toMatchObject({ tasks: 15, switched: true });
    expect(record.history_abs_error * 2).toBeLessThanOrEqual(record.learned_abs_error);
    for (const k of ["o1", "o2", "o3"] as const) expect(v.taskSignals[main.open[k]]!.ageing).toMatchObject({ source: "project", p50Days: 3, p85Days: 3 });
    expect(v.taskSignals[main.open.o4]!.ageing.source).toBe("workspace");
    for (const sig of Object.values(v.taskSignals)) if (sig.dueChance) expect(sig.dueChance.text).not.toMatch(/%/);
    expect(ms.ageing).toEqual({ items: ageing.ageing_items, taskIds: ageing.tasks.filter((t) => t.ageing).map((t) => t.task_id) });
    // o2 (open 15 working days) is past the 3 days every M task here took.
    expect(v.taskSignals[main.open.o2]!.ageing).toMatchObject({ ageDays: 15, band: "above_p85" });
    expect(ms.ageing.taskIds).toContain(main.open.o2);
    const counted = ms.dueRisk.unlikely + ms.dueRisk.tossUp + ms.dueRisk.likely + ms.dueRisk.overdue;
    expect(counted).toBe(chance.tasks.filter((t) => t.status === "overdue" || t.band !== null).length);
  });

  it("ageing comes from the learned duration model when the workspace's own history is not clearly better (27.2, 27.2.4)", async () => {
    const g = await newFixture("m4m-learned");
    const p = await build(g, (i) => [1, 9, 3, 14, 0, 6, 11][i % 7]!);
    const v = await g.run((tx, ctx) => getProjectView(tx, ctx, p.projectId, { now: NOW, persist: false }));
    const b = await g.run((tx) => buildProjectInput(tx, p.projectId, undefined, { now: NOW }));
    const other = await g.run((tx) => buildProjectInput(tx, p.poolProjectId, undefined, { now: NOW }));
    const risk = { project_id: p.projectId, projects: [b.input, other.input] };
    const ageing = ageingWip(risk);
    // Enough tasks to judge, and the workspace's own history did not halve the learned model's error.
    expect(ageing.track_record!.tasks).toBeGreaterThanOrEqual(10);
    expect(ageing.track_record!.switched).toBe(false);
    expect(v.taskSignals).toEqual(taskSignalsDTO(taskChance(risk), ageing));
    expect(Object.keys(v.taskSignals).sort()).toEqual([p.open.o1, p.open.o2, p.open.o3, p.open.o4].sort());
    for (const sig of Object.values(v.taskSignals)) expect(sig.ageing.source).toBe("learned");
    // The due-date chance comes from the same model (28.1): no sample size, no interval.
    expect(v.taskSignals[p.open.o4]!.dueChance).toMatchObject({ source: "learned", interval: null });
    // o2 (open 15 working days) is past the learned P50 but inside the learned P85.
    const o2 = v.taskSignals[p.open.o2]!.ageing;
    expect(o2.band).toBe("p50_to_p85");
    expect(o2.ageDays).toBeGreaterThan(o2.p50Days!);
    expect(o2.ageDays).toBeLessThanOrEqual(o2.p85Days!);
  }, 60_000);

  it("the fallback pool read in one query has the same size-class samples as the other project's canonical input", async () => {
    const b = await f.run((tx) => buildProjectInput(tx, main.projectId, undefined, { now: NOW }));
    const other = await f.run((tx) => buildProjectInput(tx, main.poolProjectId, undefined, { now: NOW }));
    expect(needsPool(b.input)).toBe(true);
    const pool = await f.run((tx) => loadPoolInputs(tx, b));
    expect(pool.map((p) => p.project.id)).toEqual([main.poolProjectId]);
    expect(classSamples(new Project(pool[0]!))).toEqual(classSamples(new Project(other.input)));
  });

  it("measures: false (the team view) skips them; the milestone note says so", async () => {
    const v = await f.run((tx, ctx) => getProjectView(tx, ctx, main.projectId, { now: NOW, persist: false, measures: false }));
    expect(v.measures).toBeNull();
    expect(v.taskSignals).toEqual({});
    expect(v.milestones.every((x) => x.forecast === null && x.forecastDate === null)).toBe(true);
    expect(v.milestones[0]!.forecastNote).toMatch(/not forecast individually/);
  });

  it("the recompute job stores the measures with the metrics and records today's milestone forecasts", async () => {
    const r = await f.run((tx) => recomputeProjectInTx(tx, main.projectId, { now: NOW }));
    const b = await f.run((tx) => buildProjectInput(tx, main.projectId, undefined, { now: NOW }));
    expect(r.hash).toBe(b.hash);
    const m = computeProjectMetrics(b.input);
    const [row] = await f.run((tx) =>
      tx.select().from(s.projectForecasts).where(and(eq(s.projectForecasts.projectId, main.projectId), eq(s.projectForecasts.inputHash, b.hash))),
    );
    expect(row!.measures).toEqual(json(computeProjectMeasures(b.input, m, b.hash)));

    const mf = milestoneForecast(b.input);
    const stored = await f.run((tx) => tx.select().from(s.milestoneForecasts).where(eq(s.milestoneForecasts.projectId, main.projectId)));
    const want = mf.milestones.filter((x) => x.status === "forecast");
    expect(r.milestoneForecasts).toBe(want.length);
    expect(stored).toHaveLength(want.length);
    for (const w of want) {
      expect(stored.find((x) => x.milestoneId === w.milestone_id)).toMatchObject({
        madeOn: TODAY,
        dueDate: w.due_date,
        p85DaysRaw: w.p85_days_raw,
        p85Days: w.p85_days,
        p85Date: w.p85_date,
        factor: mf.calibration_factor,
        inputHash: b.hash,
        specVersion: SPEC_VERSION,
        actualFinish: null,
        actualDays: null,
      });
    }
    // The page now reads the stored measures.
    const v = await f.run((tx, ctx) => getProjectView(tx, ctx, main.projectId, { now: NOW, persist: false }));
    expect(v.measures!.source).toBe("cache");
  });
});

describe("milestone outcomes", () => {
  it("fills the actual finish when every work item is done, and clears it on a reopen", async () => {
    const g = await newFixture("m4m-out");
    const p = await build(g);
    // Launch gets a date only once a first task of its own is finished (28.2.3).
    await g.run((tx, ctx) => updateTask(tx, ctx, { taskId: p.open.o4, status: "done" }, { at: at(TODAY, 10) }));
    await g.run((tx) => recomputeProjectInTx(tx, p.projectId, { now: NOW }));
    const finish = "2026-12-16";
    await g.run(async (tx, ctx) => {
      for (const id of [p.open.o1, p.open.o2]) await updateTask(tx, ctx, { taskId: id, status: "done" }, { at: at(finish, 12) });
    });
    await g.run((tx) => recomputeProjectInTx(tx, p.projectId, { now: at(finish, 18) }));
    const rows = await g.run((tx) => tx.select().from(s.milestoneForecasts).where(eq(s.milestoneForecasts.projectId, p.projectId)));
    const beta = rows.filter((r) => r.milestoneId === p.ms.m1);
    // Beta was forecast on 11 Dec only (no open work on the 16th).
    expect(beta.map((r) => r.madeOn)).toEqual([TODAY]);
    expect(beta[0]).toMatchObject({ actualFinish: finish, actualDays: cal.between(dayNum(TODAY), dayNum(finish)) });
    expect(beta[0]!.actualDays).toBe(3);
    const launch = rows.filter((r) => r.milestoneId === p.ms.m2).map((r) => r.madeOn).sort();
    expect(launch).toEqual([TODAY, finish]);
    expect(rows.filter((r) => r.milestoneId === p.ms.m2).every((r) => r.actualFinish === null)).toBe(true);

    await g.run((tx, ctx) => updateTask(tx, ctx, { taskId: p.open.o1, status: "in_progress" }, { at: at("2026-12-17", 9) }));
    await g.run((tx) => recomputeProjectInTx(tx, p.projectId, { now: at("2026-12-17", 18) }));
    const after = await g.run((tx) => tx.select().from(s.milestoneForecasts).where(and(eq(s.milestoneForecasts.milestoneId, p.ms.m1), eq(s.milestoneForecasts.madeOn, TODAY))));
    expect(after[0]).toMatchObject({ actualFinish: null, actualDays: null });
  }, 60_000);
});

describe("workspace milestone factor (19.3 fitted as in 7.6)", () => {
  let g: Fixture;
  let projects: { id: string }[];
  let guest: Ctx;
  beforeAll(async () => {
    g = await newFixture("m4m-fit");
    projects = [];
    for (let i = 0; i < 5; i++) projects.push(await newProject(g, { name: `Fit ${i}`, startDate: "2026-09-01" } as never));
    guest = await g.addMember("guest");
    await g.run((tx, ctx) => tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId: projects[0]!.id, userId: guest.userId, role: "viewer" }));
    await g.run(async (tx: Tx) => {
      let k = 0;
      for (const p of projects) {
        for (let j = 0; j < 7; j++, k++) {
          const milestoneId = randomUUID();
          await tx.insert(s.milestones).values({ workspaceId: g.workspaceId, id: milestoneId, projectId: p.id, name: `M${j}`, dueDate: "2026-12-31" });
          const row = {
            workspaceId: g.workspaceId,
            projectId: p.id,
            milestoneId,
            madeOn: "2026-10-05",
            dueDate: "2026-12-31",
            p85DaysRaw: 10,
            p85Days: 19,
            p85Date: "2026-11-02",
            factor: "19/10",
            inputHash: "h",
            specVersion: SPEC_VERSION,
            actualFinish: "2026-12-01",
            actualDays: 6 + ((k * 7) % 23),
          };
          await tx.insert(s.milestoneForecasts).values(row);
          // A second forecast in the same ISO week: the engine keeps the earliest only.
          if (j === 0) await tx.insert(s.milestoneForecasts).values({ ...row, madeOn: "2026-10-06", actualDays: 999 });
        }
      }
    });
  });

  it("refresh stores the engine's fit; the next forecast uses it", async () => {
    const stored = await g.run((tx) => tx.select().from(s.milestoneForecasts));
    const kept: ForecastRecord[] = stored
      .filter((r) => r.madeOn === "2026-10-05")
      .map((r) => ({ project_id: r.projectId, made_on: r.madeOn, p85_date: r.p85Date, p85_days_raw: r.p85DaysRaw, actual_finish: r.actualFinish, actual_days: r.actualDays }));
    expect(kept).toHaveLength(35);
    const want = workspaceFactor(kept);
    expect(want).not.toBeNull();

    const cal1 = await g.run((tx) => refreshWorkspaceCalibration(tx, g.workspaceId));
    expect(cal1.milestoneFactor).toEqual({ value: want, source: "workspace", label: "from 35 of your milestone forecasts", forecasts: 35, projects: 5 });
    expect((await g.run((tx) => getCalibration(tx, g.workspaceId))).milestoneFactor.value).toBe(want);

    const b = await g.run((tx) => buildProjectInput(tx, projects[0]!.id, undefined, { now: NOW }));
    expect(b.input.settings?.mc?.milestone_factor).toBe(want);
    expect(b.milestoneCalibration).toEqual({ factor: want, source: "workspace", forecasts: 35 });
  });

  it("RLS: another workspace sees and writes none of the rows; a guest reads only their project's", async () => {
    const other = await newFixture("m4m-fit-other");
    expect(await other.run((tx) => tx.select().from(s.milestoneForecasts))).toHaveLength(0);
    const all = await g.run((tx) => tx.select().from(s.milestoneForecasts));
    // 35 milestones plus one same-week duplicate per project.
    expect(all).toHaveLength(40);
    const seen = await g.run((tx) => tx.select().from(s.milestoneForecasts), guest);
    expect(seen.length).toBe(8);
    expect(new Set(seen.map((r) => r.projectId))).toEqual(new Set([projects[0]!.id]));
    // guest_project_scope is a read policy, as on every project table; these rows are written only by the
    // recompute job (no user). Another workspace cannot write into this one.
    const hiddenMs = all.find((r) => r.projectId === projects[1]!.id)!;
    await expect(
      other.run((tx) =>
        tx.insert(s.milestoneForecasts).values({
          workspaceId: g.workspaceId,
          projectId: projects[1]!.id,
          milestoneId: hiddenMs.milestoneId,
          madeOn: "2026-10-21",
          factor: "19/10",
          inputHash: "x",
          specVersion: SPEC_VERSION,
        }),
      ),
    ).rejects.toThrow();
  });
});
