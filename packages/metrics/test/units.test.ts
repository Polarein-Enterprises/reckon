/**
 * Unit tests for the building blocks: rationals and display rules, calendar, PRNG, replay, worker, explain.
 */
import { describe, expect, it } from "vitest";
import {
  Calendar,
  R,
  Rational,
  analyzeProject,
  computeProjectMetrics,
  cyrb128,
  dayNum,
  fmt1,
  fmt2,
  handleWorkerRequest,
  isoDate,
  isoWeek,
  medianHalfEven,
  percentDisplay,
  probabilityDisplay,
  projectAsOf,
  replayTasks,
  Sfc32,
  simulate,
  utf8,
} from "../src/index";
import { installWorker } from "../src/forecast/worker";
import type { TaskEvent } from "../src/index";
import { CAL, baselineOf, done, project, task } from "./helpers";

describe("Rational", () => {
  it("normalises and serialises", () => {
    expect(Rational.of(6, -8).toString()).toBe("-3/4");
    expect(Rational.of(0, 5).toString()).toBe("0/1");
    expect(R("4/11").add(R("7/11")).toString()).toBe("1/1");
    expect(R("0.95").toString()).toBe("19/20");
    expect(R(-9).toString()).toBe("-9/1");
    expect(() => Rational.of(1, 0)).toThrow();
    expect(() => R(0.1)).toThrow();
  });
  it("floor, ceil and half-even rounding, negatives included", () => {
    expect(R("-7/2").floor()).toBe(-4n);
    expect(R("-7/2").ceil()).toBe(-3n);
    expect(R("5/2").roundHalfEven()).toBe(2n);
    expect(R("7/2").roundHalfEven()).toBe(4n);
    expect(R("-5/2").roundHalfEven()).toBe(-2n);
    expect(R("-7/2").roundHalfEven()).toBe(-4n);
  });
  it("display rules of section 1.1", () => {
    expect(percentDisplay(R("4/11"))).toStrictEqual({ bp: 3636, display: 36, text: "36%" });
    expect(percentDisplay(R("996/1000")).text).toBe("99%");
    expect(percentDisplay(R("1/301")).text).toBe("<1%");
    expect(percentDisplay(R(0)).text).toBe("0%");
    expect(percentDisplay(R(1)).text).toBe("100%");
    expect(percentDisplay(R(1), true)).toStrictEqual({ bp: 9999, display: 99, text: "99%" });
    expect(percentDisplay(R("996/1000"), true).text).toBe("99%");
    expect(fmt2(R("5/8"))).toBe("0.62");
    expect(fmt2(R("6/7"))).toBe("0.86");
    expect(fmt2(R("-1/8"))).toBe("-0.12");
    expect(fmt1(R("600/7").mul(5).div(100))).toBe("4.3");
    expect(probabilityDisplay(1981, 2000)).toStrictEqual({ exact: "1981/2000", display: 99, text: ">99%" });
    expect(probabilityDisplay(1, 2000)).toStrictEqual({ exact: "1/2000", display: 1, text: "<1%" });
    expect(probabilityDisplay(0, 2000).text).toBe("0%");
    expect(probabilityDisplay(2000, 2000).text).toBe("100%");
    expect(medianHalfEven([101, 102])).toBe(102);
    expect(medianHalfEven([100, 200, 300, 500])).toBe(250);
  });
});

describe("Calendar", () => {
  const cal = new Calendar(CAL);
  it("section 2.1 functions", () => {
    expect(cal.betweenDates("2026-01-05", "2026-01-05")).toBe(0);
    expect(cal.indexDates("2026-01-05", "2026-01-05")).toBe(1);
    expect(cal.indexDates("2026-01-05", "2026-01-22")).toBe(14);
    expect(cal.indexDates("2026-01-05", "2026-02-20")).toBe(34); // holiday 26 Jan skipped
    expect(cal.addDates("2026-02-13", 22)).toBe("2026-03-18"); // 4 Mar holiday
    expect(isoDate(cal.prev(dayNum("2026-01-26")))).toBe("2026-01-23");
    expect(cal.lastN(dayNum("2026-01-28"), 7).map(isoDate)).toStrictEqual([
      "2026-01-19", "2026-01-20", "2026-01-21", "2026-01-22", "2026-01-23", "2026-01-27", "2026-01-28",
    ]);
  });
  it("fast between/add agree with day-by-day counting over long ranges and odd week patterns", () => {
    const odd = new Calendar({ working_weekdays: [2, 4, 6], holidays: ["2026-03-05", "2026-03-07", "2026-12-24"] });
    for (const c of [cal, odd]) {
      const a = dayNum("2025-11-20");
      for (let b = a - 3; b < a + 500; b += 7) {
        let n = 0;
        for (let x = a + 1; x <= b; x++) if (c.isWorkingDay(x)) n++;
        expect(c.between(a, b)).toBe(n);
      }
      for (let k = 0; k < 400; k += 13) {
        let x = a;
        let left = k;
        while (left > 0) {
          x++;
          if (c.isWorkingDay(x)) left--;
        }
        expect(c.add(a, k)).toBe(x);
      }
    }
  });
  it("ISO dates never drift and ISO weeks match ISO 8601", () => {
    expect(isoDate(dayNum("2024-02-29"))).toBe("2024-02-29");
    expect(() => dayNum("2026-02-30")).toThrow();
    expect(isoWeek(dayNum("2026-01-01"))).toStrictEqual({ year: 2026, week: 1 });
    expect(isoWeek(dayNum("2027-01-01"))).toStrictEqual({ year: 2026, week: 53 });
    expect(isoWeek(dayNum("2024-12-30"))).toStrictEqual({ year: 2025, week: 1 });
  });
});

