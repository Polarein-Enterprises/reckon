/**
 * Property tests (MATH_SPEC.md sections 3, 7, 10, 11, 12, 15; BRIEF.md 0B).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AS_OF,
  CALENDAR,
  START,
  buildTasks,
  permute,
  projectArb,
  taskSpec,
} from "./arbitraries";
import {
  Rational,
  analyzeProject,
  correctDurations,
  effortUnits,
  leaderboard,
  midRankPercentile,
  percentDisplay,
  scorePerson,
  simulate,
  BEYOND_HORIZON,
  quantileType1,
  P50,
  P85,
  P95,
} from "../src/index";
import type { ProjectInput, ProjectReport, TaskInput } from "../src/index";

const RUNS = { numRuns: 150 };
const METHODS = ["effort", "milestone", "count", "manual"] as const;

function byMethod(r: ProjectReport): (Rational | null)[] {
  return METHODS.map((m) => (r.progress.by_method[m] === null ? null : Rational.from(r.progress.by_method[m] as string)));
}

function complete(input: ProjectInput, id: string): ProjectInput {
  return {
    ...input,
    tasks: (input.tasks ?? []).map((t): TaskInput =>
      t.id === id
        ? {
            ...t,
            status: "done",
            completed_at: `${AS_OF}T17:00:00Z`,
            completed_date: AS_OF,
          }
        : t,
    ),
  };
}

describe("progress", () => {
  it("0 <= progress <= 1 for every method, and the display stays in 0..100", () => {
    fc.assert(
      fc.property(projectArb, (input) => {
        const r = analyzeProject(input);
        for (const v of byMethod(r)) {
          if (v === null) continue;
          expect(v.ge(0) && v.le(1)).toBe(true);
          const d = percentDisplay(v);
          expect(d.display).toBeGreaterThanOrEqual(0);
          expect(d.display).toBeLessThanOrEqual(100);
          expect(d.bp).toBeGreaterThanOrEqual(0);
          expect(d.bp).toBeLessThanOrEqual(10000);
        }
      }),
      RUNS,
    );
  });

  it("completing any task (work item or subtask) never lowers effort, milestone or count progress", () => {
    fc.assert(
      fc.property(projectArb, fc.nat(), (input, pick) => {
        const open = (input.tasks ?? []).filter((t) => t.status !== "done" && t.status !== "cancelled");
        fc.pre(open.length > 0);
        const target = open[pick % open.length] as TaskInput;
        const before = byMethod(analyzeProject(input));
        const after = byMethod(analyzeProject(complete(input, target.id)));
        for (let i = 0; i < 3; i++) {
          const b = before[i];
          const a = after[i];
          if (b === null || b === undefined) continue;
          expect(a).not.toBeNull();
          expect((a as Rational).ge(b)).toBe(true);
          // the displayed number never drops either (floor is monotone)
          expect(percentDisplay(a as Rational).display as number).toBeGreaterThanOrEqual(percentDisplay(b).display as number);
        }
      }),
      RUNS,
    );
  });

  it("the whole report is invariant to task, milestone and baseline order", () => {
    fc.assert(
      fc.property(projectArb, fc.array(fc.nat(), { minLength: 1, maxLength: 40 }), (input, keys) => {
        const shuffled: ProjectInput = {
          ...input,
          tasks: permute(input.tasks ?? [], keys),
          milestones: permute(input.milestones ?? [], keys),
          baseline: input.baseline
            ? { ...input.baseline, tasks: permute(input.baseline.tasks ?? [], keys) }
            : null,
        };
        expect(analyzeProject(shuffled)).toStrictEqual(analyzeProject(input));
      }),
      { numRuns: 100 },
    );
  });

  it("the display shows 100 only when the value is exactly 1", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 6n }), fc.bigInt({ min: 1n, max: 10n ** 6n }), (n, d) => {
        fc.pre(n <= d);
        const x = Rational.of(n, d);
        const disp = percentDisplay(x);
        expect(disp.display === 100).toBe(x.eq(1));
        expect(disp.bp === 10000).toBe(x.eq(1));
        if (x.gt(0)) expect(disp.text === "0%").toBe(false);
      }),
      { numRuns: 2000 },
    );
  });

  // "Every work item is done" holds vacuously with no work items: then only the manual and milestone
  // methods have a value, and a manual 100% shows 100% (spec 1.1 and 3.3, PROP1). The old test required at least one item,
  // which failed whenever the generator drew a manual 100% check-in with no live tasks.
  const showsHundredOnlyWhenAllDone = fc.property(projectArb, (input) => {
    const r = analyzeProject(input);
    const items = (input.tasks ?? []).filter((t) => (t.parent_id ?? null) === null && t.status !== "cancelled");
    const allDone = items.every((t) => t.status === "done");
    if (r.progress.display === 100) expect(allDone).toBe(true);
    if (r.progress.bp === 10000) expect(allDone).toBe(true);
    if (!allDone && r.progress.value === "1/1") expect(r.progress.text).toBe("99%");
    if (items.length === 0 && r.progress.value !== null) {
      // Only methods that do not read the work items keep a value (spec 3.3).
      expect(["manual", "milestone"]).toContain(input.project.progress_method);
      expect(r.health.level).toBe("unknown");
    }
  });

  it("the report shows 100% only when every work item is done, for every method (spec 1.1)", () => {
    fc.assert(showsHundredOnlyWhenAllDone, RUNS);
  });

  it("PROP1: the seed that drew a manual 100% check-in with no work items passes", () => {
    // seed 42 failed the old test at run 1678 (path "1677:1:1"): manual, no tasks, 100% check-in.
    fc.assert(showsHundredOnlyWhenAllDone, { seed: 42, path: "1677:1:1", endOnFailure: true });
    const r = analyzeProject({
      schema: "reckon.project.v1",
      as_of: AS_OF,
      project: { id: "p1", start_date: START, target_date: null, progress_method: "manual" },
      calendar: CALENDAR,
      tasks: [],
      status_updates: [{ date: AS_OF, at: `${AS_OF}T09:00:00Z`, progress_pct: 100, author_id: "u1" }],
    });
    expect([r.progress.value, r.progress.text, r.progress.bp, r.health.level]).toEqual(["1/1", "100%", 10000, "unknown"]);
  });

  it("completing a work item never lowers the report's displayed progress", () => {
    fc.assert(
      fc.property(projectArb, fc.nat(), (input, pick) => {
        fc.pre(input.project.progress_method !== "manual");
        const open = (input.tasks ?? []).filter((t) => t.status !== "done" && t.status !== "cancelled");
        fc.pre(open.length > 0);
        const target = open[pick % open.length] as TaskInput;
        const before = analyzeProject(input).progress.display;
        const after = analyzeProject(complete(input, target.id)).progress.display;
        if (before !== null) expect(after as number).toBeGreaterThanOrEqual(before);
      }),
      RUNS,
    );
  });

  it("with positive estimates and no subtasks, effort and count show 100% only when every item is done", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ done: fc.boolean(), points: fc.option(fc.integer({ min: 1, max: 100000 }), { nil: null }) }),
          { minLength: 1, maxLength: 60 },
        ),
        (rows) => {
          const tasks = buildTasks(
            rows.map((r) => ({
              status: r.done ? "done" : "in_progress",
              points: r.points,
              created: 0,
              started: 0,
              completedGap: 1,
              parent: null,
              milestone: null,
              due: null,
            })),
          );
          const input: ProjectInput = {
            as_of: AS_OF,
            project: { id: "p", start_date: START, target_date: null, progress_method: "effort" },
            calendar: CALENDAR,
            tasks,
          };
          const r = analyzeProject(input);
          const allDone = rows.every((x) => x.done);
          for (const m of ["effort", "count"] as const) {
            const v = Rational.from(r.progress.by_method[m] as string);
            expect(percentDisplay(v).display === 100).toBe(allDone);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("schedule", () => {
  it("moving current due dates does not change PV, ES or SPI(t)", () => {
    fc.assert(
      fc.property(projectArb, fc.array(fc.integer({ min: -10, max: 60 }), { minLength: 1, maxLength: 30 }), (input, shifts) => {
        fc.pre(input.baseline !== null);
        const moved: ProjectInput = {
          ...input,
          tasks: (input.tasks ?? []).map((t, i) => ({
            ...t,
            due_date: t.due_date ? t.due_date.replace(/\d\d$/, (dd) => String(((Number(dd) + (shifts[i % shifts.length] ?? 0) + 280) % 28) + 1).padStart(2, "0")) : t.due_date ?? null,
          })),
        };
        const a = analyzeProject(input).schedule;
        const b = analyzeProject(moved).schedule;
        expect(b).toStrictEqual(a);
      }),
      { numRuns: 100 },
    );
  });
});

describe("Monte Carlo", () => {
  const windowArb = fc.array(fc.integer({ min: 0, max: 1500 }), { minLength: 1, maxLength: 60 });

  it("P50 <= P85 <= P95 (raw and corrected), corrected >= raw when f >= 1", () => {
    fc.assert(
      fc.property(
        windowArb,
        fc.integer({ min: 0, max: 20000 }),
        fc.string(),
        fc.integer({ min: 8, max: 40 }),
        (doneC, remainingC, seed, f40) => {
          fc.pre(doneC.some((x) => x > 0));
          const raw = simulate({ remainingC, doneC, runs: 400, horizon: 2000, seed });
          const factor = Rational.of(f40, 8); // 1 .. 5
          const cor = correctDurations(raw, factor);
          for (const xs of [raw, cor]) {
            const s = Array.from(xs, (x) => (x === BEYOND_HORIZON ? Infinity : x)).sort((a, b) => a - b);
            const q50 = quantileType1(s, P50);
            const q85 = quantileType1(s, P85);
            const q95 = quantileType1(s, P95);
            expect(q50 <= q85 && q85 <= q95).toBe(true);
          }
          for (let i = 0; i < raw.length; i++) {
            if (raw[i] !== BEYOND_HORIZON) expect(cor[i] as number).toBeGreaterThanOrEqual(raw[i] as number);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("is deterministic for a fixed seed", () => {
    fc.assert(
      fc.property(windowArb, fc.integer({ min: 0, max: 20000 }), fc.string(), (doneC, remainingC, seed) => {
        fc.pre(doneC.some((x) => x > 0));
        const p = { remainingC, doneC, runs: 300, horizon: 2000, seed };
        expect(Array.from(simulate(p))).toEqual(Array.from(simulate(p)));
      }),
      { numRuns: 100 },
    );
  });

  it("the project report's quantiles are ordered and dates follow days", () => {
    fc.assert(
      fc.property(projectArb, (input) => {
        const r = analyzeProject(input);
        const mc = r.forecast.monte_carlo;
        if (!mc.available) return;
        const inf = (x: number | null): number => (x === null ? Infinity : x);
        expect(inf(mc.p50_days) <= inf(mc.p85_days) && inf(mc.p85_days) <= inf(mc.p95_days)).toBe(true);
        expect(inf(mc.p50_days_raw) <= inf(mc.p85_days_raw) && inf(mc.p85_days_raw) <= inf(mc.p95_days_raw)).toBe(true);
        expect(analyzeProject(input)).toStrictEqual(r); // same seed, same day -> same forecast
      }),
      { numRuns: 100 },
    );
  });
});

describe("effort units", () => {
  it("never exceed the 13-unit cap and are never negative for non-negative estimates", () => {
    fc.assert(
      fc.property(fc.array(taskSpec, { maxLength: 40 }), fc.boolean(), (specs, sizes) => {
        const tasks = buildTasks(specs).map((t, i) =>
          sizes ? { ...t, points_c: null, size: (["XS", "S", "M", "L", "XL", null] as const)[i % 6] ?? null } : t,
        );
        const r = effortUnits({ tasks });
        for (const [id, u] of Object.entries(r.units_cu)) {
          expect(u).toBeLessThanOrEqual(1300);
          expect(u).toBeGreaterThanOrEqual(0);
          expect(Number.isInteger(u)).toBe(true);
          if (r.capped.includes(id)) expect(u).toBe(1300);
        }
      }),
      RUNS,
    );
  });
});

// ------------------------------------------------------------------ scoring

const PEOPLE = ["u1", "u2", "u3"];
const scoreTaskArb = fc.record({
  spec: taskSpec,
  assignees: fc.subarray(PEOPLE, { minLength: 1 }),
  size: fc.constantFrom("XS", "S", "M", "L", "XL" as const),
  dueMove: fc.option(fc.record({ to: fc.integer({ min: 0, max: 60 }), lead: fc.boolean(), dayOff: fc.integer({ min: 0, max: 40 }) }), { nil: null }),
  reopen: fc.boolean(),
});

type ScoreRow = typeof scoreTaskArb extends fc.Arbitrary<infer T> ? T : never;

/** Tasks and events for the score properties (dates in January and February 2026, state as of AS_OF). */
function scoreData(rows: ScoreRow[]) {
  const tasks = buildTasks(rows.map((r) => ({ ...r.spec, points: null }))).map((t, i) => ({
    ...t,
    size: (rows[i] as (typeof rows)[number]).size,
    assignees: (rows[i] as (typeof rows)[number]).assignees,
  }));
  const events = rows.flatMap((r, i) => {
    const t = tasks[i] as TaskInput;
    const evs = [];
    if (r.dueMove && t.due_date) {
      const d = `2026-0${1 + Math.floor(r.dueMove.dayOff / 28)}-${String((r.dueMove.dayOff % 28) + 1).padStart(2, "0")}`;
      evs.push({
        task_id: t.id,
        type: "due_date",
        from: t.due_date,
        to: `2026-02-${String((r.dueMove.to % 28) + 1).padStart(2, "0")}`,
        at: `${d}T09:00:0${i % 10}Z`,
        date: d,
        actor_id: "lead",
        actor_role: r.dueMove.lead ? "team_lead" : "member",
      });
    }
    if (r.reopen && t.status === "done" && t.completed_date) {
      evs.push({ task_id: t.id, type: "status", from: "done", to: "in_progress", at: `${t.completed_date}T10:00:0${i % 10}Z`, date: t.completed_date, actor_id: "u1", actor_role: "member" });
    }
    return evs;
  });
  return { tasks, events };
}

