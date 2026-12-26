import { describe, expect, it } from "vitest";
import { analyzeProject, criticalPath, milestoneForecast, taskChance } from "../src/index";
import { curveAt, curveDays, curveRuns, chanceWithin, medianLeft, residualQuantile, residualSurvival } from "../src/learned/stages";
import { finishCurve } from "../src/learned/stages";
import { Project } from "../src/project";
import { dayNum, isoDate } from "../src/calendar";
import type { ProjectInput, TaskInput } from "../src/index";

const task = (id: string, status: TaskInput["status"], more: Partial<TaskInput> = {}): TaskInput => ({
  id, parent_id: null, milestone_id: null, status, points_c: 100, size: null, created_at: "2026-01-05T09:00:00Z", created_date: "2026-01-05",
  started_at: null, started_date: null, completed_at: null, completed_date: null, due_date: null, assignees: [], ...more,
});
const project = (tasks: TaskInput[], mc: object = {}): ProjectInput => ({
  schema: "reckon.project.v1", as_of: "2026-02-13", project: { id: "p", start_date: "2026-01-05", target_date: "2026-04-30", progress_method: "count" },
  calendar: { working_weekdays: [1, 2, 3, 4, 5], holidays: [] }, settings: { mc: { runs: 1000, ...mc } }, milestones: [], tasks, events: [], status_updates: [], baseline: null,
});
const undated = [...Array.from({ length: 12 }, (_, i) => task(`d${i}`, "done")), ...Array.from({ length: 6 }, (_, i) => task(`o${i}`, i < 2 ? "in_progress" : "todo"))];

/** Added on different days, so that the age of the work is known. */
const older = (ts: TaskInput[]): TaskInput[] => ts.map((t, i) => ({ ...t, created_date: `2025-12-${String(1 + (i % 12)).padStart(2, "0")}`, created_at: `2025-12-${String(1 + (i % 12)).padStart(2, "0")}T09:00:00Z` }));

describe("28 trained models behind every prediction (2.0.0)", () => {
  it("survival falls from 1 to 0 and its quantile inverts it", () => {
    for (const kind of ["standard", "blend"] as const) {
      let last = 1;
      for (let z = -6; z < 8; z += 0.05) {
        const s = residualSurvival(kind, z);
        expect(s).toBeLessThanOrEqual(last + 1e-12);
        expect(s).toBeGreaterThan(0);
        last = s;
      }
      for (const s of [0.9, 0.5, 0.15, 0.05, 0.01, 1e-4]) expect(residualSurvival(kind, residualQuantile(kind, s) + 1e-9)).toBeCloseTo(s, 1);
    }
  });
  it("a chance grows with the horizon, stays in 0..1, and an older task needs longer", () => {
    for (const age of [0, 1, 5, 40, 5000]) {
      let last = 0;
      for (const h of [1, 2, 5, 20, 100, 1000]) {
        const p = chanceWithin("standard", 1.8, age, h);
        expect(p).toBeGreaterThanOrEqual(last);
        expect(p).toBeLessThanOrEqual(1_000_000);
        last = p;
      }
    }
    expect(medianLeft("standard", 1.8, 100)).toBeGreaterThan(medianLeft("standard", 1.8, 10));
  });
  it("a curve's runs keep its quantiles and mark runs past the horizon", () => {
    const c = { model: "any_stage" as const, levels: [0.05, 0.5, 0.85, 0.95], logs: [0.5, 2, 3, 4] };
    const r = curveRuns(c, 1000, 2000);
    expect([r[499], r[849], r[949]]).toEqual([2, 3, 4].map(curveDays));
    const seen = [...r].filter((x) => x !== -1); // the tail may pass the horizon
    expect(seen.length).toBeGreaterThan(950);
    expect(seen.every((x, i) => i === 0 || x >= (seen[i - 1] as number))).toBe(true);
    expect(curveRuns(c, 1000, 30)[999]).toBe(-1);
    expect(curveAt(c, 0.99)).toBeGreaterThan(4);
  });
  it("answers from counts and age when no finish date is recorded; classic does not", () => {
    const m = analyzeProject(project(older(undated))).forecast;
    expect(m.primary).toBe("monte_carlo");
    expect(m.monte_carlo).toMatchObject({ available: true, model: "no_history", correction: "learned", p85_days_raw: null });
    expect(analyzeProject(project(older(undated), { prediction: "classic" })).forecast.primary).toBe("none");
  });
  it("gives a reason instead of a date where no model holds", () => {
    const why = (tasks: TaskInput[], as_of = "2026-02-13") => {
      const f = analyzeProject({ ...project(tasks), as_of }).forecast;
      expect(f.primary).toBe("none");
      return f.monte_carlo.available ? null : f.monte_carlo.reason;
    };
    const on = (d: string) => ({ started_date: "2026-01-06", started_at: "2026-01-06T09:00:00Z", completed_date: d, completed_at: `${d}T09:00:00Z` });
    const open = [task("a", "in_progress"), task("b", "todo")];
    expect(why(Array.from({ length: 9 }, (_, i) => task(`t${i}`, "todo")))).toBe("nothing_started");
    expect(why([task("a", "in_progress", { started_date: "2026-02-02" }), task("b", "todo")])).toBe("too_few_tasks");
    expect(why([task("d", "done", on("2026-01-09")), ...open], "2026-04-03")).toBe("no_recent_finish");
    expect(why(undated)).toBe("no_finish_dates"); // every task added on one day: an import says nothing about age
    expect(why(older(undated), "2027-06-01")).toBe("no_finish_dates");
    expect(why([...open, task("c", "todo")])).toBe("no_start_dates");
    const pasted = Array.from({ length: 6 }, (_, i) => task(`p${i}`, "done", { completed_date: "2026-01-05", completed_at: "2026-01-05T09:00:00Z" }));
    expect(why([...pasted, ...open])).toBe("no_finish_dates");
  });
  it("correction factor implies classic everywhere", () => {
    const a = project(older(undated), { correction: "factor" });
    expect(analyzeProject(a).forecast.primary).toBe("none");
    expect(taskChance({ project_id: "p", projects: [project([task("a", "in_progress", { started_date: "2026-02-02", due_date: "2026-02-27" })], { correction: "factor" })] }).tasks[0]?.status).toBe("not_enough_history");
  });
  it("milestones and the critical path work with no history at all", () => {
    const ts = older(undated).map((t) => ({ ...t, milestone_id: "m" }));
    const ms = (id: string) => ({ id, name: id, due_date: "2026-05-01", weight: 1, status: "active", order: 0 });
    const p = { ...project([...ts, task("z", "todo", { milestone_id: "n" }), task("y", "in_progress", { milestone_id: "o" })]), milestones: [ms("m"), ms("n"), ms("o")] };
    const rows = new Map(milestoneForecast(p).milestones.map((r) => [r.milestone_id, r]));
    expect(rows.get("m")).toMatchObject({ status: "forecast", model: "no_history", reason: null });
    expect(rows.get("n")).toMatchObject({ status: "no_forecast", reason: "too_few_tasks", p50_date: null });
    const cp = criticalPath({ ...p, dependencies: [{ task_id: "o1", depends_on_task_id: "o0" }] });
    expect(cp).toMatchObject({ available: true, duration_source: "learned" });
  });
  it("says when a project is larger than any the model saw", () => {
    const n = (k: number) => analyzeProject(project([...Array.from({ length: k }, (_, i) => task(`t${i}`, "todo")), task("s", "in_progress", { started_date: "2026-02-02" })])).forecast.monte_carlo;
    expect(n(50)).toMatchObject({ available: true, beyond_training: false });
    expect(n(12000)).toMatchObject({ available: true, beyond_training: true });
  });
});

