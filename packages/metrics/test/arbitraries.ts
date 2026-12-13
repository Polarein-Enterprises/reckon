/** fast-check generators for canonical project input. */
import fc from "fast-check";
import { addCalendarDays } from "../src/index";
import type { ProjectInput, TaskInput, TaskStatus } from "../src/index";

export const START = "2026-01-05";
export const AS_OF = "2026-02-13"; // 29 working days after START with the holiday below
export const SPAN = 39; // calendar days START..AS_OF
export const CALENDAR = { working_weekdays: [1, 2, 3, 4, 5], holidays: ["2026-01-26", "2026-03-04"] };

const STATUSES: TaskStatus[] = ["todo", "in_progress", "blocked", "in_review", "done", "cancelled"];

export interface TaskSpec {
  status: TaskStatus;
  points: number | null;
  created: number; // calendar-day offset from START
  started: number | null; // offset >= created
  completedGap: number; // completed = started (or created) + gap, clamped to as_of
  parent: number | null; // index of an earlier task (made a subtask when that task is top-level)
  milestone: number | null;
  due: number | null; // offset from START, may be after as_of
}

export const taskSpec: fc.Arbitrary<TaskSpec> = fc.record({
  status: fc.constantFrom(...STATUSES),
  points: fc.option(fc.integer({ min: 0, max: 1300 }), { nil: null, freq: 4 }),
  created: fc.integer({ min: 0, max: SPAN }),
  started: fc.option(fc.integer({ min: 0, max: 20 }), { nil: null }),
  completedGap: fc.integer({ min: 0, max: 15 }),
  parent: fc.option(fc.nat(30), { nil: null, freq: 4 }),
  milestone: fc.option(fc.nat(3), { nil: null }),
  due: fc.option(fc.integer({ min: -5, max: 80 }), { nil: null }),
});

function day(offset: number): string {
  return addCalendarDays(START, offset);
}

export function buildTask(i: number, s: TaskSpec, topLevel: readonly boolean[]): TaskInput {
  const created = Math.min(s.created, SPAN);
  const startedOff = s.started === null ? null : Math.min(created + s.started, SPAN);
  const done = s.status === "done";
  const completedOff = done ? Math.min((startedOff ?? created) + s.completedGap, SPAN) : null;
  const parentIdx = s.parent !== null && s.parent < i && topLevel[s.parent] ? s.parent : null;
  return {
    id: `t${String(i).padStart(2, "0")}`,
    parent_id: parentIdx === null ? null : `t${String(parentIdx).padStart(2, "0")}`,
    milestone_id: s.milestone === null ? null : `m${s.milestone}`,
    status: s.status,
    points_c: s.points,
    size: null,
    created_at: `${day(created)}T09:00:00Z`,
    created_date: day(created),
    started_at: startedOff === null ? null : `${day(startedOff)}T10:00:00Z`,
    started_date: startedOff === null ? null : day(startedOff),
    completed_at: completedOff === null ? null : `${day(completedOff)}T16:00:00Z`,
    completed_date: completedOff === null ? null : day(completedOff),
    due_date: s.due === null ? null : day(s.due),
    assignees: [],
  };
}

export function buildTasks(specs: readonly TaskSpec[]): TaskInput[] {
  const topLevel: boolean[] = [];
  const out: TaskInput[] = [];
  specs.forEach((s, i) => {
    const t = buildTask(i, s, topLevel);
    topLevel.push(t.parent_id === null);
    out.push(t);
  });
  return out;
}

export const projectArb = fc
  .record({
    specs: fc.array(taskSpec, { maxLength: 30 }),
    method: fc.constantFrom("effort", "milestone", "count", "manual" as const),
    weights: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 0, maxLength: 4 }),
    withBaseline: fc.boolean(),
    target: fc.option(fc.integer({ min: 20, max: 120 }), { nil: null }),
    manualPct: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
  })
  .map(({ specs, method, weights, withBaseline, target, manualPct }): ProjectInput => {
    const tasks = buildTasks(specs);
    const items = tasks.filter((t) => t.parent_id === null);
    return {
      schema: "reckon.project.v1",
      as_of: AS_OF,
      project: {
        id: "p1",
        start_date: START,
        target_date: target === null ? null : day(target),
        progress_method: method,
      },
      calendar: CALENDAR,
      settings: { mc: { runs: 300 } },
      milestones: weights.map((w, i) => ({ id: `m${i}`, name: `M${i}`, due_date: day(15 + 10 * i), weight: w, status: "active", order: i })),
      tasks,
      events: [],
      status_updates: manualPct === null ? [] : [{ date: "2026-02-10", at: "2026-02-10T09:00:00Z", progress_pct: manualPct, author_id: "u1" }],
      baseline: withBaseline
        ? {
            id: "b1",
            created_date: START,
            start_date: START,
            target_date: target === null ? null : day(target),
            milestones: weights.map((_, i) => ({ id: `m${i}`, due_date: day(15 + 10 * i) })),
            tasks: items.map((t) => ({
              task_id: t.id,
              points_c: t.points_c ?? 300,
              due_date: t.due_date ?? null,
              milestone_id: t.milestone_id ?? null,
            })),
          }
        : null,
    };
  });

/** Fisher-Yates with a fast-check-provided seed list. */
export function permute<T>(xs: readonly T[], keys: readonly number[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = (keys[i % Math.max(keys.length, 1)] ?? 0) % (i + 1);
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}
