/**
 * Edge cases beyond the golden files (BRIEF.md section 14; MATH_SPEC.md section 16).
 */
import { describe, expect, it } from "vitest";
import { analyzeProject, computeProjectMetrics, scorePerson } from "../src/index";
import type { TaskEvent } from "../src/index";
import { CAL, baselineOf, done, project, task } from "./helpers";

describe("no tasks", () => {
  it("progress null, forecasts none, health unknown, schedule unavailable even with a baseline", () => {
    const r = computeProjectMetrics(project([], {}, baselineOf([])));
    expect(r.progress.value).toBeNull();
    expect(r.progress.text).toBe("—");
    expect(r.forecast.primary).toBe("none");
    expect(r.health.level).toBe("unknown");
    expect(r.schedule).toStrictEqual({ available: false, reason: "zero_planned_value" });
    expect(r.explain.forecast.sentence).toBe("No tasks yet, so there is nothing to forecast.");
    expect(r.snapshot.progress_bp).toBeNull();
  });

  it("only cancelled tasks counts as no tasks", () => {
    const r = analyzeProject(project([task("a", { status: "cancelled" })]));
    expect(r.progress.items).toBe(0);
    expect(r.progress.cancelled_items).toBe(1);
    expect(r.health.signal).toBe("no_tasks");
  });
});

describe("no history", () => {
  it("as_of before the start: empty window, no Monte Carlo, no EWMA", () => {
    const r = analyzeProject(
      project([task("a", { created_date: "2026-01-02", created_at: "2026-01-02T09:00:00Z" })], { as_of: "2026-01-02" }),
    );
    expect(r.throughput.history_days).toBe(0);
    expect(r.throughput.window_days).toBe(0);
    expect(r.throughput.mean_daily_c).toBeNull();
    expect(r.forecast.primary).toBe("none");
    expect(r.forecast.monte_carlo).toStrictEqual({ available: false, reason: "history_too_short" });
    expect(r.health.level).toBe("unknown");
  });

  it("no start date and no created dates: history starts at as_of", () => {
    const r = analyzeProject(
      project([task("a", { created_date: null, created_at: null })], {
        project: { id: "p1", start_date: null, target_date: null, progress_method: "effort" },
      }),
    );
    expect(r.throughput.history_days).toBe(1);
    expect(r.stale.last_activity).toBe("2026-02-13");
  });
});

describe("all done", () => {
  it("100%, forecast done, health done and never stale, AT frozen at the last completion", () => {
    const tasks = [done("a", "2026-01-09", { due_date: "2026-01-09" }), done("b", "2026-01-14", { due_date: "2026-01-16" })];
    const r = computeProjectMetrics(project(tasks, { as_of: "2026-03-02" }, baselineOf(tasks)));
    expect(r.progress.display).toBe(100);
    expect(r.progress.text).toBe("100%");
    expect(r.forecast.primary).toBe("done");
    expect(r.forecast.finished).toBe("2026-01-14");
    expect(r.health).toStrictEqual({ level: "done", signal: "all_done", stale: false });
    expect(r.stale.stale).toBe(true); // the stale section itself still reports idle time
    if (!r.schedule.available) throw new Error("schedule should be available");
    expect(r.schedule.actual_days).toBe(8); // 5 Jan .. 14 Jan, not as_of
    expect(r.schedule.days_ahead_text).toBe("2 working days ahead");
  });
});

describe("scope added after done", () => {
  it("progress drops and the project is no longer done", () => {
    const tasks = [done("a", "2026-01-09"), done("b", "2026-01-12")];
    const before = analyzeProject(project(tasks));
    expect(before.forecast.primary).toBe("done");
    const after = analyzeProject(
      project([...tasks, task("c", { created_date: "2026-02-10", created_at: "2026-02-10T09:00:00Z", points_c: 600 })], {}, baselineOf(tasks)),
    );
    expect(after.progress.value).toBe("1/2");
    expect(after.health.level).not.toBe("done");
    expect(after.forecast.primary).not.toBe("done");
    expect(after.scope.growth).toBe("1/1");
    expect(after.scope.growth_display).toBe(100);
    expect(after.scope.added_last_5_days_c).toBe(600);
    expect(after.throughput.window_added_c).toBe(600);
  });
});

describe("unestimated", () => {
  it("median imputation with an odd count, reported in explain", () => {
    const r = computeProjectMetrics(
      project([done("a", "2026-01-09", { points_c: 100 }), task("b", { points_c: 500 }), task("c", { points_c: 800 }), task("d", { points_c: null })]),
    );
    expect(r.progress.imputed_points_c).toBe(500);
    expect(r.progress.total_c).toBe(1900);
    expect(r.explain.progress.unestimated_ids).toStrictEqual(["d"]);
    expect(r.explain.progress.notes[0]).toBe("1 task has no estimate; each counts as the median, 5 points.");
  });

  it("nothing estimated: one point each, equal to task count", () => {
    const r = analyzeProject(project([done("a", "2026-01-09", { points_c: null }), task("b", { points_c: null }), task("c", { points_c: null })]));
    expect(r.progress.imputation).toBe("unit");
    expect(r.progress.imputed_points_c).toBeNull();
    expect(r.progress.by_method.effort).toBe(r.progress.by_method.count);
  });

  it("subtask estimates are ignored; a parent counts once", () => {
    const r = analyzeProject(
      project([task("p", { points_c: 600 }), done("s1", "2026-01-09", { parent_id: "p", points_c: 9900 }), task("s2", { parent_id: "p", points_c: 9900 })]),
    );
    expect(r.progress.total_c).toBe(600);
    expect(r.progress.value).toBe("1/2");
  });
});

