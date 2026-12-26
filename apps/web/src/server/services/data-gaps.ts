import { addedFinished } from "@reckon/metrics";

/**
 * What is missing or contradictory in a project's tasks: the problem, what it may do to the numbers, and how to fix it.
 * Exact counts of rows, worst first. Pure, so it is tested without a database.
 */
export interface GapTask {
  id: string;
  title: string;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  /** Local days; null when nothing was recorded. */
  startedOn: string | null;
  completedOn: string | null;
  /** The day the row was added; a sub-task is not read for the pace. */
  addedOn: string;
  isSubtask: boolean;
  sized: boolean;
  assigned: boolean;
}

export interface DataGapDTO {
  id: "completed" | "added_done" | "crossed" | "due" | "assignee" | "size" | "started";
  tone: "warning" | "neutral";
  text: string;
  effect: string;
  fix: string;
  /** The first tasks it concerns. */
  tasks: { id: string; title: string }[];
  count: number;
}

const NAMED = 5;

export function dataGaps(tasks: readonly GapTask[]): DataGapDTO[] {
  const live = tasks.filter((t) => t.status !== "cancelled");
  const open = live.filter((t) => t.status !== "done");
  const done = live.filter((t) => t.status === "done");
  const out: DataGapDTO[] = [];
  const add = (id: DataGapDTO["id"], tone: DataGapDTO["tone"], list: readonly GapTask[], text: (n: number, one: boolean) => string, effect: string, fix: string) => {
    if (list.length === 0) return;
    out.push({ id, tone, text: text(list.length, list.length === 1), effect, fix, tasks: list.slice(0, NAMED).map((t) => ({ id: t.id, title: t.title })), count: list.length });
  };
  const of = (n: number, all: number, noun: string) => `${n} of ${all} ${noun}${all === 1 ? "" : "s"} ${n === 1 || all === 1 ? "has" : "have"}`;
  add("completed", "warning", done.filter((t) => !t.completedOn), (n) => `${of(n, done.length, "finished task")} no finish date.`, 2 * done.filter((t) => !t.completedOn).length > done.length ? "The pace leaves them out, so a predicted finish is only a rough estimate, or missing." : "The pace leaves them out, so the predicted finish may be too late.", "Set the finish date, or move the task to done again.");
  const main = done.filter((t) => !t.isSubtask);
  const bulk = addedFinished(main.map((t) => ({ id: t.id, status: "done", created_date: t.addedOn, started_date: t.startedOn, completed_date: t.completedOn })));
  add("added_done", "warning", main.filter((t) => bulk.has(t.id)), (n) => `${n} of ${main.length} finished tasks were added already finished.`, "Their finish date is the day they were added, so it shows no pace.", "New tasks count once they are moved to done.");
  add("crossed", "warning", live.filter((t) => t.startDate && t.dueDate && t.startDate > t.dueDate), (n, one) => `${n} ${one ? "task starts after its due date" : "tasks start after their due dates"}.`, "One of the two dates is probably wrong, so lateness may be wrong too.", "Correct the start or the due date.");
  const undated = open.filter((t) => !t.dueDate);
  add("due", undated.length * 2 > open.length ? "warning" : "neutral", undated, (n) => `${of(n, open.length, "open task")} no due date.`, "They can be late without showing up as a risk.", "Fill in the due dates.");
  add("started", "neutral", live.filter((t) => t.status !== "todo" && !t.startedOn), (n, one) => `${n} started or finished ${one ? "task has" : "tasks have"} no start date.`, "How long they took is unknown, so the predicted line may begin only today.", "Move tasks to in progress when work begins, or fill in the start.");
  add("assignee", "neutral", open.filter((t) => !t.assigned), (n) => `${of(n, open.length, "open task")} no one assigned.`, "Nobody's workload includes them.", "Assign them.");
  add("size", "neutral", live.filter((t) => !t.sized), (n) => `${of(n, live.length, "task")} no size or points.`, "They count as an average task, so progress may look better or worse than it is.", "Give them a size.");
  return out.map((x, i) => ({ x, i })).sort((a, b) => Number(a.x.tone === "neutral") - Number(b.x.tone === "neutral") || a.i - b.i).map(({ x }) => x);
}
