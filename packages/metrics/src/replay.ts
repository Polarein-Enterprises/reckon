/**
 * Rebuild project state as of a past date from the task event log, for snapshot backfill (MATH_SPEC.md 2.2:
 * "To backfill history, the backend replays task_events up to that day first").
 *
 * Semantics (current state is authoritative; history is undone from it):
 * - Tasks created after the date are dropped. Events, status updates dated after it are dropped.
 * - `status`, `points_c` (estimate events), `due_date` and `assignees` are rebuilt by undoing, newest first, every
 *   event of that type dated after the date: the field takes the event's `from` value. Fields without events keep
 *   their current value. This works for partial logs (tasks imported without history).
 * - `started_*` = the FIRST status event into `in_progress` dated on or before the date. If the log has no move into
 *   `in_progress` at all, the task's own `started_date` is kept when it is on or before the date.
 * - `completed_*` = the LATEST status event into `done` dated on or before the date, and only when the rebuilt status
 *   is `done`. With no such event, the task's own `completed_date` is kept when it is on or before the date; if that
 *   is later too, the task was open then (`in_progress` if started by the date, else `todo`).
 * - A task with no status events that is `in_progress` now but started after the date was `todo` then.
 * - Assignee events: an array `to`/`from` is the full list; a string `to` with null `from` adds a person, a string
 *   `from` with null `to` removes one, two strings swap one for the other.
 * - Baseline: the latest of `baselines` (or the input's baseline) created on or before the date; none -> null.
 * Event order is by `at`, ties keep input order.
 */
import { dayNum, type DayNum } from "./calendar";
import { cmpStr } from "./effort";
import type { BaselineInput, ProjectInput, TaskEvent, TaskInput } from "./types";

function byAt(a: TaskEvent, b: TaskEvent): number {
  return cmpStr(a.at, b.at);
}

function toPoints(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isSafeInteger(n)) throw new RangeError(`estimate event value is not integer hundredths: ${String(v)}`);
  return n;
}

function toDateOrNull(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function undoAssignee(list: string[], e: TaskEvent): string[] {
  const from = e.from;
  const to = e.to;
  if (Array.isArray(from) || Array.isArray(to)) return Array.isArray(from) ? from.map(String) : [];
  const out = [...list];
  if (typeof to === "string") {
    const i = out.indexOf(to);
    if (i >= 0) out.splice(i, 1);
  }
  if (typeof from === "string" && !out.includes(from)) out.push(from);
  return out;
}

/** Task state as of the end of local day `asOf`. Tasks created later are omitted. */
export function replayTasks(tasks: readonly TaskInput[], events: readonly TaskEvent[], asOf: string): TaskInput[] {
  const D: DayNum = dayNum(asOf);
  const byTask = new Map<string, TaskEvent[]>();
  for (const e of events) {
    const l = byTask.get(e.task_id);
    if (l) l.push(e);
    else byTask.set(e.task_id, [e]);
  }
  const out: TaskInput[] = [];
  for (const t of tasks) {
    if (t.created_date && dayNum(t.created_date) > D) continue;
    const evs = [...(byTask.get(t.id) ?? [])].sort(byAt);
    const after = evs.filter((e) => dayNum(e.date) > D);
    const upTo = evs.filter((e) => dayNum(e.date) <= D);
    const r: TaskInput = { ...t, assignees: [...(t.assignees ?? [])] };
    for (let i = after.length - 1; i >= 0; i--) {
      const e = after[i] as TaskEvent;
      if (e.type === "status") r.status = typeof e.from === "string" && e.from !== "" ? e.from : "todo";
      else if (e.type === "estimate") r.points_c = toPoints(e.from);
      else if (e.type === "due_date") r.due_date = toDateOrNull(e.from);
      else if (e.type === "assignee") r.assignees = undoAssignee(r.assignees ?? [], e);
    }
    const statusUpTo = upTo.filter((e) => e.type === "status");
    const anyStart = evs.some((e) => e.type === "status" && e.to === "in_progress");
    const firstStart = statusUpTo.find((e) => e.to === "in_progress");
    if (firstStart) {
      r.started_at = firstStart.at;
      r.started_date = firstStart.date;
    } else if (!anyStart && t.started_date && dayNum(t.started_date) <= D) {
      r.started_at = t.started_at ?? null;
      r.started_date = t.started_date;
    } else {
      r.started_at = null;
      r.started_date = null;
    }
    if (r.status === "done") {
      let lastDone: TaskEvent | undefined;
      for (const e of statusUpTo) if (e.to === "done") lastDone = e;
      if (lastDone) {
        r.completed_at = lastDone.at;
        r.completed_date = lastDone.date;
      } else if (t.completed_date && dayNum(t.completed_date) <= D) {
        r.completed_at = t.completed_at ?? null;
        r.completed_date = t.completed_date;
      } else {
        // Done now, finished after the date, and no log to say what it was: open at the date.
        r.completed_at = null;
        r.completed_date = null;
        r.status = r.started_date ? "in_progress" : "todo";
      }
    } else {
      r.completed_at = null;
      r.completed_date = null;
    }
    if (statusUpTo.length === 0 && after.length === 0 && r.status !== "done" && r.status !== "cancelled") {
      // No status history: a task started after the date was still to do then.
      if (r.status === "in_progress" && !r.started_date) r.status = "todo";
    }
    out.push(r);
  }
  return out;
}

/** Latest baseline created on or before the date (undated baselines always qualify). */
export function baselineAsOf(baselines: readonly BaselineInput[], asOf: string): BaselineInput | null {
  const D = dayNum(asOf);
  let best: BaselineInput | null = null;
  let bestDay = -Infinity;
  for (const b of baselines) {
    const day = b.created_date ? dayNum(b.created_date) : -Infinity;
    if (day <= D && day >= bestDay) {
      best = b;
      bestDay = day;
    }
  }
  return best;
}

/**
 * The canonical input as of an earlier date: replayed tasks, events and status updates up to that day, the baseline
 * in force then. Feed the result to `analyzeProject` to backfill a daily snapshot.
 */
export function projectAsOf(
  input: ProjectInput,
  asOf: string,
  opts: { baselines?: readonly BaselineInput[] } = {},
): ProjectInput {
  const D = dayNum(asOf);
  const events = input.events ?? [];
  const baselines = opts.baselines ?? (input.baseline ? [input.baseline] : []);
  return {
    ...input,
    as_of: asOf,
    tasks: replayTasks(input.tasks ?? [], events, asOf),
    events: events.filter((e) => dayNum(e.date) <= D),
    status_updates: (input.status_updates ?? []).filter((u) => dayNum(u.date) <= D),
    baseline: baselineAsOf(baselines, asOf),
  };
}