describe("28.2 what a finish date must never do", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const T0 = dayNum("2026-06-12"); // a Friday
  const at = (k: number) => isoDate(T0 - Math.floor(k));
  const one = (id: string, status: TaskInput["status"], c: number, s: number | null = null, f: number | null = null) =>
    task(id, status, { created_date: at(c), created_at: `${at(c)}T09:00:00Z`, started_date: s === null ? null : at(s), completed_date: f === null ? null : at(f) });
  const sheet = (): TaskInput[] => {
    const span = 10 + rnd() * 300;
    const dated = rnd() < 0.7 ? 1 : rnd();
    const nd = Math.floor(rnd() * rnd() * 60);
    const doing = Math.floor(rnd() * 6);
    return [
      ...Array.from({ length: nd }, (_, i) => {
        const f = rnd() * span;
        const known = rnd() < dated;
        return one(`d${i}`, "done", f + 10 + rnd() * span, known ? f + rnd() * 9 : null, known ? f : null);
      }),
      ...Array.from({ length: 1 + Math.floor(rnd() * rnd() * 80) }, (_, i) => (i < doing ? one(`o${i}`, "in_progress", 41 + rnd() * span, rnd() < 0.8 ? rnd() * 40 : null) : one(`o${i}`, "todo", rnd() * span))),
    ];
  };
  const curve = (ts: TaskInput[], as_of = isoDate(T0)) => {
    const c = finishCurve(new Project({ ...project(ts), as_of }));
    return "reason" in c ? null : [0.05, 0.3, 0.5, 0.85, 0.95].map((p) => curveDays(curveAt(c, p)));
  };

  it("more open work never makes any date earlier", () => {
    const many = (n: number, of: (i: number) => TaskInput) => Array.from({ length: n }, (_, i) => of(i));
    const extra = [[one("x", "todo", 400)], [one("x", "todo", 0)], [one("x", "in_progress", 3, 1)], [one("x", "in_progress", 900)], many(10, (i) => one(`x${i}`, "todo", 0)), many(10, (i) => one(`x${i}`, "in_progress", 60, 50))];
    let compared = 0;
    for (let k = 0; k < 500; k++) {
      const ts = sheet();
      const a = curve(ts);
      for (const x of extra) {
        const b = curve([...ts, ...x]);
        if (!a || !b) continue;
        compared++;
        b.forEach((v, i) => expect(v).toBeGreaterThanOrEqual(a[i] as number));
      }
    }
    expect(compared).toBeGreaterThan(2000);
  });
  it("an untouched list moves smoothly from day to day, also through day 84 of an import", () => {
    const lists = [
      ...Array.from({ length: 60 }, sheet),
      [...Array.from({ length: 30 }, (_, i) => one(`d${i}`, "done", 40, 40 - i, 36 - i)), ...Array.from({ length: 30 }, (_, i) => one(`o${i}`, i < 5 ? "in_progress" : "todo", 40, i < 5 ? 8 : null))],
      [...Array.from({ length: 4 }, (_, i) => one(`d${i}`, "done", 40, 35, 10 + i)), ...Array.from({ length: 26 }, (_, i) => one(`o${i}`, i < 3 ? "in_progress" : "todo", 40, i < 3 ? 5 : null))],
    ];
    for (const ts of lists) {
      let last: number[] | null = null;
      for (let d = T0 + 3; d < T0 + 90; d++) {
        if (new Date(d * 864e5).getUTCDay() % 6 === 0) continue;
        const c = curve(ts, isoDate(d));
        if (last && c) {
          const jump = Math.abs((c[2] as number) - (last[2] as number));
          expect(jump).toBeLessThanOrEqual(Math.max(3, 0.12 * (last[2] as number)));
        }
        last = c;
      }
    }
  });
});
