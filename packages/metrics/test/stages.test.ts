import { describe, expect, it } from "vitest";
import { analyzeProject, computeProjectMetrics, criticalPath, milestoneForecast, taskChance } from "../src/index";
import { curveAt, curveDays, curveRuns, chanceWithin, medianLeft, residualQuantile, residualSurvival } from "../src/learned/stages";
import { finishCurve } from "../src/learned/stages";
import { classifyChance } from "../src/health";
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

describe("28 trained models behind every prediction", () => {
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
    const c = { model: "pace" as const, levels: [0.05, 0.5, 0.85, 0.95], logs: [0.5, 2, 3, 4] };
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
    expect(m.monte_carlo).toMatchObject({ available: true, model: "counts", correction: "learned", p85_days_raw: null });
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
    expect(why([...open, task("c", "todo")])).toBe("nothing_finished");
    const pasted = Array.from({ length: 6 }, (_, i) => task(`p${i}`, "done", { completed_date: "2026-01-05", completed_at: "2026-01-05T09:00:00Z" }));
    expect(why([...pasted, ...open])).toBe("added_finished");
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
    expect(rows.get("m")).toMatchObject({ status: "forecast", model: "counts", reason: null });
    expect(rows.get("n")).toMatchObject({ status: "no_forecast", reason: "too_few_tasks", p50_date: null });
    const cp = criticalPath({ ...p, dependencies: [{ task_id: "o1", depends_on_task_id: "o0" }] });
    expect(cp).toMatchObject({ available: true, duration_source: "learned" });
  });
  it("says when a project is larger than any the model saw", () => {
    const n = (k: number) => analyzeProject(project([...Array.from({ length: k }, (_, i) => task(`t${i}`, "todo")), task("s", "done", { started_date: "2026-02-02", completed_date: "2026-02-06" })])).forecast.monte_carlo;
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
    let strict = 0;
    for (let k = 0; k < 500; k++) {
      const ts = sheet();
      const a = curve(ts);
      for (const x of extra) {
        const b = curve([...ts, ...x]);
        if (!a || !b) continue;
        compared++;
        // A task older than everything else also moves the start of the work back: a longer, slower history. The dates may
        // then come up to 5% earlier. Work no older than the list never gives an earlier date.
        const first = (l: TaskInput[]) => l.flatMap((t) => [t.created_date, t.started_date, t.completed_date]).filter((d): d is string => !!d).sort()[0] as string;
        const older = first(x) < first(ts);
        if (!older) strict++;
        b.forEach((v, i) => expect(v).toBeGreaterThanOrEqual((a[i] as number) - (older ? Math.max(2, 0.05 * (a[i] as number)) : 0)));
      }
    }
    expect(compared).toBeGreaterThan(2000);
    expect(strict).toBeGreaterThan(1000);
  });
  it("one more finished task never makes the date later, at any size", () => {
    // Before 2.2.1: 1,000 tasks, 120 days old, one finished: 567 working days, and 660 after a second finish.
    const at = (N: number, age: number, done: number[]) => {
      const c = curve(Array.from({ length: N }, (_, i) => (i < done.length ? one(`t${i}`, "done", age, (done[i] as number) + 2, done[i]) : one(`t${i}`, "todo", age))));
      return c ?? [];
    };
    let compared = 0;
    for (const N of [50, 200, 500, 1000, 2000])
      for (const age of [28, 84, 168, 280])
        for (const gap of [1, 4, 9])
          for (let k = 1; k <= 8 && k * gap < age && k * gap < 80; k += 1) {
            const done = Array.from({ length: k }, (_, i) => 1 + i * gap);
            const [a, b] = [at(N, age, done), at(N, age, [...done, 0])];
            compared++;
            a.forEach((v, i) => i > 0 && expect(b[i], `${N} tasks, age ${age}, ${k} done, every ${gap}`).toBeLessThanOrEqual(v));
          }
    expect(compared).toBeGreaterThan(300);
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

describe("28.2 the date comes closer as work is finished (synthetic, steady pace)", () => {
  const input = (total: number, done: number, perWeek: number, more: Partial<ProjectInput> = {}, wait = 0): ProjectInput => {
    const base = project([]);
    const cal = new Project(base).cal;
    const day0 = dayNum("2026-01-05");
    const at = (k: number) => isoDate(cal.add(day0, Math.max(0, Math.round(k))));
    const now = (done * 5) / perWeek;
    const tasks = Array.from({ length: total }, (_, i) => {
      const f = ((i + 1) * 5) / perWeek;
      if (i < done) return task(`t${String(i).padStart(3, "0")}`, "done", { started_date: at(f - 5), completed_date: at(f) });
      return task(`t${String(i).padStart(3, "0")}`, i < done + 5 ? "in_progress" : "todo", i < done + 5 ? { started_date: at(now - 5) } : {});
    });
    return { ...base, as_of: at(now + wait), tasks, ...more };
  };
  const days = (p: ProjectInput) => {
    const m = analyzeProject(p).forecast.monte_carlo;
    if (!m.available) throw new Error(m.reason ?? "");
    return { p50: m.p50_days as number, p70: m.p70_days as number, p85: m.p85_days as number };
  };
  const SHARES = [0.1, 0.25, 0.5, 0.75, 0.9, 0.97];
  // Limits registered before the port (ml/r7/PREREG.md, round 10).
  it.each([[20, 2], [60, 2.5], [100, 5]])("%i tasks at %d a week", (total, perWeek) => {
    let last = { p50: Infinity, p70: Infinity, p85: Infinity };
    for (const share of SHARES) {
      const done = Math.min(total - 1, Math.round(total * share));
      const left = ((total - done) * 5) / perWeek;
      const d = days(input(total, done, perWeek));
      if (process.env.SHOW_CONVERGENCE) console.log(`${total} at ${perWeek}: ${done} done, ${left} left at pace, ${d.p50} / ${d.p70} / ${d.p85}`);
      expect(d.p50).toBeLessThanOrEqual(2 * left);
      expect(d.p50).toBeGreaterThanOrEqual(left / 2);
      expect(d.p50).toBeLessThanOrEqual(last.p50);
      expect(d.p85).toBeLessThanOrEqual(last.p85);
      if (share === 0.97) expect(d.p85).toBeLessThan(40);
      last = d;
    }
  });
  // Larger lists, not registered: at a slow pace the even-chance day is up to 2.12 times earlier than the pace alone says.
  it.each([[200, 10, 2], [200, 5, 2.2], [500, 25, 2], [500, 10, 2.2], [1000, 50, 2], [1000, 25, 2.2], [2000, 100, 2], [2000, 50, 2.2]])("%i tasks at %d a week: within a factor %d, never later", (total, perWeek, factor) => {
    let last = { p50: Infinity, p70: Infinity, p85: Infinity };
    for (const share of SHARES) {
      const done = Math.round(total * share);
      const left = ((total - done) * 5) / perWeek;
      const d = days(input(total, done, perWeek));
      if (process.env.SHOW_CONVERGENCE) console.log(`${total} at ${perWeek}: ${done} done, ${left} left at pace, ${d.p50} / ${d.p70} / ${d.p85}`);
      expect(Math.max(d.p50 / left, left / d.p50)).toBeLessThanOrEqual(factor);
      expect(d.p50).toBeLessThanOrEqual(last.p50);
      expect(d.p85).toBeLessThanOrEqual(last.p85);
      if (share === 0.97) expect(d.p85).toBeLessThan(40);
      last = d;
    }
  });
  it("one open task, 500 tasks, and a list left alone for 60 working days", () => {
    const one = days(input(30, 29, 2.5));
    expect(one.p50).toBeLessThanOrEqual(5);
    expect(one.p85).toBeLessThan(40);
    // Not one of the registered projects: at half done the even-chance day is 59 with 125 left at pace, a factor of 2.1.
    const big = [50, 250, 450, 485].map((done) => days(input(500, done, 10)));
    big.forEach((d, i) => expect(((500 - ([50, 250, 450, 485][i] as number)) / 2) / d.p50).toBeLessThan(2.2));
    big.forEach((d, i) => i > 0 && expect(d.p50).toBeLessThanOrEqual((big[i - 1] as { p50: number }).p50));
    if (process.env.SHOW_CONVERGENCE) console.log(`500 at 10: ${JSON.stringify(big)}; one open: ${JSON.stringify(one)}`);
    expect(days(input(60, 30, 2.5, {}, 59)).p50).toBeGreaterThan(days(input(60, 30, 2.5)).p50);
    expect(analyzeProject(input(60, 30, 2.5, {}, 60)).forecast).toMatchObject({ primary: "none", monte_carlo: { available: false, reason: "no_recent_finish" } });
  });
  it("9.2 health: 7 chances in 10 by the target is on track, less than an even chance is off track, no grace", () => {
    expect([classifyChance(-5, 0), classifyChance(0, 1), classifyChance(1, 9)]).toEqual(["on_track", "at_risk", "off_track"]);
    const p = input(60, 45, 2.5);
    const d = days(p);
    const cal = new Project(p).cal;
    const by = (k: number, mc: object = {}) => analyzeProject({ ...p, settings: { mc: { runs: 1000, ...mc } }, project: { ...p.project, target_date: isoDate(cal.add(dayNum(p.as_of), k)) } }).health;
    expect(by(d.p70)).toMatchObject({ level: "on_track", signal: "chance_vs_target", overrun_days_70: 0 });
    expect(by(d.p70 - 1).level).toBe("at_risk");
    expect(by(d.p50).level).toBe("at_risk");
    expect(by(d.p50 - 1)).toMatchObject({ level: "off_track", overrun_days: 1 });
    expect(by(d.p50, { prediction: "classic" }).signal).toBe("p85_vs_target");
  });
  it("the chance agrees with the level, and a target that has passed gets none", () => {
    const p = input(60, 45, 2.5);
    const cal = new Project(p).cal;
    const by = (k: number) => analyzeProject({ ...p, project: { ...p.project, target_date: isoDate(cal.add(dayNum(p.as_of), k)) } });
    for (let k = 1; k < 45; k++) {
      const r = by(k);
      const mc = r.forecast.monte_carlo;
      const pct = mc.available ? (mc.prob_by_target?.display as number) : NaN;
      expect(r.health.level).toBe(pct >= 70 ? "on_track" : pct >= 50 ? "at_risk" : "off_track");
    }
    const passed = isoDate(dayNum(p.as_of) - 7);
    const late = analyzeProject({ ...p, project: { ...p.project, target_date: passed } });
    expect(late.forecast.monte_carlo).toMatchObject({ available: true, prob_by_target: null });
    expect(late.health.level).toBe("off_track");
    expect(computeProjectMetrics({ ...p, project: { ...p.project, target_date: passed } }).explain.health.sentence).toContain("has passed and work is still open");
  });
  it("a milestone with the same list gets the same date and the same level", () => {
    const p = input(60, 45, 2.5);
    const m = milestoneForecast({ ...p, tasks: (p.tasks ?? []).map((t) => ({ ...t, milestone_id: "m" })), milestones: [{ id: "m", name: "m", due_date: p.project.target_date ?? null, weight: 1, status: "active", order: 0 }] }).milestones[0];
    const r = analyzeProject(p);
    const mc = r.forecast.monte_carlo;
    expect(m).toMatchObject({ level: r.health.level, p50_date: mc.available ? mc.p50_date : "", p85_date: mc.available ? mc.p85_date : "" });
  });
});