describe("PRNG", () => {
  it("spec test vector", () => {
    expect(cyrb128("apples")).toStrictEqual([1353502818, 2189370424, 187770103, 4227467030]);
    const g = new Sfc32("apples");
    expect([g.nextU32(), g.nextU32(), g.nextU32()]).toStrictEqual([2954281479, 1861803365, 1066556031]);
  });
  it("UTF-8 encoding matches the standard for astral characters", () => {
    expect(utf8("€𝄞")).toStrictEqual([0xe2, 0x82, 0xac, 0xf0, 0x9d, 0x84, 0x9e]);
  });
  it("index rejects n outside 1..2^21", () => {
    const g = new Sfc32("x");
    expect(() => g.index(0)).toThrow();
    expect(() => g.index(2 ** 21 + 1)).toThrow();
  });
});

describe("replay", () => {
  const events: TaskEvent[] = [
    { task_id: "a", type: "status", from: "todo", to: "in_progress", at: "2026-01-06T10:00:00Z", date: "2026-01-06" },
    { task_id: "a", type: "status", from: "in_progress", to: "done", at: "2026-01-08T16:00:00Z", date: "2026-01-08" },
    { task_id: "a", type: "status", from: "done", to: "in_progress", at: "2026-01-12T09:00:00Z", date: "2026-01-12" },
    { task_id: "a", type: "status", from: "in_progress", to: "done", at: "2026-01-14T16:00:00Z", date: "2026-01-14" },
    { task_id: "a", type: "estimate", from: 200, to: 500, at: "2026-01-09T09:00:00Z", date: "2026-01-09" },
    { task_id: "a", type: "due_date", from: "2026-01-09", to: "2026-01-16", at: "2026-01-07T09:00:00Z", date: "2026-01-07" },
    { task_id: "a", type: "assignee", from: null, to: "u2", at: "2026-01-10T09:00:00Z", date: "2026-01-10" },
  ];
  const current = done("a", "2026-01-14", {
    started_at: "2026-01-06T10:00:00Z",
    started_date: "2026-01-06",
    points_c: 500,
    due_date: "2026-01-16",
    assignees: ["u1", "u2"],
  });

  it("rebuilds status, first start, latest completion, estimate, due date and assignees", () => {
    const at = (d: string) => replayTasks([current], events, d)[0];
    expect(at("2026-01-05")).toMatchObject({ status: "todo", started_date: null, completed_date: null, points_c: 200, due_date: "2026-01-09", assignees: ["u1"] });
    expect(at("2026-01-07")).toMatchObject({ status: "in_progress", started_date: "2026-01-06", completed_date: null, due_date: "2026-01-16" });
    expect(at("2026-01-08")).toMatchObject({ status: "done", completed_date: "2026-01-08", completed_at: "2026-01-08T16:00:00Z", points_c: 200 });
    expect(at("2026-01-12")).toMatchObject({ status: "in_progress", started_date: "2026-01-06", completed_date: null, points_c: 500, assignees: ["u1", "u2"] });
    expect(at("2026-01-20")).toStrictEqual(current);
  });

  it("drops tasks created later and tasks without history keep dates on or before the day", () => {
    const later = task("b", { created_date: "2026-01-20", created_at: "2026-01-20T09:00:00Z" });
    const noLog = done("c", "2026-01-15", { started_date: "2026-01-12", started_at: "2026-01-12T10:00:00Z" });
    const out = replayTasks([later, noLog], [], "2026-01-13");
    expect(out.map((t) => t.id)).toStrictEqual(["c"]);
    expect(out[0]).toMatchObject({ status: "in_progress", started_date: "2026-01-12", completed_date: null });
  });

  it("projectAsOf gives an input analyzeProject accepts, equal to the live report on the same day", () => {
    const tasks = [current, done("b", "2026-01-09", { points_c: 300 }), task("c", { created_date: "2026-01-13", created_at: "2026-01-13T09:00:00Z" })];
    const live = project(tasks, { as_of: "2026-01-20", events }, baselineOf(tasks, { created_date: "2026-01-05" }));
    expect(analyzeProject(projectAsOf(live, "2026-01-20"))).toStrictEqual(analyzeProject(live));
    const past = analyzeProject(projectAsOf(live, "2026-01-08"));
    expect(past.as_of).toBe("2026-01-08");
    expect(past.progress.items).toBe(2);
    expect(past.progress.done_items).toBe(1); // a done on the 8th, b not yet
  });

  it("picks the baseline in force on the day", () => {
    const tasks = [task("a", { due_date: "2026-01-30" })];
    const b1 = baselineOf(tasks, { id: "b1", created_date: "2026-01-05" });
    const b2 = baselineOf(tasks, { id: "b2", created_date: "2026-01-20" });
    expect(projectAsOf(project(tasks), "2026-01-10", { baselines: [b1, b2] }).baseline?.id).toBe("b1");
    expect(projectAsOf(project(tasks), "2026-01-21", { baselines: [b1, b2] }).baseline?.id).toBe("b2");
    expect(projectAsOf(project(tasks), "2026-01-04", { baselines: [b1, b2] }).baseline).toBeNull();
  });
});