describe("score", () => {
  it("is invariant to task and event order, and every component is in [0, 100]", () => {
    fc.assert(
      fc.property(
        fc.array(scoreTaskArb, { maxLength: 25 }),
        fc.array(fc.nat(), { minLength: 1, maxLength: 40 }),
        (rows, keys) => {
          const { tasks, events } = scoreData(rows);
          const mk = (ts: TaskInput[], es: typeof events) => ({
            person_id: "u1",
            period: { start: "2026-02-01", end: "2026-02-28" },
            as_of: AS_OF,
            as_of_at: `${AS_OF}T18:00:00Z`,
            calendar: CALENDAR,
            projects: [{ id: "p1", owner_id: "lead", tasks: ts, events: es }],
            collaboration: { reviews_for_others: 1, checkins_expected: 4, checkins_on_time: 2 },
          });
          const a = scorePerson(mk(tasks, events));
          const b = scorePerson(mk(permute(tasks, keys), permute(events, keys)));
          expect(b).toStrictEqual(a);
          for (const v of Object.values(a.components)) {
            if (v === null) continue;
            const x = Rational.from(v);
            expect(x.ge(0) && x.le(100)).toBe(true);
          }
          if (a.score !== null) {
            const s = Rational.from(a.score);
            expect(s.ge(0) && s.le(100)).toBe(true);
          }
        },
      ),
      RUNS,
    );
  });

  const base = (tasks: TaskInput[], events: ReturnType<typeof scoreData>["events"], end: string, asOf: string, asOfAt: string) => ({
    person_id: "u1",
    period: { start: "2026-02-01", end },
    as_of: asOf,
    as_of_at: asOfAt,
    calendar: CALENDAR,
    projects: [{ id: "p1", owner_id: "lead", tasks, events }],
    collaboration: { reviews_for_others: 1, blockers_cleared_for_others: 1, checkins_expected: 3, checkins_on_time: 2 },
  });

  it("so far on the period's last day equals the closed score when nothing changes afterward (11.1)", () => {
    fc.assert(
      fc.property(
        fc.array(scoreTaskArb, { maxLength: 25 }),
        fc.integer({ min: 13, max: 28 }),
        fc.integer({ min: 1, max: 45 }),
        (rows, endDay, later) => {
          const { tasks, events } = scoreData(rows);
          // State as of AS_OF (13 Feb) <= period end: nothing happens after the last day.
          const end = `2026-02-${String(endDay).padStart(2, "0")}`;
          const asOfAt = `${end}T18:00:00Z`;
          const lastDay = scorePerson(base(tasks, events, end, end, asOfAt));
          const closedOn = new Date(Date.parse(`${end}T00:00:00Z`) + later * 86_400_000).toISOString().slice(0, 10);
          const closed = scorePerson(base(tasks, events, end, closedOn, asOfAt));
          expect(lastDay.period_state).toBe("closed");
          expect(lastDay).toStrictEqual(closed);
          expect(lastDay.in_flight).toStrictEqual([]);
        },
      ),
      RUNS,
    );
  });

  it("while in progress, nothing due today or later is penalised; it is listed in flight instead (11.1)", () => {
    fc.assert(
      fc.property(fc.array(scoreTaskArb, { maxLength: 25 }), (rows) => {
        const { tasks, events } = scoreData(rows);
        const r = scorePerson(base(tasks, events, "2026-02-28", AS_OF, `${AS_OF}T18:00:00Z`));
        expect(r.period_state).toBe("in_progress");
        expect(r.counts_through < AS_OF).toBe(true);
        for (const l of r.late) {
          if (l.reason === "not_finished_by_due") expect((l.due as string) < AS_OF).toBe(true);
        }
        const counted = new Set(r.tasks.map((t) => t.task_id));
        for (const f of r.in_flight) {
          expect(f.due >= AS_OF && f.due <= "2026-02-28").toBe(true);
          expect(counted.has(f.task_id)).toBe(false);
        }
        expect(r.units.in_flight_cu).toBe(r.in_flight.reduce((a, f) => a + f.units_cu, 0));
        expect(r.headline).toBe(r.tasks_counted === 0 ? "no_tasks" : r.tasks_counted < 5 ? "too_early" : "shown");
      }),
      RUNS,
    );
  });
});

