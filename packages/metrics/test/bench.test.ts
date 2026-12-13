/**
 * Performance budget (ARCHITECTURE.md): computeProjectMetrics on 500 tasks with 10,000 Monte Carlo runs < 500 ms.
 *
 * Wall-clock limits are unreliable on a loaded machine (FL2), so this suite runs only when BENCH=1:
 * `BENCH=1 pnpm --filter @reckon/metrics bench` locally, and a dedicated CI step on a quiet runner.
 * Sections 21-23 (1.4.0): analysePerson on 500 tasks < 100 ms.
 */
import { describe, expect, it } from "vitest";
import {
  addCalendarDays,
  ageingWip,
  analysePerson,
  analyseTeam,
  computeProjectMetrics,
  criticalPath,
  milestoneForecast,
  scoreInterval,
  taskChance,
  throughputPredictability,
  workConcentration,
} from "../src/index";
import type { ProjectInput, TaskInput, TaskEvent } from "../src/index";

/** Deterministic pseudo-random integers (LCG) so the fixture is the same on every run. */
function lcg(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
}

export function bigProject(nTasks = 500, runs = 10_000): ProjectInput {
  const rnd = lcg(42);
  const start = "2026-01-05";
  const asOf = "2026-04-24"; // ~80 working days in
  const tasks: TaskInput[] = [];
  const events: TaskEvent[] = [];
  const milestones = Array.from({ length: 8 }, (_, i) => ({
    id: `m${i}`,
    name: `Milestone ${i + 1}`,
    due_date: addCalendarDays(start, 21 * (i + 1)),
    weight: 1 + (i % 3),
    status: "active",
    order: i,
  }));
  for (let i = 0; i < nTasks; i++) {
    const created = rnd(100);
    const r = rnd(100);
    const status = r < 55 ? "done" : r < 70 ? "in_progress" : r < 75 ? "blocked" : r < 80 ? "in_review" : r < 95 ? "todo" : "cancelled";
    const startedOff = status === "todo" ? null : Math.min(created + rnd(10), 109);
    const completedOff = status === "done" ? Math.min((startedOff ?? created) + 1 + rnd(12), 109) : null;
    const id = `t${i}`;
    const parent = i > 20 && rnd(10) === 0 ? `t${rnd(20)}` : null;
    const t: TaskInput = {
      id,
      parent_id: parent,
      milestone_id: `m${rnd(8)}`,
      status: status as TaskInput["status"],
      points_c: rnd(8) === 0 ? null : [100, 200, 300, 500, 800, 1300][rnd(6)] ?? 300,
      size: null,
      created_at: `${addCalendarDays(start, created)}T09:00:00Z`,
      created_date: addCalendarDays(start, created),
      started_at: startedOff === null ? null : `${addCalendarDays(start, startedOff)}T10:00:00Z`,
      started_date: startedOff === null ? null : addCalendarDays(start, startedOff),
      completed_at: completedOff === null ? null : `${addCalendarDays(start, completedOff)}T16:00:00Z`,
      completed_date: completedOff === null ? null : addCalendarDays(start, completedOff),
      due_date: addCalendarDays(start, 5 + rnd(160)),
      assignees: [`u${rnd(6)}`],
    };
    tasks.push(t);
    if (startedOff !== null) {
      events.push({ task_id: id, type: "status", from: "todo", to: "in_progress", at: t.started_at as string, date: t.started_date as string, actor_id: "u1", actor_role: "member" });
    }
    if (completedOff !== null) {
      events.push({ task_id: id, type: "status", from: "in_progress", to: "done", at: t.completed_at as string, date: t.completed_date as string, actor_id: "u1", actor_role: "member" });
    }
  }
  return {
    schema: "reckon.project.v1",
    as_of: asOf,
    project: { id: "bench", start_date: start, target_date: "2026-07-31", progress_method: "effort" },
    calendar: { working_weekdays: [1, 2, 3, 4, 5], holidays: ["2026-01-26", "2026-03-04", "2026-04-03"] },
    settings: { mc: { runs } },
    milestones,
    tasks,
    events,
    status_updates: [],
    baseline: {
      id: "b1",
      created_date: start,
      start_date: start,
      target_date: "2026-07-31",
      milestones: milestones.map((m) => ({ id: m.id, due_date: m.due_date })),
      tasks: tasks
        .filter((t) => t.parent_id === null)
        .map((t, i) => ({
          task_id: t.id,
          points_c: t.points_c ?? 300,
          due_date: i % 3 === 0 ? null : (t.due_date ?? null),
          milestone_id: t.milestone_id ?? null,
        })),
    },
  };
}

