import { computeProjectMetrics, Rational, SPEC_VERSION } from "@reckon/metrics";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setQueryObserver } from "../../src/db/client";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { commitPlan } from "../../src/server/services/baselines";
import { getCalibration, NOT_ENOUGH_HISTORY_TEXT, NOT_ENOUGH_HISTORY_TEXT_ML } from "../../src/server/services/calibration";
import { getProjectMetrics, recomputeProjectInTx, snapshotRow } from "../../src/server/services/forecast";
import { buildProjectInput, inputAsOf } from "../../src/server/services/metrics-input";
import { contributorLoad, getActivity, getDashboard, getProjectView } from "../../src/server/services/project-view";
import { createProject, updateProject } from "../../src/server/services/projects";
import { getRisks } from "../../src/server/services/risks";
import { taskDraft } from "../../src/server/services/schemas";
import { backfillSnapshots, datesBetween, runDailySnapshots } from "../../src/server/services/snapshots";
import { addAssignee, addDependency, createTask, updateTask } from "../../src/server/services/tasks";
import { updateWorkspaceSettings } from "../../src/server/services/workspace";
import { closeDb } from "./helpers";
import { newFixture, type Fixture } from "./svc-helpers";

/** Friday 11 Dec 2026, 15:00 UTC (workspaces default to UTC). Week = 7..13 Dec. */
const NOW = new Date("2026-12-11T15:00:00Z");
const TODAY = "2026-12-11";
const at = (d: string, h = 10) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00Z`);

const POINTS = [3, 2, 5, 1, 3, 2, 2, 3, 5, 1, 2, 3, 2, 1];
const DONE_ON = ["2026-10-23", "2026-10-28", "2026-11-04", "2026-11-10", "2026-11-16", "2026-11-20", "2026-11-26", "2026-12-03", "2026-12-09"];

interface Built {
  projectId: string;
  taskIds: string[];
}

/**
 * A project started Mon 19 Oct 2026 with 14 tasks (39 points), baseline on day 0, nine tasks done
 * between 23 Oct and 9 Dec. Task 13 was due 1 Dec (overdue); task 11 is blocked and holds up 12,
 * which holds up 10. "Load person" is assigned to 7 and 8 (done, 3 + 5 points) and 9 and 10 (open,
 * 1 + 2 points).
 */
async function buildProject(f: Fixture, name: string, targetDate = "2026-12-31"): Promise<Built> {
  return f.run(async (tx, ctx) => {
    const { project } = await createProject(
      tx,
      ctx,
      { name, progressMethod: "weighted_effort", startDate: "2026-10-19", targetDate } as never,
      { at: at("2026-10-19", 8) },
    );
    const taskIds: string[] = [];
    for (const [i, p] of POINTS.entries()) {
      const t = await createTask(
        tx,
        ctx,
        project.id,
        taskDraft.parse({ title: `Task ${i}`, estimatePoints: p, dueDate: i === 13 ? "2026-12-01" : null }),
        { at: new Date(at("2026-10-19", 9).getTime() + i * 60_000) },
      );
      taskIds.push(t.id);
    }
    await commitPlan(tx, ctx, project.id, { at: at("2026-10-19", 12) });
    for (const [i, d] of DONE_ON.entries()) {
      const id = taskIds[i] as string;
      await updateTask(tx, ctx, { taskId: id, status: "in_progress" }, { at: at(d, 9) });
      await updateTask(tx, ctx, { taskId: id, status: "done" }, { at: at(d, 16) });
    }
    for (const i of [7, 8, 9, 10]) await addAssignee(tx, ctx, { taskId: taskIds[i] as string, name: "Load person" }, { at: at("2026-11-01") });
    await updateTask(tx, ctx, { taskId: taskIds[11] as string, blockedReason: "Waiting on API keys" }, { at: at("2026-12-08") });
    await addDependency(tx, ctx, { taskId: taskIds[12] as string, dependsOnTaskId: taskIds[11] as string });
    await addDependency(tx, ctx, { taskId: taskIds[10] as string, dependsOnTaskId: taskIds[12] as string });
    return { projectId: project.id, taskIds };
  });
}

let f: Fixture;
let main: Built;
afterAll(closeDb);
beforeAll(async () => {
  f = await newFixture("b4fc");
  main = await buildProject(f, "Forecast project");
}, 60_000);

describe("buildProjectInput", () => {
  it("maps the stored project to the canonical engine input", async () => {
    const b = await f.run((tx) => buildProjectInput(tx, main.projectId, undefined, { now: NOW }));
    expect(b.asOf).toBe(TODAY);
    expect(b.timezone).toBe("UTC");
    expect(b.input.project).toMatchObject({ id: main.projectId, start_date: "2026-10-19", target_date: "2026-12-31", progress_method: "effort" });
    expect(b.input.tasks).toHaveLength(14);
    const t0 = b.input.tasks!.find((t) => t.id === main.taskIds[0])!;
    expect(t0).toMatchObject({ status: "done", points_c: 300, completed_date: "2026-10-23", created_date: "2026-10-19" });
    expect(b.input.baseline?.created_date).toBe("2026-10-19");
    // Event instants are full ISO strings so string order is time order.
    for (const e of b.input.events ?? []) expect(e.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(b.hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("recompute and snapshots", () => {
  it("today's snapshot row equals the engine output", async () => {
    const r = await f.run((tx) => recomputeProjectInTx(tx, main.projectId, { now: NOW }));
    expect(r.asOf).toBe(TODAY);
    expect(r.snapshotWritten).toBe(true);

    const b = await f.run((tx) => buildProjectInput(tx, main.projectId, undefined, { now: NOW }));
    const m = computeProjectMetrics(b.input);
    const want = snapshotRow(f.workspaceId, main.projectId, m, b.hash, "ml");
    const [row] = await f.run((tx) =>
      tx.select().from(s.progressSnapshots).where(and(eq(s.progressSnapshots.projectId, main.projectId), eq(s.progressSnapshots.date, TODAY))),
    );
    expect(row).toBeDefined();
    const pick = (o: Record<string, unknown>) => {
      // numeric columns come back with the column's scale ("74.2800"); compared as numbers below.
      const { computedAt: _c, id: _i, createdAt: _a, percentDone: _p, plannedPercent: _q, ...rest } = o;
      return rest;
    };
    expect(pick(row as never)).toMatchObject(pick(want as never));
    expect(Number(row!.percentDone)).toBe(Number(want.percentDone));
    expect(Number(row!.plannedPercent)).toBe(Number(want.plannedPercent));
    expect(row!.specVersion).toBe(SPEC_VERSION);
    expect(row!.progressBp).toBe(m.progress.bp);
    expect(row!.health).toBe(m.health.level);
  });

  it("backfill writes one row per calendar day, replayed from history, and is idempotent", async () => {
    const first = await f.run((tx) => backfillSnapshots(tx, main.projectId, { now: NOW }));
    expect(first.from).toBe("2026-10-19");
    expect(first.to).toBe(TODAY);
    expect(first.rows).toBe(datesBetween("2026-10-19", TODAY).length);
    const read = () =>
      f.run((tx) =>
        tx
          .select({ date: s.progressSnapshots.date, bp: s.progressSnapshots.progressBp, hash: s.progressSnapshots.inputHash })
          .from(s.progressSnapshots)
          .where(eq(s.progressSnapshots.projectId, main.projectId))
          .orderBy(asc(s.progressSnapshots.date)),
      );
    const rows1 = await read();
    expect(rows1.map((r) => r.date)).toEqual(datesBetween("2026-10-19", TODAY));

    const again = await f.run((tx) => backfillSnapshots(tx, main.projectId, { now: NOW }));
    expect(again.rows).toBe(first.rows);
    expect(await read()).toEqual(rows1);

    // A past row is the engine's answer as of that day.
    const b = await f.run((tx) => buildProjectInput(tx, main.projectId, undefined, { now: NOW }));
    const past = computeProjectMetrics(inputAsOf(b.history, "2026-11-20"));
    expect(rows1.find((r) => r.date === "2026-11-20")?.bp).toBe(past.snapshot.progress_bp);
    // Before the first completion nothing is done.
    expect(rows1[0]?.bp).toBe(0);
  });

  it("the input hash cache prevents a second engine run until the input changes", async () => {
    const p = await buildProject(f, "Cache project");
    const r1 = await f.run((tx) => getProjectMetrics(tx, p.projectId, { now: NOW }));
    const r2 = await f.run((tx) => getProjectMetrics(tx, p.projectId, { now: NOW }));
    expect(r1.computed).toBe(true);
    expect(r2.computed).toBe(false);
    expect(r2.hash).toBe(r1.hash);
    expect(r2.summary).toEqual(r1.summary);

    const rc = await f.run((tx) => recomputeProjectInTx(tx, p.projectId, { now: NOW }));
    expect(rc.computed).toBe(false);
    const rc2 = await f.run((tx) => recomputeProjectInTx(tx, p.projectId, { now: NOW }));
    expect(rc2.snapshotWritten).toBe(false);

    await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: p.taskIds[13] as string, status: "done" }, { at: at(TODAY, 11) }));
    const r3 = await f.run((tx) => getProjectMetrics(tx, p.projectId, { now: NOW }));
    expect(r3.computed).toBe(true);
    expect(r3.hash).not.toBe(r1.hash);
  });

  it("a health change raises one notification and one activity entry", async () => {
    const g = await newFixture("b4fc-health");
    const p = await buildProject(g, "Health project", "2027-12-31");
    // The recompute job runs as the system (no user); a signed-in user may insert only notifications they act in (0018).
    const asJob = <T>(fn: Parameters<typeof withWorkspace<T>>[1]) => withWorkspace({ workspaceId: g.workspaceId, userId: null }, fn);
    const first = await asJob((tx) => recomputeProjectInTx(tx, p.projectId, { now: NOW }));
    expect(first.healthChange).toBeNull();
    expect(first.health).toBe("on_track");

    await g.run((tx, ctx) => updateProject(tx, ctx, { projectId: p.projectId, targetDate: "2026-12-14" }));
    const second = await asJob((tx) => recomputeProjectInTx(tx, p.projectId, { now: NOW }));
    expect(second.healthChange).toEqual({ from: "on_track", to: second.health });
    expect(["at_risk", "off_track"]).toContain(second.health);
    // Same state again: no new alert.
    const third = await asJob((tx) => recomputeProjectInTx(tx, p.projectId, { now: NOW }));
    expect(third.healthChange).toBeNull();

    const notes = await g.run((tx) => tx.select().from(s.notifications).where(eq(s.notifications.projectId, p.projectId)));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ userId: g.ctx.userId, kind: "health_change" });
    expect(notes[0]!.title).toMatch(/^Health project is now (at risk|off track)$/);
    const logs = await g.run((tx) =>
      tx
        .select()
        .from(s.activityLog)
        .where(and(eq(s.activityLog.projectId, p.projectId), eq(s.activityLog.action, "project.health_changed"))),
    );
    expect(logs).toHaveLength(1);
  });

  it("the daily job fills missing days and refreshes today", async () => {
    await f.run((tx) =>
      tx.execute(sql`delete from progress_snapshots where project_id = ${main.projectId} and date in ('2026-12-01', '2026-12-02', ${TODAY})`),
    );
    const out = await runDailySnapshots({ now: NOW, force: true, workspaceId: f.workspaceId });
    expect(out.failures).toBe(0);
    expect(out.workspaces).toBe(1);
    const dates = await f.run((tx) =>
      tx
        .select({ date: s.progressSnapshots.date })
        .from(s.progressSnapshots)
        .where(and(eq(s.progressSnapshots.projectId, main.projectId), sql`date in ('2026-12-01', '2026-12-02', ${TODAY})`)),
    );
    expect(dates).toHaveLength(3);
    // Not 00:xx local time and not forced: skipped.
    const skipped = await runDailySnapshots({ now: NOW, workspaceId: f.workspaceId });
    expect(skipped).toMatchObject({ workspaces: 0, skipped: 1 });
  });
});

describe("risks", () => {
  it("finds the blocked chain and the overdue task", async () => {
    const risks = await f.run(async (tx) => {
      const { metrics } = await getProjectMetrics(tx, main.projectId, { now: NOW });
      return getRisks(tx, main.projectId, metrics);
    });
    const chain = risks.find((r) => r.kind === "blocked_chain")!;
    expect(chain).toMatchObject({ severity: "high", title: '"Task 11" is blocked and holds up 2 tasks' });
    expect(chain.taskIds).toEqual([main.taskIds[11], main.taskIds[12], main.taskIds[10]]);
    const overdue = risks.find((r) => r.kind === "overdue")!;
    expect(overdue.taskIds).toEqual([main.taskIds[13]]);
    expect(overdue.title).toBe("1 overdue task");
    expect(overdue.severity).toBe("high");
  });
});

describe("dashboard", () => {
  it("summary follows MATH_SPEC 17 and the query count does not grow with projects", async () => {
    const g = await newFixture("b4fc-dash");
    const a = await buildProject(g, "Dash A");
    await buildProject(g, "Dash B", "2026-12-13");
    await buildProject(g, "Dash C");
    const warm = await g.run((tx, ctx) => getDashboard(tx, ctx, { now: NOW, sort: "name" }));
    expect(warm.recomputed).toBe(3);

    const seen: string[] = [];
    setQueryObserver((q) => seen.push(q));
    const d = await g.run((tx, ctx) => getDashboard(tx, ctx, { now: NOW, sort: "name" }));
    setQueryObserver(undefined);
    expect(d.recomputed).toBe(0);
    expect(seen.filter((q) => !/set_config|^begin|^commit/i.test(q.trim())).length).toBeLessThanOrEqual(4);

    expect(d.summary.week).toEqual({ start: "2026-12-07", end: "2026-12-13" });
    expect(d.summary.activeProjects).toBe(3);
    expect(d.summary.dueThisWeek).toBe(1);
    // One task per project was finished on Wednesday 9 Dec.
    expect(d.summary.tasksDoneThisWeek).toBe(3);
    const card = d.cards.find((c) => c.id === a.projectId)!;
    expect(card.done).toBe(false);
    expect(card.progressText).toMatch(/^\d+%$/);
    expect(typeof card.progressBp).toBe("number");
    // Active contributor = the actor of the status changes on 3 and 9 Dec.
    expect(card.activeContributors.map((c) => c.userId)).toEqual([g.ctx.userId]);
  });
});

describe("project view", () => {
  it("header, burn-up, contributors with load, activity", async () => {
    const v = await f.run((tx, ctx) => getProjectView(tx, ctx, main.projectId, { now: NOW }));
    expect(v.header.asOf).toBe(TODAY);
    expect(v.header.done).toBe(false);
    expect(v.burnUp.points.at(-1)?.date).toBe(TODAY);
    const lp = v.contributors.find((c) => c.displayName === "Load person")!;
    // open 1 + 2 points, done 3 + 5 points in the last 30 working days: 30 x 300 / 800 = 45/4.
    expect(lp.load).toMatchObject({ windowDays: 30, openC: "300/1", doneC: "800/1", days: "45/4", display: 11, text: "About 11 working days of work" });
    expect(v.activity.items.length).toBeGreaterThan(0);
    const page2 = await f.run((tx, ctx) => getActivity(tx, ctx, main.projectId, { limit: 5 }));
    expect(page2.items).toHaveLength(5);
  });

  it("a member's page data carries no other person's figures (MATH_SPEC 26.7)", async () => {
    const member = await f.addMember("member");
    const lead = await f.run((tx, ctx) => getProjectView(tx, ctx, main.projectId, { now: NOW, persist: false }));
    const lp = lead.contributors.find((c) => c.displayName === "Load person")!;
    expect(lp).toBeDefined();
    const v = await f.run((tx, ctx) => getProjectView(tx, ctx, main.projectId, { now: NOW, persist: false }), member);
    const [me] = await f.run((tx) => tx.select({ id: s.people.id }).from(s.people).where(eq(s.people.userId, member.userId)));
    expect(v.contributors.every((c) => c.personId === me.id)).toBe(true);
    expect(v.measures!.concentration.people.every((p) => p.personId === me.id)).toBe(true);
    // Activity may name assignees (names are shared); no per-person figure carries their id.
    expect(JSON.stringify({ c: v.contributors, m: v.measures })).not.toContain(lp.personId);
    // Project totals stay.
    expect(v.header).toEqual(lead.header);
    expect(v.measures!.concentration.busFactor).toBe(lead.measures!.concentration.busFactor);
  });

  it("ACTR: the quantile dots agree with the header's P50/P85/P95 days and dates", async () => {
    const v = await f.run((tx, ctx) => getProjectView(tx, ctx, main.projectId, { now: NOW }));
    const mc = v.header.forecasts.monteCarlo;
    expect(mc).not.toBeNull();
    const dots = mc!.dots;
    expect(dots).toHaveLength(20);
    // Dot i (0-based) is the type-1 quantile at p = (2i + 1) / 40, so P50 sits between dots 9 and 10,
    // P85 between 16 and 17, P95 between 18 and 19 (beyond-horizon dots and quantiles are null = +infinity).
    const le = (a: number | null, b: number | null) => b === null || (a !== null && a <= b);
    const between = (q: number | null, lo: number, hi: number) => {
      expect(le(dots[lo]!.days, q)).toBe(true);
      expect(le(q, dots[hi]!.days)).toBe(true);
    };
    between(mc!.p50Days, 9, 10);
    between(mc!.p85Days, 16, 17);
    between(mc!.p95Days, 18, 19);
    // Same calendar as the engine: a dot on P50's day carries P50's date.
    for (const d of dots) if (d.days !== null && d.days === mc!.p50Days) expect(d.date).toBe(mc!.p50Date);
    // The share page builds its header without the engine's Project, so it carries no dots.
    const { buildHeader } = await import("../../src/server/services/project-view");
    const res = await f.run((tx) => getProjectMetrics(tx, main.projectId, { now: NOW, persist: false }));
    expect(buildHeader(res.built.rows, res.metrics, res.summary, res.computedAt).forecasts.monteCarlo?.dots).toEqual([]);
  });

  it("load edge cases", () => {
    expect(contributorLoad(Rational.ZERO, Rational.of(500), 30)).toMatchObject({ days: "0/1", text: "No open work" });
    expect(contributorLoad(Rational.of(300), Rational.ZERO, 30)).toMatchObject({ days: null, text: "No completions in the last 30 working days" });
    expect(contributorLoad(Rational.of(10), Rational.of(1000), 30)).toMatchObject({ display: 0, text: "Less than 1 working day of work" });
    // Spec example: open 650, done 1500, W 30 -> 13.
    expect(contributorLoad(Rational.of(650), Rational.of(1500), 30)).toMatchObject({ days: "13/1", display: 13 });
  });
});

describe("calibration", () => {
  it("reports not enough history for a new workspace", async () => {
    const g = await newFixture("b4fc-cal");
    const c = await g.run((tx) => getCalibration(tx, g.workspaceId));
    expect(c).toMatchObject({ shown: false, state: "not_enough_history", forecasts: 0, text: NOT_ENOUGH_HISTORY_TEXT_ML });
    await g.run((tx, ctx) => updateWorkspaceSettings(tx, ctx, { mlPredictions: false }));
    expect((await g.run((tx) => getCalibration(tx, g.workspaceId))).text).toBe(NOT_ENOUGH_HISTORY_TEXT);
    expect(c.factor).toMatchObject({ value: "9/8", source: "default" });
  });
});

describe("cache across a MATH_SPEC version bump (SPECV)", () => {
  it("a result cached under an older spec is recomputed on both cache paths, never served", async () => {
    const g = await newFixture("b4fc-specv");
    const p = await buildProject(g, "Spec bump");
    const rows = () =>
      g.run((tx) =>
        tx
          .select({ inputHash: s.projectForecasts.inputHash, specVersion: s.projectForecasts.specVersion })
          .from(s.projectForecasts)
          .where(and(eq(s.projectForecasts.workspaceId, g.workspaceId), eq(s.projectForecasts.projectId, p.projectId))),
      );
    // What an older engine would have left behind: another hash, another spec version, and a result and summary
    // this code cannot read. The dashboard's cheap key (as_of, project version, settings key) still matches.
    const ageCurrentRows = () =>
      g.run((tx) =>
        tx
          .update(s.projectForecasts)
          .set({ inputHash: "spec-1.1-hash", specVersion: "1.1", result: { legacy: true }, summary: { forecast: "legacy" } })
          .where(and(eq(s.projectForecasts.projectId, p.projectId), eq(s.projectForecasts.specVersion, SPEC_VERSION))),
      );

    const warm = await g.run((tx, ctx) => getDashboard(tx, ctx, { now: NOW, sort: "name" }));
    expect(warm.recomputed).toBe(1);
    expect(await rows()).toHaveLength(1);
    await ageCurrentRows();

    const b = await g.run((tx) => buildProjectInput(tx, p.projectId, undefined, { now: NOW }));
    const want = computeProjectMetrics(b.input);

    // Dashboard path: the old-spec summary is not served (it would crash the card), the project is recomputed.
    const d = await g.run((tx, ctx) => getDashboard(tx, ctx, { now: NOW, sort: "name" }));
    expect(d.recomputed).toBe(1);
    const card = d.cards.find((c) => c.id === p.projectId)!;
    expect(card.health).toBe(want.health.level);
    expect(card.progressBp).toBe(want.progress.bp);
    expect((await rows()).map((r) => r.specVersion).sort()).toEqual(["1.1", SPEC_VERSION]);
    const again = await g.run((tx, ctx) => getDashboard(tx, ctx, { now: NOW, sort: "name" }));
    expect(again.recomputed).toBe(0);

    // Hash path: with only the old-spec row cached, getProjectMetrics misses (the hash covers SPEC_VERSION) and recomputes.
    await g.run((tx) =>
      tx.delete(s.projectForecasts).where(and(eq(s.projectForecasts.projectId, p.projectId), eq(s.projectForecasts.specVersion, SPEC_VERSION))),
    );
    const miss = await g.run((tx) => getProjectMetrics(tx, p.projectId, { now: NOW }));
    expect(miss.computed).toBe(true);
    expect(miss.hash).toBe(b.hash);
    expect(miss.hash).not.toBe("spec-1.1-hash");
    expect(miss.metrics).toEqual(want);
    const hit = await g.run((tx) => getProjectMetrics(tx, p.projectId, { now: NOW }));
    expect(hit.computed).toBe(false);
    expect(hit.metrics).toEqual(want);
    expect(await rows()).toContainEqual({ inputHash: b.hash, specVersion: SPEC_VERSION });
  });
});
