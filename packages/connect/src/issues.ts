/**
 * What is missing or wrong in a sheet: the problem, what it may do to the report, how to fix it and the first tasks it
 * concerns. Worst first: "bad" stops a main part of the report, "warning" can make a number wrong, "neutral" only
 * leaves something out. Every count is an exact count of rows.
 */
import { addedFinished, type TaskInput } from "@reckon/metrics";
import type { HistoryFacts } from "./project";
import { nameFit } from "./names";
import type { Field, Recognition, ReckonReport } from "./types";
import type { Column } from "./values";
import { count, partOf } from "./words";

export type Issue = ReckonReport["gaps"][number];
/** Tasks named under one issue; the count says how many there are. */
const NAMED = 5;

export interface IssueInput {
  recognition: Recognition;
  facts: HistoryFacts;
  /** Row ids in the order of the column cells. */
  rows: readonly string[];
  column: (f: Field) => Column | null;
  /** Every column that was read, used or not. */
  all: readonly Column[];
  /** Every task and sub-task that is not cancelled. */
  tasks: readonly TaskInput[];
  /** Open tasks and sub-tasks someone still has to do. */
  todo: readonly TaskInput[];
  hasFinish: boolean;
  /** Why there is no finish date (MATH_SPEC 28.2.3); null when there is one. */
  noDate: string | null;
  columns: number;
  asOf: string;
  unreadColumns: number;
  name: (id: string) => string;
}

const them = (n: number): string => (n === 1 ? "it" : "them");
const RANK = { bad: 0, warning: 1, neutral: 2, good: 3 } as const;