describe.skipIf(process.env.BENCH !== "1")("performance", () => {
  it("computeProjectMetrics: 500 tasks, 10,000 runs, under 500 ms", () => {
    const input = bigProject();
    const c0 = performance.now();
    computeProjectMetrics(input); // first call: includes JIT warm-up
    const first = performance.now() - c0;
    const times: number[] = [];
    let out = computeProjectMetrics(input);
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      out = computeProjectMetrics(input);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[2] as number;
    const cold = (() => {
      const t0 = performance.now();
      computeProjectMetrics(bigProject(500, 10_000));
      return performance.now() - t0;
    })();
    console.log(
      `computeProjectMetrics 500 tasks x 10,000 runs: median ${median.toFixed(1)} ms, max ${(times[4] as number).toFixed(1)} ms; ` +
        `primary=${out.forecast.primary} p85=${out.forecast.monte_carlo.available ? out.forecast.monte_carlo.p85_days : "-"}; fresh input ${cold.toFixed(1)} ms; first call ${first.toFixed(1)} ms`,
    );
    expect(out.forecast.primary).toBe("monte_carlo");
    expect(out.schedule.available).toBe(true);
    expect(median).toBeLessThan(500);
    expect(first).toBeLessThan(500);
  });
});

describe.skipIf(process.env.BENCH !== "1")("performance, sections 18-20", () => {
  function median5(f: () => unknown): number {
    f();
    const ts: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      f();
      ts.push(performance.now() - t0);
    }
    ts.sort((a, b) => a - b);
    return ts[2] as number;
  }

  it("milestones, task chance, ageing, critical path, concentration, predictability and score interval on 500 tasks", () => {
    const input = bigProject();
    const items = (input.tasks ?? []).filter((t) => t.parent_id === null && t.status !== "done" && t.status !== "cancelled");
    const deps = items.slice(1).map((t, i) => ({ task_id: t.id, depends_on_task_id: (items[i % 7 === 0 ? 0 : i] as TaskInput).id }));
    const risk = { project_id: "bench", projects: [input] };
    const score = {
      person_id: "u1",
      period: { start: "2026-03-01", end: "2026-03-31" },
      as_of: input.as_of,
      as_of_at: `${input.as_of}T18:00:00Z`,
      calendar: input.calendar ?? {},
      projects: [{ id: "bench", owner_id: "u0", tasks: input.tasks ?? [], events: input.events ?? [] }],
    };
    const t = {
      milestoneForecast: median5(() => milestoneForecast(input)),
      taskChance: median5(() => taskChance(risk)),
      ageingWip: median5(() => ageingWip(risk)),
      criticalPath: median5(() => criticalPath({ ...input, dependencies: deps })),
      workConcentration: median5(() => workConcentration({ project: input })),
      throughputPredictability: median5(() => throughputPredictability(input)),
      scoreInterval: median5(() => scoreInterval(score)),
    };
    console.log(Object.entries(t).map(([k, v]) => `${k} ${v.toFixed(1)} ms`).join("; "));
    expect(milestoneForecast(input).available).toBe(true);
    expect(criticalPath({ ...input, dependencies: deps }).available).toBe(true);
    expect(scoreInterval(score).available).toBe(true);
    for (const v of Object.values(t)) expect(v).toBeLessThan(500);
  });
});