describe("re-opened", () => {
  const events: TaskEvent[] = [
    { task_id: "a", type: "status", from: "todo", to: "in_progress", at: "2026-01-05T10:00:00Z", date: "2026-01-05", actor_id: "u1", actor_role: "member" },
    { task_id: "a", type: "status", from: "in_progress", to: "done", at: "2026-01-07T16:00:00Z", date: "2026-01-07", actor_id: "u1", actor_role: "member" },
    { task_id: "a", type: "status", from: "done", to: "in_progress", at: "2026-01-08T09:00:00Z", date: "2026-01-08", actor_id: "u2", actor_role: "team_lead" },
  ];

  it("re-opened and not done again counts nowhere in throughput", () => {
    const r = analyzeProject(
      project([task("a", { status: "in_progress", started_date: "2026-01-05", started_at: "2026-01-05T10:00:00Z" }), done("b", "2026-01-09")], { events }),
    );
    expect(r.throughput.window_done_items).toBe(1);
    expect(r.progress.done_items).toBe(1);
  });

  it("scoring: a re-opened item waits 24 h and fails quality", () => {
    const evs: TaskEvent[] = [
      ...events,
      { task_id: "a", type: "status", from: "in_progress", to: "done", at: "2026-02-12T16:00:00Z", date: "2026-02-12", actor_id: "u1", actor_role: "member" },
    ];
    const a = done("a", "2026-02-12", { assignees: ["u1"], size: "M", points_c: null, due_date: "2026-02-20" });
    const inp = (asOfAt: string) => ({
      person_id: "u1",
      period: { start: "2026-02-01", end: "2026-02-28" },
      as_of: asOfAt.slice(0, 10),
      as_of_at: asOfAt,
      calendar: CAL,
      projects: [{ id: "p1", owner_id: "u9", tasks: [a], events: evs }],
    });
    const waiting = scorePerson(inp("2026-02-13T09:00:00Z"));
    expect(waiting.waiting_24h).toStrictEqual(["a"]);
    expect(waiting.components.delivery).toBe("0/1");
    const later = scorePerson(inp("2026-02-13T16:00:00Z"));
    expect(later.waiting_24h).toStrictEqual([]);
    expect(later.components.delivery).toBe("100/1");
    expect(later.components.quality).toBe("0/1");
  });
});

describe("moved due dates", () => {
  it("PV uses the baseline: moving every current due date changes nothing in the schedule", () => {
    const tasks = [task("a", { due_date: "2026-01-09" }), done("b", "2026-01-20", { due_date: "2026-01-16" }), task("c", { due_date: "2026-02-27" })];
    const base = baselineOf(tasks);
    const a = analyzeProject(project(tasks, {}, base));
    const moved = tasks.map((t) => ({ ...t, due_date: "2026-03-20" }));
    const b = analyzeProject(project(moved, {}, base));
    expect(b.schedule).toStrictEqual(a.schedule);
  });

  it("scoring: a member's move is ignored, a lead's move before the due date counts, a late lead move does not", () => {
    const mk = (actorRole: string, moveDate: string) => {
      const t = done("a", "2026-02-18", { assignees: ["u1"], size: "M", points_c: null, due_date: "2026-02-20" });
      const ev: TaskEvent = { task_id: "a", type: "due_date", from: "2026-02-10", to: "2026-02-20", at: `${moveDate}T09:00:00Z`, date: moveDate, actor_id: "x", actor_role: actorRole };
      return scorePerson({
        person_id: "u1",
        period: { start: "2026-02-01", end: "2026-02-28" },
        as_of: "2026-02-27",
        as_of_at: "2026-02-27T09:00:00Z",
        calendar: CAL,
        projects: [{ id: "p1", owner_id: "owner", tasks: [t], events: [ev] }],
      });
    };
    expect(mk("member", "2026-02-05").components.reliability).toBe("0/1");
    expect(mk("team_lead", "2026-02-05").components.reliability).toBe("100/1");
    expect(mk("team_lead", "2026-02-11").components.reliability).toBe("0/1");
  });
});

describe("zero planned value", () => {
  it("nothing planned yet: classic SPI null, SPI(t) defined and on plan", () => {
    const tasks = [task("a", { due_date: "2026-03-20" }), task("b", { due_date: "2026-03-27" })];
    const r = analyzeProject(project(tasks, { as_of: "2026-01-07" }, baselineOf(tasks)));
    if (!r.schedule.available) throw new Error("schedule should be available");
    expect(r.schedule.pv_c).toBe("0/1");
    expect(r.schedule.spi).toBeNull();
    expect(r.schedule.spi_t).toBe("1/1");
    expect(r.schedule.days_ahead_text).toBe("on plan");
    expect(r.schedule.planned_progress_display.text).toBe("0%");
  });

  it("baseline with zero total points: schedule unavailable", () => {
    const tasks = [task("a", { points_c: 0, due_date: "2026-03-20" })];
    const r = analyzeProject(project(tasks, {}, baselineOf(tasks)));
    expect(r.schedule).toStrictEqual({ available: false, reason: "zero_planned_value" });
  });

  it("no start date anywhere: schedule unavailable", () => {
    const tasks = [task("a", { due_date: "2026-03-20" })];
    const r = analyzeProject(
      project(tasks, { project: { id: "p1", start_date: null, target_date: null } }, baselineOf(tasks, { start_date: null })),
    );
    expect(r.schedule).toStrictEqual({ available: false, reason: "no_start_date" });
  });
});

describe("input validation", () => {
  it("rejects dates after as_of", () => {
    expect(() => analyzeProject(project([done("a", "2026-02-20")]))).toThrow(/after as_of/);
  });
  it("rejects fractional points", () => {
    expect(() => analyzeProject(project([task("a", { points_c: 2.5 })]))).toThrow(/integer/);
  });
});