describe("worker", () => {
  it("handles analyze and simulate requests and reports errors", () => {
    const inp = project([done("a", "2026-01-09"), task("b")]);
    const r = handleWorkerRequest({ id: 1, kind: "analyze", input: inp });
    expect(r.ok).toBe(true);
    const params = { remainingC: 900, doneC: [0, 300, 100], runs: 50, horizon: 2000, seed: "s" };
    const s = handleWorkerRequest({ id: 2, kind: "simulate", params });
    expect(s).toStrictEqual({ id: 2, ok: true, result: Array.from(simulate(params)) });
    const e = handleWorkerRequest({ id: 3, kind: "simulate", params: { ...params, doneC: [] } });
    expect(e.ok).toBe(false);
  });

  it("installs a message handler only in a worker-like scope", () => {
    expect(installWorker({})).toBe(false);
    const posted: unknown[] = [];
    let handler: ((ev: { data: unknown }) => void) | undefined;
    const scope = {
      postMessage: (m: unknown) => posted.push(m),
      addEventListener: (_: string, fn: (ev: { data: unknown }) => void) => {
        handler = fn;
      },
      importScripts: () => undefined,
    };
    expect(installWorker(scope)).toBe(true);
    handler?.({ data: { id: 7, kind: "simulate", params: { remainingC: 1, doneC: [1], runs: 3, horizon: 10, seed: "" } } });
    expect(posted).toStrictEqual([{ id: 7, ok: true, result: [1, 1, 1] }]);
  });
});

describe("computeProjectMetrics", () => {
  it("returns the report sections unchanged plus explain and snapshot", () => {
    const tasks = [
      done("a", "2026-01-09", { due_date: "2026-01-09", points_c: 200 }),
      done("b", "2026-01-14", { due_date: "2026-01-14" }),
      task("c", { status: "in_progress", due_date: "2026-01-21" }),
      done("c1", "2026-01-20", { parent_id: "c" }),
      task("c2", { parent_id: "c" }),
      task("d", { due_date: "2026-02-06", points_c: 500 }),
      task("e", { due_date: "2026-02-20", points_c: 200, status: "cancelled" }),
    ];
    const input = project(tasks, { as_of: "2026-01-22" }, baselineOf(tasks));
    const m = computeProjectMetrics(input);
    const { explain, snapshot, ...report } = m;
    expect(report).toStrictEqual(analyzeProject(input));
    expect(explain.as_of).toBe("2026-01-22");
    expect(explain.progress.done_ids).toStrictEqual(["a", "b"]);
    expect(explain.progress.partial_credit).toStrictEqual([{ task_id: "c", credit: "1/2", subtasks_done: 1, subtasks: 2 }]);
    expect(explain.progress.cancelled_ids).toStrictEqual(["e"]);
    expect(explain.schedule.descoped_ids).toStrictEqual(["e"]);
    expect(explain.schedule.plannable.map((p) => p.task_id)).toStrictEqual(["a", "b", "c", "d"]);
    expect(explain.throughput.completions.map((c) => c.task_id)).toStrictEqual(["a", "b"]);
    expect(explain.health.thresholds).toStrictEqual({ spi_on_track: "0.95", spi_at_risk: "0.85", p85_overrun_at_risk: "1/10", stale_days: 5 });
    expect(explain.health.sentence.length).toBeGreaterThan(0);
    expect(snapshot.as_of).toBe("2026-01-22");
    expect(snapshot.progress_bp).toBe(report.progress.bp);
    expect(snapshot.planned_bp).toBe(report.schedule.available ? report.schedule.planned_progress_display.bp : null);
    expect(snapshot.health_level).toBe(report.health.level);
    // JSON-safe: no bigint or class instances leak out
    expect(JSON.parse(JSON.stringify(m))).toStrictEqual(m);
  });
});