/** The 500-task project with 1.4.0 fields: categories, hours on a few items, recurring tasks, blocked/unblocked spells
 * and review steps, actors in the person-id space. */
export function bigWorkProject(): ProjectInput {
  const base = bigProject();
  const rnd = lcg(7);
  const cats = ["build", "fix", "design", "write", "research", "review", "operate", "support", "other"];
  const events: TaskEvent[] = [];
  const tasks = (base.tasks ?? []).map((t, i) => {
    const out: TaskInput = { ...t, category: rnd(5) === 0 ? null : (cats[rnd(cats.length)] as string), recurrence_id: i % 25 === 0 ? `r${i % 3}` : null };
    if (t.started_date && rnd(4) === 0) {
      const b = addCalendarDays(t.started_date, 1);
      const u = addCalendarDays(t.started_date, 2 + rnd(3));
      const end = t.completed_date ?? base.as_of;
      if (u < end) {
        events.push({ task_id: t.id, type: "blocked", from: null, to: null, at: `${b}T11:00:00Z`, date: b, actor_id: t.assignees?.[0] ?? "u1", actor_role: "member" });
        events.push({ task_id: t.id, type: "unblocked", from: null, to: null, at: `${u}T11:00:00Z`, date: u, actor_id: `u${rnd(6)}`, actor_role: "member" });
      }
    }
    return out;
  });
  for (const e of base.events ?? []) {
    const t = tasks.find((x) => x.id === e.task_id) as TaskInput;
    if (e.to === "done" && rnd(3) === 0) {
      const day = e.date;
      events.push({ ...e, to: "in_review", at: `${day}T12:00:00Z`, actor_id: t.assignees?.[0] ?? "u1" });
      events.push({ ...e, from: "in_review", to: "done", actor_id: `u${rnd(6)}` });
    } else {
      events.push({ ...e, actor_id: t.assignees?.[0] ?? "u1" });
    }
  }
  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { ...base, tasks, events };
}

describe.skipIf(process.env.BENCH !== "1")("performance, sections 21-23", () => {
  function median5(f: () => unknown): number {
    f();
    const ts: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      f();
      ts.push(performance.now() - t0);
    }
    ts.sort((a, b) => a - b);
    return ts[2] as number;
  }

  it("analysePerson on 500 tasks under 100 ms; analyseTeam reported", () => {
    const input = bigWorkProject();
    const person = {
      person_id: "u1",
      as_of: input.as_of,
      as_of_at: `${input.as_of}T18:00:00Z`,
      calendar: input.calendar ?? {},
      period: { start: "2026-03-01", end: "2026-03-31" },
      score_history: ["70", "64", "75", "68", "72", "66", "71"].map((v, i) => ({ period: `2025-${String(i + 6).padStart(2, "0")}`, value: v })),
      projects: [input],
    };
    const team = { people: ["u0", "u1", "u2", "u3", "u4", "u5"], as_of: input.as_of, calendar: input.calendar ?? {}, projects: [input] };
    const r = analysePerson(person);
    const tp = median5(() => analysePerson(person));
    const tt = median5(() => analyseTeam(team));
    const shown = Object.values(r.measures).filter((m) => m.available).length;
    const missing = Object.entries(r.measures).filter(([, m]) => !m.available).map(([k, m]) => `${k}: ${m.reason}`);
    console.log(`analysePerson 500 tasks: median ${tp.toFixed(1)} ms (${shown}/${Object.keys(r.measures).length} measures available; not available: ${missing.join(", ")}); analyseTeam 6 people: median ${tt.toFixed(1)} ms`);
    expect(shown).toBeGreaterThanOrEqual(10);
    expect(tp).toBeLessThan(100);
  });
});