export function issuesOf(c: IssueInput): Issue[] {
  const f = c.facts;
  const out: Issue[] = [];
  const add = (tone: "bad" | "warning" | "neutral", field: Field | null, text: string, effect: string, fix: string, ids: readonly string[] = []) =>
    out.push({ tone, field, text, effect, fix, ...(ids.length > 0 ? { rows: ids.slice(0, NAMED).map((id) => ({ rowId: id, name: c.name(id) })), rowCount: ids.length } : {}) });
  const has = (x: Field) => c.column(x) !== null;
  const known = new Map(c.tasks.map((t) => [t.id, t]));
  /** Rows of real tasks whose cell passes the test. */
  const rowsWhere = (col: Column | null, test: (cell: Column["cells"][number]) => boolean): string[] => (col ? c.rows.filter((id, i) => known.has(id) && test(col.cells[i] ?? null)) : []);
  const idsOf = (list: readonly TaskInput[]) => list.map((t) => t.id);

  /* status */
  const status = c.column("status");
  if (c.recognition.statuses.length > 0 && !c.recognition.statuses.some((s) => s.meaning === "done"))
    add("bad", "status", "No status means done.", "Nothing can count as finished, so progress stays at 0% and there is no finish date.", "Add a Done status, or say which of your statuses means done.");
  const unsure = c.recognition.statuses.filter((s) => s.confidence === "guess").map((s) => `"${s.name}"`);
  if (unsure.length > 0)
    add("warning", "status", `Reckon guessed what ${unsure.slice(0, 3).join(", ")}${unsure.length > 3 ? ` and ${unsure.length - 3} more` : ""} ${unsure.length === 1 ? "means" : "mean"}.`, "If the guess is wrong, progress and the finish date are wrong too.", `Check ${unsure.length === 1 ? "it" : "them"} and correct ${unsure.length === 1 ? "it" : "them"} if needed.`);
  if (status && status.col.kind !== "checkbox") {
    const empty = rowsWhere(status, (v) => v === null);
    if (empty.length > 0) add("warning", "status", `${count(empty.length, "task has", "tasks have")} no status.`, `${empty.length === 1 ? "It counts" : "They count"} as not started, so progress may be too low.`, `Give ${empty.length === 1 ? "it" : "each of them"} a status.`, empty);
  }
  if (f.unknownStatuses > 0) add("warning", "status", `${count(f.unknownStatuses, "task has", "tasks have")} a status that is no longer in the list.`, `${f.unknownStatuses === 1 ? "It counts" : "They count"} as not started, so progress may be too low.`, `Pick a current status for ${them(f.unknownStatuses)}.`);

  /* a column with the right name whose values do not fit: said by name, or people wonder why it is ignored */
  const used = new Set(c.recognition.fields.map((x) => x.columnId));
  const ignored = (x: Field): Column | null => (has(x) || c.recognition.fields.find((y) => y.field === x)?.confidence === "set_by_person" ? null : (c.all.find((y) => !used.has(y.id) && nameFit(x, y.folded) >= 0.8) ?? null));
  for (const [x, what] of [["completed", "the finish date"], ["due", "the due date"], ["start", "the start date"], ["assignee", "who does the task"]] as const) {
    const col = ignored(x);
    if (!col) continue;
    const dates = x !== "assignee";
    const ahead = x === "completed" ? rowsWhere(col, (v) => (col.until(v) ?? "") > c.asOf) : [];
    const unread = dates ? rowsWhere(col, (v) => v !== null && col.from(v) === null && col.until(v) === null) : [];
    const why = ahead.length > 0 ? `${count(ahead.length, "date is", "dates are")} in the future, and work cannot be finished on a day that has not come.` : unread.length > 0 ? `${count(unread.length, "value is", "values are")} not a date Reckon can read.` : "Its values do not look like it.";
    add("warning", x, `"${col.name}" looks like ${what} but was not used.`, why, dates ? "Correct the dates, or choose the column yourself." : "Choose the column yourself if it is the right one.", ahead.length > 0 ? ahead : unread);
  }

  /* finish dates */
  if (f.doneUndated > 0) {
    const ids = idsOf(c.tasks.filter((t) => t.status === "done" && !t.completed_date));
    add(c.noDate === "no_finish_dates" ? "bad" : "warning", "completed", `${partOf(f.doneUndated, f.done, "finished task", "has", "have")} no finish date.`, c.noDate === "no_finish_dates" ? "Without finish dates there is no pace, no graph and no predicted finish." : `The pace misses ${them(f.doneUndated)}${!c.hasFinish ? "" : 2 * f.doneUndated > f.done ? ", so the predicted finish is only a rough estimate" : ", so the predicted finish may be too late"}.`, has("completed") ? `Fill "${c.column("completed")?.name}" for ${them(f.doneUndated)}.` : ignored("completed") ? `Correct "${ignored("completed")?.name}", or choose another column.` : 'Add a "Completed on" date column and fill it for finished tasks.', ids);
  }
  const main = c.tasks.filter((t) => !t.parent_id);
  const bulk = addedFinished(main);
  if (bulk.size > 0) {
    const n = main.filter((t) => t.status === "done").length;
    add(c.noDate === "added_finished" ? "bad" : "warning", "completed", `${bulk.size} of ${n} finished tasks were added already finished.`, `Their finish date is the day they were added, so it shows no pace${c.noDate === "added_finished" ? ", and there is no predicted finish" : ""}.`, "Fill in the days they were really finished. New tasks count once they are moved to done.", [...bulk]);
  }
  if (c.noDate === "no_recent_finish")
    add("bad", "completed", "Nothing was finished in the last 60 working days.", "There is no pace to go by, so no predicted finish is shown.", "If work was finished, fill in its finish date. Otherwise the date returns with the next finished task.");
  if (!f.statusRecorded && f.recordingSince === null && !has("completed") && f.done === 0)
    add("warning", "completed", "Nothing here records when a task is finished.", "Once tasks are done, there will be no pace and no predicted finish.", 'Add a "Completed on" date column.');
  for (const field of ["start", "due", "completed"] as const) {
    const col = c.column(field);
    const bad = rowsWhere(col, (v) => v !== null && col !== null && col.from(v) === null && col.until(v) === null);
    if (bad.length > 0) add("warning", field, `${count(bad.length, "date")} in "${col?.name}" could not be read.`, `${bad.length === 1 ? "It is" : "They are"} treated as empty.`, `Write ${them(bad.length)} as a date, such as 2026-12-31, or use a date column.`, bad);
  }
  if (f.futureDates > 0) add("warning", null, `${count(f.futureDates, "finish or creation date is", "finish or creation dates are")} in the future.`, `${f.futureDates === 1 ? "It was" : "They were"} ignored, because work cannot be finished on a day that has not come.`, "Check the year and the order of day and month.");

  /* due dates */
  if (!has("due") && !ignored("due")) add("warning", "due", "No column holds due dates.", "Reckon cannot say what is late or at risk, or compare the finish with a deadline.", "Add a due date column, or choose the one that holds them.");
  else if (has("due")) {
    const without = c.todo.filter((t) => !t.due_date);
    if (without.length > 0) add(without.length * 2 > c.todo.length ? "warning" : "neutral", "due", `${partOf(without.length, c.todo.length, "open task", "has", "have")} no due date.`, `${without.length === 1 ? "It" : "They"} can be late without showing up under tasks at risk.`, `Fill in the due date${without.length === 1 ? "" : "s"}.`, idsOf(without));
  }
  /* The cells, not the engine's dates: a start after the due date is a plan nobody can keep. */
  const [start, due, completed] = [c.column("start"), c.column("due"), c.column("completed")];
  const later = (a: Column | null, b: Column | null): string[] =>
    a && b && a !== b
      ? c.rows.filter((id, i) => {
          const [x, y] = [a.from(a.cells[i]), b.until(b.cells[i])];
          return known.has(id) && x !== null && y !== null && x > y;
        })
      : [];
  const crossed = later(start, due);
  if (crossed.length > 0) add("warning", "due", `${count(crossed.length, "task starts", "tasks start")} after ${crossed.length === 1 ? "its" : "their"} due date.`, "One of the two dates is probably wrong, so lateness may be wrong too.", "Correct the start or the due date.", crossed);
  const backwards = later(start, completed);
  if (backwards.length > 0) add("warning", "completed", `${count(backwards.length, "task was", "tasks were")} finished before ${backwards.length === 1 ? "it" : "they"} started.`, `How long ${backwards.length === 1 ? "it" : "they"} took cannot be known.`, "Correct the start or the finish date.", backwards);

  /* starts */
  if (f.startUnknown > 0) {
    const ids = idsOf(c.tasks.filter((t) => t.status !== "todo" && !t.started_date));
    add("neutral", "start", `${count(f.startUnknown, "started or finished task has", "started or finished tasks have")} no known start.`, `Reckon cannot tell how long ${f.startUnknown === 1 ? "it" : "they"} took, and the predicted line may start only today.`, start ? `Fill "${start.name}" for ${them(f.startUnknown)}.` : "Add a start date column.", ids);
  }

  /* people, sizes, structure */
  if (!has("assignee") && !ignored("assignee")) add("neutral", "assignee", "No column says who does each task.", "Workload and who is overloaded cannot be shown.", "Add a person column.");
  else if (has("assignee")) {
    const nobody = c.todo.filter((t) => !(t.assignees ?? []).length);
    if (nobody.length > 0) add("neutral", "assignee", `${partOf(nobody.length, c.todo.length, "open task", "has", "have")} no one assigned.`, `Nobody's workload includes ${them(nobody.length)}.`, `Assign ${them(nobody.length)}.`, idsOf(nobody));
  }
  if (!has("points") && !has("size") && !has("estimate_hours")) add("neutral", "points", "No sizes or points.", "A small task counts as much as a large one, so progress can look better or worse than it is.", "Add a size, points or hours column.");
  if (!has("milestone")) add("neutral", "milestone", "No milestones or phases.", "There is one finish date for everything.", "Add a milestone or phase column to get a date for each.");
  if (!has("blocked_by")) add("neutral", "blocked_by", "No links between tasks.", "Reckon cannot show which chain of tasks sets the finish.", 'Add a "Blocked by" column that links tasks.');
  if (c.unreadColumns > 0) add("warning", null, `This table has ${c.columns} columns; the ${c.columns - c.unreadColumns} that say most about tasks were read.`, "A column you need may have been left out.", "Pick it by hand.");
  return out.map((x, i) => ({ x, i })).sort((a, b) => RANK[a.x.tone ?? "neutral"] - RANK[b.x.tone ?? "neutral"] || a.i - b.i).map(({ x }) => x);
}

/** For a table that is not read as a task sheet: which required part is missing. */
export function requiredIssues(r: Recognition): Issue[] {
  const has = (f: Field) => r.fields.some((x) => x.field === f && x.columnId);
  const out: Issue[] = [];
  if (!has("title")) out.push({ tone: "bad", field: "title", text: "No column holds the task names.", effect: "Tasks cannot be told apart.", fix: "Add a text column with the task names, or choose it." });
  if (!has("status") && !has("completed")) out.push({ tone: "bad", field: "status", text: "No column says whether a task is done.", effect: "Progress and the predicted finish cannot be worked out.", fix: "Add a status column or a Done tick box, or choose the column that holds it." });
  if (!has("due") && !has("start") && !has("completed")) out.push({ tone: "warning", field: "due", text: "No column holds dates.", effect: "Reckon cannot say what is late or when the work will finish.", fix: 'Add a due date column, and a "Completed on" column for finished tasks.' });
  return out;
}