describe("percentiles and leaderboard", () => {
  const valArb = fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 1, maxLength: 30 });

  it("mid-rank percentile is monotone in the value and within (0, 100]", () => {
    fc.assert(
      fc.property(valArb, fc.nat(), fc.nat(), (vals, i, j) => {
        const rs = vals.map((v) => Rational.of(v));
        const a = rs[i % rs.length] as Rational;
        const b = rs[j % rs.length] as Rational;
        const pa = midRankPercentile(rs, a);
        const pb = midRankPercentile(rs, b);
        if (a.lt(b)) expect(pa.lt(pb)).toBe(true);
        if (a.eq(b)) expect(pa.eq(pb)).toBe(true);
        expect(pa.gt(0) && pa.le(100)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it("leaderboard: higher score never gets a worse rank or a lower percentile; invariant to input order", () => {
    const personArb = fc.record({
      tasks_counted: fc.integer({ min: 0, max: 12 }),
      comps: fc.array(fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }), { minLength: 5, maxLength: 5 }),
    });
    fc.assert(
      fc.property(fc.array(personArb, { minLength: 1, maxLength: 15 }), fc.array(fc.nat(), { minLength: 1, maxLength: 20 }), (ps, keys) => {
        const names = ["delivery", "reliability", "estimate_accuracy", "quality", "collaboration"] as const;
        const people = ps.map((p, i) => ({
          id: `u${String(i).padStart(2, "0")}`,
          tasks_counted: p.tasks_counted,
          components: Object.fromEntries(names.map((n, k) => [n, p.comps[k] === null ? null : `${p.comps[k]}/1`])),
        }));
        const r = leaderboard({ people });
        const r2 = leaderboard({ people: permute(people, keys) });
        expect(r2).toStrictEqual(r);
        for (const x of r.rows) {
          for (const y of r.rows) {
            const sx = Rational.from(x.score);
            const sy = Rational.from(y.score);
            if (sx.gt(sy)) {
              expect(x.rank).toBeLessThan(y.rank);
              expect(Rational.from(x.score_percentile).gt(Rational.from(y.score_percentile))).toBe(true);
            }
          }
        }
        expect(r.visible).toBe(r.eligible >= 5);
      }),
      { numRuns: 300 },
    );
  });
});
