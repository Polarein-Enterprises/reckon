/**
 * The predicted line of the "predicted and actual work" chart up to today: what would be done by each day if every
 * started work item had taken its P50 length from the trained duration model, read as of the day it started (27.2).
 * Points and credit are the engine's own progress, so the line is on the same scale as the actual one.
 */
import { dayNum, isoDate } from "./calendar";
import { durationAnswer } from "./learned/masked";
import { LearnedWorkspace } from "./learned";
import { computeProgress } from "./progress";
import { Project } from "./project";
import type { TaskRiskInput } from "./tasks";
import type { TaskEvent, TaskInput } from "./types";

export interface PredictedDone {
  /** Finished work items whose start day is unknown: they cannot be predicted. */
  unpredicted_items: number;
  /** Points predicted done at the end of each day asked for, in hundredths. */
  points: { date: string; done_c: number }[];
}

/**
 * The item as it stood at the end of its start day: later changes of due date, estimate and assignee are undone, so the
 * length predicted for a finished item never rests on what became known while it was under way.
 */
function atStart(t: TaskInput, events: readonly TaskEvent[]): TaskInput {
  const later = events.filter((e) => e.date > (t.started_date as string)).sort((p, q) => (p.at < q.at ? -1 : p.at > q.at ? 1 : 0));
  if (later.length === 0) return t;
  const out: TaskInput = { ...t };
  const due = later.find((e) => e.type === "due_date");
  if (due) out.due_date = (due.from as string | null | undefined) ?? null;
  const est = later.find((e) => e.type === "estimate");
  if (est) out.points_c = (est.from as number | null | undefined) ?? null;
  let who = [...(t.assignees ?? [])];
  for (const e of later.filter((x) => x.type === "assignee").reverse()) {
    if (e.to) who = who.filter((x) => x !== e.to);
    if (e.from) who.unshift(e.from as string);
  }
  out.assignees = who;
  return out;
}

/** Null when the trained models are off, or when too few finished items have a start day to draw an honest line. */
export function predictedDone(inp: TaskRiskInput, dates: readonly string[]): PredictedDone | null {
  const all = inp.projects.map((p) => new Project(p));
  const pr = all.find((p) => p.id === inp.project_id);
  if (!pr) throw new RangeError("project_id is not among the projects");
  if (pr.settings.mc.correction !== "learned") return null;
  const ws = new LearnedWorkspace(all);
  const by = new Map<string, string>();
  let done = 0;
  let missing = 0;
  const events = new Map<string, TaskEvent[]>();
  for (const e of pr.events) {
    const mine = events.get(e.task_id);
    if (mine) mine.push(e);
    else events.set(e.task_id, [e]);
  }
  for (const t of pr.items) {
    if (t.status === "done") done++;
    if (!t.started_date) {
      if (t.status === "done") missing++;
      continue;
    }
    // Day 1 is the start day, as in the cycle time (6.1).
    by.set(t.id, isoDate(pr.cal.dateOfIndex(dayNum(t.started_date), durationAnswer(pr, ws, atStart(t, events.get(t.id) ?? []), pr.settings.mc.duration_model).p50)));
  }
  if (by.size === 0 || missing * 5 > done) return null;
  const points = dates.map((date) => {
    const tasks = pr.items.map((t): TaskInput => ({ id: t.id, status: (by.get(t.id) ?? "9999") <= date ? "done" : "todo", points_c: t.points_c ?? null }));
    return { date, done_c: computeProgress(new Project({ as_of: date, project: { id: pr.id }, tasks })).done_c };
  });
  return { unpredicted_items: missing, points };
}
