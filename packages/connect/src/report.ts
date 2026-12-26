/**
 * The report. Every number is an engine result or an exact count of rows; this file chooses, words and orders them.
 * A section that lacks data says in one sentence what the sheet needs.
 */
import {
  Calendar,
  Project,
  Rational,
  SPEC_VERSION,
  ageingWip,
  changePoints,
  commitment,
  computeProgress,
  computeProjectMetrics,
  criticalPath,
  dayNum,
  effortMix,
  fmt1,
  isoDate,
  isoWeekday,
  largestRemainder,
  littlesLaw,
  milestoneForecast,
  predictedDone,
  projectAsOf,
  projectLoad,
  taskChance,
  throughputPredictability,
  timeInStatus,
  waitTimes,
  workConcentration,
  workloadBalance,
  type MilestoneForecastRow,
  type ProjectInput,
  type ProjectMetrics,
  type TaskEvent,
  type TaskInput,
} from "@reckon/metrics";
import { fold } from "./names";
import { MAX_MILESTONES, fromReading, priorityScale, type ProjectView } from "./project";
import { readSheet, sane } from "./recognise";
import type { Block, Field, Recognition, ReckonReport, Section, SheetInput, Stat, Tone } from "./types";
import { PeopleGuard } from "./guard";
import { issuesOf, requiredIssues } from "./issues";
import { chanceWords, count, dateWords, days, hundredthsText, partOf } from "./words";

/** Longest table or bar list sent to a page; the rest is counted in a note. */
const ROWS = 25;
const WEEKS = 26;
const PEOPLE = 40;

type Bars = Extract<Block, { type: "bars" }>;
type Lines = Extract<Block, { type: "lines" }>;
type Table = Extract<Block, { type: "table" }>;
type Cell = Table["rows"][number]["cells"][number];

interface Ctx {
  input: SheetInput;
  v: ProjectView;
  m: ProjectMetrics;
  pr: Project;
  cal: Calendar;
  asOf: string;
  items: readonly TaskInput[];
  open: readonly TaskInput[];
  /** Every open task a person still has to do: `open` plus the open sub-tasks whose main task is not closed. */
  todo: readonly TaskInput[];
  /** Open sub-tasks under a finished main task: closed with it, but worth a look. */
  forgotten: number;
  guard: PeopleGuard;
  col: (f: Field) => string | null;
  lead: boolean;
  me: string | null;
}

const stat = (id: string, label: string, value: string, more: Partial<Stat> = {}): Stat => ({ id, label, value, ...more });
const note = (text: string, tone: Tone = "neutral"): Block => ({ type: "note", tone, text });
const lacking = (id: string, title: string, missing: string): Section => ({ id, title, missing, blocks: [] });
const section = (id: string, title: string, blocks: Block[]): Section => ({ id, title, missing: null, blocks });
const more = (all: number): Block[] => (all > ROWS ? [note(`${all - ROWS} more not shown.`)] : []);
const mondayOf = (d: string): string => isoDate(dayNum(d) - isoWeekday(dayNum(d)) + 1);
const num = (f: string): number => Rational.from(f).toNumber();

/* ----------------------------------------------------------------------------------------------- history, day by day */

/** Whether a task was done or cancelled at the end of a day: the replay rules of MATH_SPEC 2.2.1, plus `doneBy`. */
function stateOn(t: TaskInput, evs: readonly TaskEvent[], doneBy: string | undefined, d: string, asOf: string): string {
  if (d >= asOf) return t.status;
  if (t.status === "done" && t.completed_date && d >= t.completed_date) return "done";
  if (doneBy !== undefined) return d >= doneBy ? "done" : "todo";
  if (evs.length === 0) return t.status === "done" ? "todo" : t.status;
  let s = String(evs[0]?.from || "todo");
  for (const e of evs) if (e.date <= d) s = String(e.to || "todo");
  return s;
}

/** Done and total points at the end of each day, by the engine's own progress on the sheet as it stood then. */
export function historySeries(v: ProjectView, dates: readonly string[]): { date: string; doneC: number; totalC: number }[] {
  const p = v.project;
  const events = p.events ?? [];
  const byTask = new Map<string, TaskEvent[]>();
  let resized = false;
  for (const e of events) {
    if (e.type === "estimate") resized = true;
    if (e.type !== "status") continue;
    const l = byTask.get(e.task_id);
    if (l) l.push(e);
    else byTask.set(e.task_id, [e]);
  }
  const known = (p.tasks ?? []).filter((t) => !unknownFinish(v, t));
  return dates.map((d) => {
    const base = resized && d < p.as_of ? projectAsOf({ ...p, tasks: known }, d).tasks ?? [] : known;
    const tasks = base
      .filter((t) => !t.parent_id && (!t.created_date || t.created_date <= d))
      .map((t): TaskInput => ({ id: t.id, status: resized ? t.status : stateOn(t, byTask.get(t.id) ?? [], v.facts.doneBy.get(t.id), d, p.as_of), points_c: t.points_c ?? null }));
    const r = computeProgress(new Project({ as_of: d, project: { id: p.project.id }, tasks }));
    return { date: d, doneC: r.done_c, totalC: r.total_c };
  });
}
/** Done, but the sheet cannot say by when: such a task cannot be placed on a chart over time. */
const unknownFinish = (v: ProjectView, t: TaskInput): boolean => t.status === "done" && !t.completed_date && !v.facts.doneBy.has(t.id);

/** At most `n` days from a to b, evenly spaced, always with both ends. */
function spread(a: string, b: string, n: number): string[] {
  const [x, y] = [dayNum(a), dayNum(b)];
  if (y <= x) return [b];
  const step = Math.max(1, Math.ceil((y - x) / (n - 1)));
  const out: string[] = [];
  for (let k = y; k > x; k -= step) out.push(isoDate(k));
  out.push(a);
  return out.reverse();
}

/* ------------------------------------------------------------------------------------------------------- the forecast */

interface Finish {
  kind: "done" | "range" | "rough" | "beyond" | "none";
  words: string;
  early: string | null;
  late: string | null;
  /** 20 equally likely finish dates, null = later than the horizon. No test covers those past the 17th (28.2.5). */
  dots: (string | null)[];
  /** The date rests on counts and age alone (MATH_SPEC 28.2.2): always called a rough estimate. */
  rough: boolean;
  /** Why there is no date (28.2.3). */
  why: string | null;
}

function finishOf(c: Ctx): Finish {
  const f = c.m.forecast;
  const none: Finish = { kind: "none", words: "Not known yet", early: null, late: null, dots: [], rough: false, why: f.monte_carlo.available ? null : f.monte_carlo.reason };
  if (f.primary === "done") return { ...none, kind: "done", words: f.finished ? dateWords(f.finished) : "Finished", late: f.finished ?? null };
  if (f.primary === "monte_carlo" && f.monte_carlo.available) {
    const mc = f.monte_carlo;
    const dots: (string | null)[] = [];
    for (let i = 1; i <= 20; i++) {
      // Type-1 quantile at (2i - 1) / 40, as on the project page.
      const rank = Math.floor(((2 * i - 1) * mc.runs + 39) / 40);
      let seen = 0;
      let hit: string | null = null;
      for (const [d, n] of mc.histogram) {
        seen += n;
        if (seen >= rank) {
          hit = isoDate(c.cal.add(dayNum(c.asOf), d));
          break;
        }
      }
      dots.push(hit);
    }
    const rough = mc.model === "counts";
    const words = mc.p50_date ? `Even chance by ${dateWords(mc.p50_date)}` : "May take more than 8 years";
    return { ...none, kind: mc.p50_date && mc.p85_date ? "range" : "beyond", words, early: mc.p50_date, late: mc.p85_date, dots, rough };
  }
  const one = f.primary === "ev_pace" ? f.ev_pace : f.primary === "ewma" ? f.ewma : null;
  if (one?.available) return one.date ? { ...none, kind: "rough", words: `Around ${dateWords(one.date)}`, late: one.date } : { ...none, kind: "beyond", words: "More than 8 years at this pace" };
  return none;
}

const FINISH_NEEDS = (c: Ctx): string => {
  if (c.items.length === 0) return "Add tasks to see a finish date.";
  const mc = c.m.forecast.monte_carlo;
  switch (mc.available ? null : mc.reason) {
    case "too_few_tasks":
      return "A finish date needs at least 3 tasks.";
    case "no_finish_dates":
      return "Most finished tasks have no finish date, so there is no pace to go by. Fill a \"Completed on\" date column, or move tasks to done from now on.";
    case "added_finished":
      return "Most finished tasks have no finish date or were added already finished, so there is no pace to go by. Fill in the real finish dates, or move tasks to done from now on.";
    case "no_recent_finish":
      return "Nothing was finished in the last 60 working days, so there is no pace to go by.";
    default:
      return "No task is finished yet, so there is no pace to go by.";
  }
};

/** What the parts drawn from finish dates lack. A finish date can be shown without them, so this does not speak of one. */
const PACE_NEEDS = (c: Ctx): string => (c.v.facts.doneUndated > 0 ? "This needs the finish dates of finished tasks." : "This fills in once a first task is finished.");

/** Said wherever the counts alone answer: what the date rests on, and that it is less certain. */
const ROUGH = (c: Ctx): string => {
  const mc = c.m.forecast.monte_carlo;
  return `${mc.available && mc.undated === "added_finished" ? "Most finished tasks have no finish date or were added already finished" : "Too few finished tasks have a finish date to read a pace"}, so this is a rough estimate from the number of tasks and their age.`;
};

/** Every date answers this one question (MATH_SPEC 28.2). It never says that all of today's tasks are done by then. */
const ANSWERS = "At this pace, as much work as is open now is finished by";
const LAST = "The last few tasks often take longer.";

/** `target` in the engine input: the last due date in the sheet. */
const target = (c: Ctx): string | null => c.v.project.project.target_date ?? null;

/* ---------------------------------------------------------------------------------------------------------- sections */

function overview(c: Ctx, fin: Finish): Section {
  const { m, open, asOf } = c;
  if (c.items.length === 0) return lacking("overview", "Where this stands", "There are no tasks in this table yet.");
  const n = (s: string) => c.items.filter((t) => t.status === s).length;
  const late = c.todo.filter((t) => t.due_date && t.due_date < asOf);
  const held = c.todo.filter((t) => c.v.blocked.has(t.id));
  const reason = held.filter((t) => t.status !== "blocked").length;
  const parts1 = (list: readonly TaskInput[]): string | null => {
    const subs = list.filter((t) => t.parent_id).length;
    return subs === 0 ? null : subs === list.length ? "All sub-tasks" : `${count(subs, "sub-task")} among them`;
  };
  const waiting = open.length - n("in_progress") - n("in_review") - n("blocked");
  const items: Stat[] = [
    stat("progress", "Done", `${m.progress.done_items} of ${m.progress.items}`, { note: `${m.progress.text} of the work`, tone: m.health.level === "done" ? "good" : "neutral", explain: m.progress.imputation === "unit" ? "No points are given, so every task counts the same. Finished sub-tasks count towards their main task." : `Weighted by points. ${m.progress.unestimated_items > 0 ? `${count(m.progress.unestimated_items, "task without points counts", "tasks without points count")} as the middle value, ${hundredthsText(m.progress.imputed_points_c ?? 0)}. ` : ""}Finished sub-tasks count towards their main task.` }),
    stat("finish", fin.kind === "done" ? "Finished" : "Likely finish", fin.words, { note: lateNote(fin), explain: finishExplain(c, fin) }),
  ];
  const h = healthWords(c);
  if (h) items.push(h);
  if (c.col("due")) items.push(stat("overdue", "Overdue", String(late.length), { tone: late.length > 0 ? "bad" : "good", note: parts1(late), explain: "Open tasks and sub-tasks whose due date has passed." }));
  items.push(stat("blocked", "Blocked", String(held.length), { tone: held.length > 0 ? "warning" : "neutral", note: parts1(held), explain: reason > 0 ? "Open tasks and sub-tasks with a reason filled in for being stuck." : "Open tasks and sub-tasks with a blocked or waiting status." }));
  const parts = [
    { label: "Done", count: n("done"), tone: "good" as Tone },
    { label: "In review", count: n("in_review"), tone: "neutral" as Tone },
    { label: "In progress", count: n("in_progress"), tone: "neutral" as Tone },
    { label: "Blocked", count: n("blocked"), tone: "warning" as Tone },
    { label: "Not started", count: waiting, tone: "neutral" as Tone },
  ].filter((p) => p.count > 0);
  return section("overview", "Where this stands", [{ type: "stats", items }, { type: "progress", pct: m.progress.display ?? 0, label: "Work done", parts }]);
}

/** The cautious date beside the even one, and whether both are rough. */
function lateNote(fin: Finish): string | null {
  if (fin.kind === "rough") return "A rough estimate";
  const late = fin.kind === "range" ? `17 chances in 20 by ${dateWords(fin.late)}` : fin.early ? "It may also take more than 8 years" : null;
  return fin.rough && late ? `Rough estimate. ${late}` : late;
}

function finishExplain(c: Ctx, fin: Finish): string | null {
  if (fin.kind === "range") return `${ANSWERS} the first date (even chance) or the second (17 chances in 20). ${LAST} ${fin.rough ? ROUGH(c) : "It goes by how fast tasks were finished lately and how many are open."}`;
  if (fin.kind === "beyond" && fin.early) return `${ANSWERS} this date (even chance). It may also take more than 8 years. ${LAST}`;
  if (fin.kind === "rough") return "Too little finished work for a range, so this is one date at the recent pace.";
  if (fin.kind === "none") return FINISH_NEEDS(c);
  return null;
}

function healthWords(c: Ctx): Stat | null {
  const { m } = c;
  const t = target(c);
  if (m.health.level === "done" || m.health.level === "unknown" || !t) return null;
  if (t < c.asOf) return stat("health", "Against the last due date", "Late", { tone: "bad", note: `Due ${dateWords(t)}`, explain: `${dateWords(t)}, the last due date in the table, has passed and work is still open.` });
  const word = { on_track: "On track", at_risk: "Could be late", off_track: "Likely late" }[m.health.level];
  const by = `that the open work is finished by ${dateWords(t)}, the last due date in the table.`;
  const explain = { on_track: `At this pace there are at least 7 chances in 10 ${by}`, at_risk: `At this pace there is an even chance or a little better ${by}`, off_track: `At this pace there is less than an even chance ${by}` }[m.health.level];
  return stat("health", "Against the last due date", word, { tone: { on_track: "good", at_risk: "warning", off_track: "bad" }[m.health.level] as Tone, note: `Due ${dateWords(t)}`, explain });
}

function finish(c: Ctx, fin: Finish): Section {
  const title = "When it is likely to finish";
  if (fin.kind === "none") return lacking("finish", title, FINISH_NEEDS(c));
  if (fin.kind === "done") return section("finish", title, [{ type: "stats", items: [stat("finished", "Finished", fin.words)] }]);
  const t = target(c);
  const items: Stat[] = [];
  if (fin.kind === "range") {
    items.push(stat("even", "Even chance", `By ${dateWords(fin.early)}`, { note: fin.rough ? "Rough estimate" : null, explain: "At this pace, as much work as is open now is as likely to be finished by this date as after it." }));
    items.push(stat("cautious", "Cautious date", `By ${dateWords(fin.late)}`, { note: fin.rough ? "17 chances in 20, rough estimate" : "17 chances in 20", explain: `Plan with this date when being late is costly. ${LAST}` }));
    const p = c.m.forecast.monte_carlo;
    const chance = p.available ? p.prob_by_target : null;
    if (t && t < c.asOf) items.push(stat("chance", `By ${dateWords(t)}`, "This date has passed", { tone: "bad", note: "The last due date in the table" }));
    else if (t && chance) {
      const k = Math.floor(Rational.from(chance.exact).mul(20).toNumber() + 1e-9); // rounded down, so it never says more than the health words
      items.push(stat("chance", `By ${dateWords(t)}`, chanceWords(k), { tone: c.m.health.level === "on_track" ? "good" : c.m.health.level === "at_risk" ? "warning" : "bad", note: "The last due date in the table" }));
    }
  } else items.push(stat("rough", "Likely finish", fin.words, { note: lateNote(fin), explain: finishExplain(c, fin) }));
  const blocks: Block[] = [{ type: "stats", items }];
  const mc = c.m.forecast.monte_carlo;
  if (mc.available && mc.beyond_training) blocks.push(note("This table is unlike the projects the dates were tested on, so the dates are less certain.", "warning"));
  blocks.push(note(`${ANSWERS} these dates. ${LAST}`));
  if (fin.rough) blocks.push(note(ROUGH(c), "warning"));
  else if (c.v.facts.paceMisses > 0) blocks.push(note(`${count(c.v.facts.paceMisses, "finished task")} without a finish date ${c.v.facts.paceMisses === 1 ? "is" : "are"} missing from the pace, so the real date may be earlier.`, "warning"));
  return section("finish", title, blocks);
}

function burnUp(c: Ctx, fin: Finish): Section {
  const title = "Predicted and actual work";
  const { v, m, asOf } = c;
  const first = v.project.project.start_date ?? null;
  const placed = c.items.filter((t) => !unknownFinish(v, t));
  const lost = c.items.length - placed.length;
  if (!first || first >= asOf || !placed.some((t) => t.created_date)) return lacking("burnup", title, "This fills in once tasks are a few days old.");
  if (!placed.some((t) => t.status === "done")) return lacking("burnup", title, PACE_NEEDS(c));
  if (lost * 2 > m.progress.done_items) return lacking("burnup", title, "Most finished tasks have no finish date. Fill a \"Completed on\" date column to see this.");
  const size = c.input.rows.length;
  const series = historySeries(v, spread(first, asOf, size <= 2000 ? 40 : size <= 8000 ? 20 : 12));
  const unit = m.progress.imputation === "unit" ? "Tasks" : "Points";
  const y = (x: number) => x / 100;
  const last = series[series.length - 1] as (typeof series)[number];
  const guess = predictedDone({ project_id: c.pr.id, projects: [v.project] }, series.map((p) => p.date));
  // Two lines only. Predicted: the trained lengths of started tasks up to today, then straight on to the even-chance finish.
  const ahead: Lines["series"][number]["points"] = guess ? guess.points.map((p, i) => ({ x: p.date, y: y(Math.min(p.done_c, (series[i] as (typeof series)[number]).totalC)) })) : [];
  const end = fin.kind === "rough" ? fin.late : fin.kind === "done" ? null : fin.early;
  if (end && end > asOf) ahead.push(...(ahead.length ? [] : [{ x: asOf, y: y(last.doneC) }]), { x: end, y: y(last.totalC) });
  const lines: Lines["series"] = [
    { id: "done", label: "Actual", role: "actual", points: series.map((p) => ({ x: p.date, y: y(p.doneC) })) },
    ...(ahead.length ? [{ id: "predicted", label: "Predicted", role: "forecast" as const, points: ahead }] : []),
  ];
  const t = target(c);
  const block: Lines = { type: "lines", title, yLabel: unit, series: lines, markers: [{ x: asOf, label: "Today" }, ...(t ? [{ x: t, label: "Last due date" }] : [])] };
  return section("burnup", title, [block, ...(lost > 0 ? [note(`${count(lost, "finished task")} without a finish date ${lost === 1 ? "is" : "are"} left out of this chart.`)] : [])]);
}

function plan(c: Ctx): Section {
  const title = "Due dates against finished work";
  if (!c.col("due")) return lacking("plan", title, "Add a due date column to compare due dates with finished work.");
  const { v, asOf } = c;
  const due = c.items.filter((t) => t.due_date).map((t) => t.due_date as string);
  if (due.length < 5 || due.length * 2 < c.items.length) return lacking("plan", title, `Give at least half of the tasks a due date (${due.length} of ${c.items.length} ${due.length === 1 || c.items.length === 1 ? "has" : "have"} one).`);
  due.sort();
  const doneDay = (t: TaskInput) => t.completed_date ?? v.facts.doneBy.get(t.id) ?? null;
  const dated = c.items.filter((t) => t.due_date);
  const lost = dated.filter((t) => unknownFinish(v, t)).length;
  const done = dated.filter((t) => t.status === "done").map(doneDay).filter((d): d is string => d !== null).sort();
  const from = done[0] !== undefined && done[0] < (due[0] as string) ? done[0] : (due[0] as string);
  const to = (due[due.length - 1] as string) > asOf ? (due[due.length - 1] as string) : asOf;
  const xs = [...new Set([...spread(from, to, 40), ...(asOf >= from ? [asOf] : [])])].sort();
  const upTo = (list: readonly string[], d: string) => list.filter((x) => x <= d).length;
  const blocks: Block[] = [
    {
      type: "lines",
      title,
      yLabel: "Tasks",
      series: [
        { id: "due", label: "Due by then", role: "plan", points: xs.map((x) => ({ x, y: upTo(due, x) })) },
        { id: "done", label: "Finished", role: "actual", points: xs.map((x) => ({ x, y: x <= asOf ? upTo(done, x) : null })) },
      ],
      markers: [{ x: asOf, label: "Today" }],
    },
  ];
  const w = commitment({ as_of: asOf, calendar: v.project.calendar ?? {}, subject: { project_id: c.pr.id }, projects: [work(v.project)] });
  // A finished task without a date would count as neither kept nor missed, so the share is shown only without them.
  const since = isoDate(dayNum(asOf) - 7 * (w.weeks.length + 1));
  const unsure = dated.some((t) => t.status === "done" && !t.completed_date && (t.due_date as string) >= since && (t.due_date as string) <= asOf);
  if (!unsure && w.available && w.display !== null) {
    blocks.unshift({ type: "stats", items: [stat("kept", "Finished in the week they were due", `${w.display}%`, { note: w.trend === "up" ? "Improving" : w.trend === "down" ? "Slipping" : null, tone: w.trend === "down" ? "warning" : "neutral", explain: `Of the work due in ${w.weeks.length === 1 ? "the last full week" : `each of the last ${w.weeks.length} full weeks`}, the part finished in that week.${v.facts.dueRecorded ? "" : " It uses today's due dates, because moved due dates are not recorded."}` })] });
  }
  if (!v.facts.dueRecorded) blocks.push(note("This uses the due dates as they are today. Moved due dates are not recorded, so it is not the original plan."));
  if (lost > 0) blocks.push(note(`${count(lost, "finished task")} without a finish date ${lost === 1 ? "is" : "are"} not in the finished line.`));
  return section("plan", title, blocks);
}

/** The engine's flow measures need the day a task was added, and a finish date once it is done; others are left out. */
function work(p: ProjectInput) {
  const tasks = (p.tasks ?? []).filter((t) => t.created_date && (t.status !== "done" || t.completed_date));
  const ids = new Set(tasks.map((t) => t.id));
  return { id: p.project.id, tasks, events: (p.events ?? []).filter((e) => ids.has(e.task_id)) };
}

/** Exact counts per week, oldest first, empty weeks included. */
function perWeek(dates: readonly string[], from: string, to: string): { week: string; n: number }[] {
  const by = new Map<string, number>();
  for (const d of dates) by.set(mondayOf(d), (by.get(mondayOf(d)) ?? 0) + 1);
  const out: { week: string; n: number }[] = [];
  for (let k = dayNum(mondayOf(from)); k <= dayNum(to); k += 7) out.push({ week: isoDate(k), n: by.get(isoDate(k)) ?? 0 });
  return out.slice(-WEEKS);
}
const weekBars = (title: string, weeks: { week: string; n: number }[]): Bars => ({ type: "bars", title, unit: "Tasks", items: weeks.map((w) => ({ id: w.week, label: `Week of ${dateWords(w.week)}`, value: w.n, display: String(w.n) })) });

function pace(c: Ctx): Section {
  const title = "Pace";
  const { m, v, asOf } = c;
  const done = c.items.filter((t) => t.status === "done" && t.completed_date).map((t) => t.completed_date as string);
  if (done.length === 0) return lacking("pace", title, PACE_NEEDS(c));
  const items: Stat[] = [];
  const thr = m.throughput;
  if (thr.items_per_week_display) items.push(stat("weekly", "Finished per week", `${thr.items_per_week_display} tasks`, { note: `Average over the last ${days(thr.window_days)}` }));
  if (m.progress.imputation !== "unit" && thr.points_per_week_display) items.push(stat("points", "Points per week", thr.points_per_week_display));
  const ct = m.cycle_time;
  if (ct.p50_days !== null && ct.p85_days !== null) items.push(stat("cycle", "Time to finish a task", `Usually ${days(ct.p50_days)}`, { note: `17 in 20 within ${days(ct.p85_days)}`, explain: `From start to finish, over ${count(ct.items, "finished task")}.` }));
  const pred = throughputPredictability(v.project);
  if (pred.available && pred.label) items.push(stat("steady", "Week to week", { stable: "Steady", variable: "Varies", erratic: "Very uneven" }[pred.label], { explain: "How much the finished work differs from week to week. It says nothing about how good the forecast is." }));
  const blocks: Block[] = [{ type: "stats", items }];
  const first = done.reduce((a, d) => (d < a ? d : a));
  blocks.push(weekBars("Finished per week", perWeek(done, first, asOf)));
  if (thr.done_items.length >= 10 && thr.window_end) {
    const shift = changePoints({ counts: [...thr.done_items] });
    const s = shift.last_shift;
    if (s) {
      const on = c.cal.lastN(dayNum(thr.window_end), thr.window_days)[s.index];
      const rate = (f: string) => fmt1(Rational.from(f).mul(c.cal.workingDaysPerWeek));
      const [before, after] = [rate(s.before_mean), rate(s.after_mean)];
      // A rise from nothing, or one before the second week of the table, is the work starting, not a change of pace.
      const begun = c.v.project.project.start_date ?? null;
      const starting = s.direction !== "drop" && (before === "0.0" || on === undefined || (begun !== null && on < dayNum(begun) + 14));
      if (!starting) blocks.push(note(`The pace ${s.direction === "drop" ? "dropped" : "rose"} around ${dateWords(on === undefined ? null : isoDate(on))}: from ${before} to ${after} tasks a week.`, s.direction === "drop" ? "warning" : "good"));
    }
  }
  return section("pace", title, blocks);
}

function scope(c: Ctx): Section {
  const title = "New work coming in";
  const { m, asOf } = c;
  const start = c.v.project.project.start_date ?? null;
  const added = c.items.filter((t) => t.created_date && start && t.created_date > start).map((t) => t.created_date as string);
  if (!start || start >= asOf || !c.items.some((t) => t.created_date)) return lacking("scope", title, "This needs the day each task was added.");
  const w = m.throughput;
  const week = w.window_end ? c.cal.lastN(dayNum(w.window_end), Math.min(5, w.window_days))[0] : undefined;
  const recent = week === undefined ? 0 : c.items.filter((t) => t.created_date && t.created_date > start && dayNum(t.created_date) >= week).length;
  const blocks: Block[] = [
    { type: "stats", items: [stat("added", "Added since the start", count(added.length, "task"), { note: `The table began on ${dateWords(start)}` }), stat("recent", "Added in the last 5 working days", count(recent, "task"), { tone: recent > 0 && m.scope.added_last_5_days_c > 0 ? "warning" : "neutral" })] },
    weekBars("Added per week", perWeek(added, start, asOf)),
  ];
  return section("scope", title, blocks);
}

/** A milestone's own date against its last due date: the health rule (MATH_SPEC 9.2), in the same words as for the whole table. */
function dueWords(r: MilestoneForecastRow | undefined, due: string | null, asOf: string): Pick<Cell, "tone" | "explain"> {
  if (!r?.level) return { tone: "neutral", explain: null };
  if (due && due < asOf) return { tone: "bad", explain: "The last due date in this milestone has passed and work is still open." };
  if (r.level === "on_track") return { tone: "good", explain: "At least 7 chances in 10 by the last due date in this milestone." };
  if (r.level === "at_risk") return { tone: "warning", explain: "An even chance or a little better by the last due date in this milestone." };
  return { tone: "bad", explain: "Less than an even chance by the last due date in this milestone." };
}

function milestones(c: Ctx): Section {
  const title = "Milestones";
  const { v, asOf } = c;
  if (!c.col("milestone")) return lacking("milestones", title, "Add a milestone, phase or epic column to see each one on its own.");
  const ms = (v.project.milestones ?? []).filter((x) => c.items.some((t) => t.milestone_id === x.id));
  if (v.tooManyMilestones > 0) return lacking("milestones", title, `There are ${v.tooManyMilestones} different values in "${c.col("milestone")}". Above ${MAX_MILESTONES}, milestones are not forecast one by one.`);
  if (c.guard.hides("milestone", ms.map((x) => ({ id: x.id, name: x.name ?? "" })))) return lacking("milestones", title, PEOPLE_HERE);
  if (ms.length === 0) return lacking("milestones", title, `No task has a "${c.col("milestone")}" yet.`);
  const f = milestoneForecast(v.project);
  const rows = new Map(f.milestones.map((r) => [r.milestone_id, r]));
  const sorted = f.milestones.length > 0 ? f.milestones.map((r) => ms.find((x) => x.id === r.milestone_id)).filter((x) => x !== undefined) : ms;
  const table: Table = {
    type: "table",
    title,
    columns: [{ id: "name", label: "Milestone" }, { id: "done", label: "Done", align: "right" }, { id: "due", label: "Last task due" }, { id: "even", label: "Even chance by" }, { id: "late", label: "Cautious date" }],
    rows: sorted.slice(0, ROWS).map((x) => {
      const mine = c.items.filter((t) => t.milestone_id === x.id);
      const done = mine.filter((t) => t.status === "done").length;
      const r = rows.get(x.id);
      const complete = done === mine.length;
      const idle = mine.every((t) => t.status === "todo" && !t.started_date);
      const dash = (d: string | null | undefined): Cell => ({ text: complete ? "Done" : d ? dateWords(d) : r?.status === "forecast" ? "More than 8 years" : idle ? "Not started yet" : "Not known yet" });
      return {
        id: x.id,
        cells: [
          { text: x.name || "Unnamed" },
          { text: `${done} of ${mine.length}`, tone: complete ? "good" : "neutral" },
          { text: x.due_date ? dateWords(x.due_date) : "No due date", tone: !complete && x.due_date && x.due_date < asOf ? "bad" : "neutral" },
          dash(r?.p50_date),
          { ...dash(r?.p85_date), ...(complete ? { tone: "neutral", explain: null } : dueWords(r, x.due_date ?? null, asOf)) },
        ],
      };
    }),
  };
  const blocks: Block[] = [table, ...more(sorted.length)];
  if (v.unnamedMilestones) blocks.push(note("The milestone names are in another table and were not passed on."));
  const dated = f.milestones.filter((x) => x.status === "forecast");
  const reasons = new Set(f.milestones.map((x) => x.reason));
  if (dated.length > 0) blocks.push(note(`Each date goes by the milestone's own tasks: at this pace, as much work as is open in it now is finished by then. ${LAST} A milestone can end later than the finish date above.`));
  if (dated.some((x) => x.model === "counts")) blocks.push(note("Where most finished tasks have no finish date or were added already finished, the milestone's dates are a rough estimate from the number of tasks and their age.", "warning"));
  if (reasons.has("too_few_tasks")) blocks.push(note("A milestone needs at least 3 tasks for a date."));
  if (reasons.has("nothing_started") || reasons.has("nothing_finished")) blocks.push(note("A milestone gets a date once its first task is finished."));
  if (reasons.has("no_recent_finish")) blocks.push(note("A milestone where nothing was finished in the last 60 working days gets no date, because there is no pace to go by."));
  return section("milestones", title, blocks);
}

function risks(c: Ctx): Section {
  const title = "Tasks at risk";
  const { v, asOf, cal } = c;
  if (!c.col("due")) return lacking("risks", title, "Add a due date column to see which tasks may be late.");
  if (!c.todo.some((t) => t.due_date)) return lacking("risks", title, c.todo.length > 0 ? "No open task has a due date yet." : "No task is open.");
  const chance = new Map(taskChance({ project_id: c.pr.id, projects: [v.project] }).tasks.map((r) => [r.task_id, r]));
  const alike = c.col("size") || c.col("points") || c.col("estimate_hours") ? "of this size" : "in this table";
  const basis = (n: number | null): string => (n === null ? "From a model trained on finished tasks, tested on chances within 5 and 20 working days. It goes by what is known about this task and how long it has been open." : `Going by how long ${count(n, "finished task")} ${alike} took.`);
  const list: { t: TaskInput; order: number; why: Cell }[] = [];
  for (const t of c.todo) {
    if (!t.due_date) continue;
    if (t.due_date < asOf) {
      const late = cal.between(dayNum(t.due_date), dayNum(asOf));
      list.push({ t, order: -late, why: { text: late > 0 ? `${days(late)} late` : "Just past its due date", tone: "bad" } });
    } else if (t.due_date === asOf) list.push({ t, order: 1, why: { text: "Due today", tone: "warning" } });
    else {
      const r = chance.get(t.id);
      if (r?.band === "unlikely") list.push({ t, order: 2, why: { text: "Unlikely to be done in time", tone: "warning", explain: basis(r.completed_in_sample) } });
      else if (r?.band === "toss_up") list.push({ t, order: 3, why: { text: "Could go either way", tone: "neutral", explain: basis(r.completed_in_sample) } });
    }
  }
  if (list.length === 0) return section("risks", title, [note(c.todo.some((t) => t.parent_id && t.due_date) ? "No open task or sub-task is late." : "No open task is late or looks likely to be.", "good")]);
  list.sort((a, b) => a.order - b.order || (a.t.due_date as string).localeCompare(b.t.due_date as string) || (a.t.id < b.t.id ? -1 : 1));
  const prio = c.col("priority") !== null && !c.guard.hides("priority", [...v.priorities.values()].map((n) => ({ id: "", name: n })));
  return section("risks", title, [
    {
      type: "table",
      title,
      columns: [{ id: "task", label: "Task" }, { id: "due", label: "Due" }, { id: "why", label: "Risk" }, ...(prio ? [{ id: "priority", label: "Priority" }] : [])],
      rows: list.slice(0, ROWS).map(({ t, why }) => ({ id: t.id, rowId: t.id, cells: [{ text: name(c, t.id) }, { text: dateWords(t.due_date) }, why, ...(prio ? [{ text: v.priorities.get(t.id) ?? "None" }] : [])] })),
    },
    ...more(list.length),
  ]);
}

const name = (c: Ctx, id: string): string => c.guard.clean(c.v.titles.get(id) ?? "Untitled");
const PEOPLE_HERE = "This column holds people, so only a lead can see it.";

function ageing(c: Ctx): Section {
  const title = "Open longer than usual";
  const { v, m } = c;
  const started = c.open.filter((t) => t.started_date);
  if (started.length === 0) return lacking("ageing", title, c.open.some((t) => t.status !== "todo") ? "It is not known when the open tasks were started. Fill a start date, or move tasks to in progress from now on." : "No open task has been started.");
  const r = ageingWip({ project_id: c.pr.id, projects: [v.project] });
  const old = r.tasks.filter((t) => t.ageing).sort((a, b) => b.age_days - (b.p85_days ?? 0) - (a.age_days - (a.p85_days ?? 0)) || (a.task_id < b.task_id ? -1 : 1));
  const items: Stat[] = [stat("ageing", "Open longer than usual", `${old.length} of ${started.length}`, { tone: old.length > 0 ? "warning" : "good", explain: `Started tasks that have been open longer than 17 in 20 tasks like them take${r.tasks.some((t) => t.source === "learned") ? ", according to a model trained on finished tasks" : ""}.` })];
  if (m.stale.stale && v.facts.statusRecorded) items.push(stat("quiet", "Nothing recorded for", days(m.stale.idle_working_days), { tone: "warning", note: `Last change on ${dateWords(m.stale.last_activity)}` }));
  const blocks: Block[] = [{ type: "stats", items }];
  if (old.length > 0) {
    blocks.push({
      type: "table",
      title,
      columns: [{ id: "task", label: "Task" }, { id: "open", label: "Open for", align: "right" }, { id: "usual", label: "Usually done within", align: "right" }],
      rows: old.slice(0, ROWS).map((t) => ({ id: t.task_id, rowId: t.task_id, cells: [{ text: name(c, t.task_id) }, { text: days(t.age_days), tone: "warning" as Tone }, { text: t.p85_days === null ? "Not known" : days(t.p85_days) }] })),
    });
    blocks.push(...more(old.length));
  }
  return section("ageing", title, blocks);
}

function blockedWork(c: Ctx): Section {
  const title = "Blocked and waiting";
  const { v } = c;
  const openIds = new Set(c.todo.map((t) => t.id));
  const deps = (v.project.dependencies ?? []).filter((d) => openIds.has(d.task_id) && openIds.has(d.depends_on_task_id));
  const next = new Map<string, string[]>();
  const waits = new Map<string, string[]>();
  for (const d of deps) {
    next.set(d.depends_on_task_id, [...(next.get(d.depends_on_task_id) ?? []), d.task_id]);
    waits.set(d.task_id, [...(waits.get(d.task_id) ?? []), d.depends_on_task_id]);
  }
  /** Every open task behind this one, through any number of links. */
  const behind = (id: string): number => {
    const seen = new Set([id]);
    const queue = [id];
    for (let i = 0; i < queue.length; i++) for (const n of next.get(queue[i] as string) ?? []) if (!seen.has(n)) queue.push(n) && seen.add(n);
    return seen.size - 1;
  };
  const stuck = c.todo.filter((t) => v.blocked.has(t.id));
  if (stuck.length === 0 && waits.size === 0) {
    const can = c.input.columns.length > 0 && (c.col("blocked_by") !== null || c.col("blocked_reason") !== null || hasMeaning(c, "blocked"));
    return can ? section("blocked", title, [note("Nothing is blocked.", "good")]) : lacking("blocked", title, "Add a \"Blocked\" status or a \"Blocked by\" column to see what is stuck.");
  }
  const blocks: Block[] = [];
  if (stuck.length > 0) {
    const rows = stuck.slice(0, 500).map((t) => ({ t, held: behind(t.id), b: v.blocked.get(t.id) }));
    rows.sort((a, b) => b.held - a.held || (a.b?.since ?? "9").localeCompare(b.b?.since ?? "9") || (a.t.id < b.t.id ? -1 : 1));
    const since = rows.some((r) => r.b?.since);
    blocks.push({
      type: "table",
      title: "Blocked",
      columns: [{ id: "task", label: "Task" }, { id: "why", label: "Reason" }, ...(since ? [{ id: "since", label: "Since" }] : []), { id: "held", label: "Holds up", align: "right" }],
      rows: rows.slice(0, ROWS).map(({ t, held, b }) => ({ id: t.id, rowId: t.id, cells: [{ text: name(c, t.id) }, { text: b?.reason ? c.guard.clean(b.reason) : "None given" }, ...(since ? [{ text: b?.since ? dateWords(b.since) : "Not known" }] : []), { text: count(held, "task"), tone: (held > 0 ? "bad" : "neutral") as Tone }] })),
    });
    blocks.push(...more(stuck.length));
  }
  if (waits.size > 0) {
    const rows = [...waits].filter(([id]) => !v.blocked.has(id));
    if (rows.length > 0) {
      blocks.push({
        type: "table",
        title: "Waiting for another task",
        columns: [{ id: "task", label: "Task" }, { id: "for", label: "Waiting for" }],
        rows: rows.slice(0, ROWS).map(([id, on]) => ({ id, rowId: id, cells: [{ text: name(c, id) }, { text: on.length === 1 ? name(c, on[0] as string) : `${name(c, on[0] as string)} and ${on.length - 1} more` }] })),
      });
      blocks.push(...more(rows.length));
    }
  }
  return section("blocked", title, blocks);
}

const hasMeaning = (c: Ctx, m: string): boolean => c.meanings.has(m);

function flow(c: Ctx): Section {
  const title = "Where the time goes";
  const { v, asOf } = c;
  if (!v.facts.statusRecorded && v.facts.recordingSince === null) return lacking("flow", title, "This needs a record of status changes, which this table does not have.");
  const inp = { as_of: asOf, calendar: v.project.calendar ?? {}, subject: { project_id: c.pr.id }, projects: [work(v.project)] };
  const s = timeInStatus(inp);
  const w = waitTimes(inp);
  const blocks: Block[] = [];
  const waitStat = (id: string, label: string, q: typeof w.pickup) => (q.available && q.p50_days !== null && q.p85_days !== null ? [stat(id, label, q.p50_days === 0 ? "Usually the same day" : `Usually ${days(q.p50_days)}`, { note: `17 in 20 within ${days(q.p85_days)}` })] : []);
  const stats = [...waitStat("pickup", "Until someone starts", w.pickup), ...waitStat("review", "In review", w.review), ...waitStat("stuck", "Blocked", w.blocked)];
  if (stats.length > 0) blocks.push({ type: "stats", items: stats });
  if (s.available && s.shares_display) {
    const LABEL: Record<string, string> = { waiting: "Waiting to start", in_progress: "Being worked on", in_review: "In review", blocked: "Blocked", other: "Other" };
    const shares = s.shares_display;
    blocks.push({ type: "bars", title: "Share of a finished task's time", unit: "%", items: Object.keys(LABEL).filter((k) => (shares[k] ?? 0) > 0).map((k) => ({ id: k, label: LABEL[k] as string, value: shares[k] as number, display: `${shares[k]}%`, tone: k === s.bottleneck ? "warning" : "neutral" })) });
    if (s.bottleneck) blocks.push(note(`The longest wait is ${{ waiting: "before work starts", blocked: "while tasks are blocked", in_review: "in review" }[s.bottleneck]}.`));
  }
  return blocks.length > 0 ? section("flow", title, blocks) : lacking("flow", title, "This needs 5 finished tasks with recorded status changes from the last 90 days.");
}

function chain(c: Ctx): Section {
  const title = "The chain that sets the finish";
  const r = criticalPath(c.v.project);
  if (!r.available) {
    const why = { no_dependencies: "Add a \"Blocked by\" column that links tasks to each other to see this.", no_open_dependencies: "No open task waits for another open task.", not_enough_history: "This needs 5 finished tasks with known start and finish dates.", cycle: "Some tasks wait for each other in a circle, so there is no order to finish them in." }[r.reason ?? "no_dependencies"];
    return lacking("chain", title, why);
  }
  return section("chain", title, [
    { type: "stats", items: [stat("length", "Shortest possible time", r.length_display === null ? "Not known" : days(r.length_display), { note: `Not before ${dateWords(r.finish_date)}`, explain: `The longest line of open tasks that wait for each other, each taking ${r.duration_source === "learned" ? "the time a model trained on finished tasks expects it to need" : "its usual time"}. It ignores how many people there are, so it is the earliest end, not a forecast.` })] },
    { type: "table", title: "In this order", columns: [{ id: "n", label: "Step" }, { id: "task", label: "Task" }], rows: r.chain.slice(0, ROWS).map((id, i) => ({ id, rowId: id, cells: [{ text: String(i + 1) }, { text: name(c, id) }] })) },
    ...more(r.chain.length),
  ]);
}

/** A lead sees the team, a member sees only his own row, and a visitor who is nobody in the table sees neither. */
function workload(c: Ctx): Section | null {
  const title = c.lead ? "Workload" : "Your work";
  const { v, asOf } = c;
  if (!c.lead && c.me === null) return null;
  if (!c.col("assignee")) return lacking("workload", title, "Add a column for who does each task.");
  /** `main`: the open main tasks alone, which are what the days of work are counted from (MATH_SPEC 9). */
  const has = new Map<string, { open: number; main: number; overdue: number }>();
  const of = (p: string) => has.get(p) ?? (has.set(p, { open: 0, main: 0, overdue: 0 }), has.get(p) as { open: number; main: number; overdue: number });
  for (const t of v.project.tasks ?? []) if (t.status !== "cancelled") for (const p of t.assignees ?? []) of(p);
  for (const t of c.todo) {
    for (const p of t.assignees ?? []) {
      const e = of(p);
      e.open++;
      if (!t.parent_id) e.main++;
      if (t.due_date && t.due_date < asOf) e.overdue++;
    }
  }
  const ahead = (e: { open: number; main: number }, text: string, days: string | null): string => (e.main === 0 && e.open > 0 ? "Sub-tasks only" : days === null ? "Not known yet" : text);
  const SUBS = "Sub-tasks count as open work, but not towards the days: their main task already does.";
  if (!c.lead) {
    const me = c.me as string;
    const mine = has.get(me);
    if (!mine) return lacking("workload", title, "No task here could be matched to you.");
    const l = projectLoad(c.pr, me);
    const next = c.todo.filter((t) => t.assignees?.includes(me)).sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") || (a.id < b.id ? -1 : 1));
    return section("workload", title, [
      { type: "stats", items: [stat("open", "Open tasks", String(mine.open), { note: mine.open > mine.main ? `${count(mine.open - mine.main, "sub-task")} among them` : null }), ...(c.col("due") ? [stat("overdue", "Overdue", String(mine.overdue), { tone: mine.overdue > 0 ? "bad" : "good" })] : []), stat("load", "Work ahead", ahead(mine, l.text, l.days), { explain: `Your open tasks at the pace you finished work in the last 30 working days.${mine.open > mine.main ? ` ${SUBS}` : ""}` })] },
      ...(next.length > 0 ? [{ type: "table", title: "Your open tasks", columns: [{ id: "task", label: "Task" }, { id: "due", label: "Due" }], rows: next.slice(0, ROWS).map((t) => ({ id: t.id, rowId: t.id, cells: [{ text: name(c, t.id) }, { text: t.due_date ? dateWords(t.due_date) : "No due date", tone: (t.due_date && t.due_date < asOf ? "bad" : "neutral") as Tone }] })) } satisfies Table, ...more(next.length)] : []),
    ]);
  }
  if (has.size === 0) return lacking("workload", title, "No task has a person yet.");
  const shown = [...has].sort((a, b) => b[1].open - a[1].open || (a[0] < b[0] ? -1 : 1)).slice(0, PEOPLE);
  const rows = shown.map(([id, e]) => ({ id, ...e, name: v.people.get(id) ?? "Unnamed person", load: projectLoad(c.pr, id) }));
  rows.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  const nobody = c.open.filter((t) => (t.assignees ?? []).length === 0).length;
  const b = workloadBalance({ people: rows.filter((r) => r.main > 0 || r.open === 0).map((r) => ({ person_id: r.id, load_days: r.load.days })) });
  const items: Stat[] = [stat("nobody", "Open tasks with no one", String(nobody), { tone: nobody > 0 ? "warning" : "good" })];
  if (b.available && b.label) items.push(stat("balance", "How work is spread", { even: "Evenly", uneven: "Unevenly", concentrated: "On a few people" }[b.label], { tone: b.label === "even" ? "good" : b.label === "uneven" ? "neutral" : "warning", explain: "Compares the days of open work each person has at their own pace." }));
  const loaded = rows.filter((r) => r.load.days !== null && r.main > 0);
  const blocks: Block[] = [{ type: "stats", items }];
  if (loaded.length > 0) blocks.push({ type: "bars", title: "Open work, in days at each person's own pace", unit: "Working days", items: loaded.map((r) => ({ id: r.id, label: r.name, value: num(r.load.days as string), display: r.load.display === 0 ? "Less than 1" : String(r.load.display) })) });
  blocks.push({
    type: "table",
    title: "People",
    columns: [{ id: "name", label: "Person" }, { id: "open", label: "Open", align: "right" }, { id: "overdue", label: "Overdue", align: "right" }, { id: "load", label: "Work ahead" }],
    rows: rows.map((r) => ({ id: r.id, cells: [{ text: r.name }, { text: String(r.open) }, { text: String(r.overdue), tone: (r.overdue > 0 ? "bad" : "neutral") as Tone }, { text: r.main === 0 && r.open > 0 ? "Sub-tasks only" : r.load.display === null ? "Nothing finished in the last 30 working days" : r.load.text }] })),
  });
  if (rows.some((r) => r.open > r.main)) blocks.push(note(SUBS));
  if (has.size > shown.length) blocks.push(note(`${count(has.size - shown.length, "more person", "more people")} not shown.`));
  return section("workload", title, blocks);
}

/** Who did the finished work: a lead sees every share, a member only his own. A share is not a score. */
function shares(c: Ctx): Section | null {
  const title = c.lead ? "Who finished the work" : "Your share of the finished work";
  if (!c.lead && c.me === null) return null;
  if (!c.col("assignee")) return lacking("shares", title, "Add a column for who does each task.");
  if (!c.lead && !(c.v.project.tasks ?? []).some((t) => t.assignees?.includes(c.me as string))) return null; // "Your work" says so
  const r = workConcentration({ project: c.v.project });
  if (!r.available) return lacking("shares", title, `This needs 5 tasks with a person and a finish date in the last ${r.window_days} days (${r.completed_items} so far).`);
  const pct = largestRemainder(r.people.map((p) => [p.person_id, Rational.from(p.share)]));
  const explain = `Finished tasks of the last ${r.window_days} days, weighted by size and split between the people on each. It is a share of this table's work, not a score.`;
  if (!c.lead) return section("shares", title, [{ type: "stats", items: [stat("share", "Your share", `${Object.hasOwn(pct, c.me as string) ? pct[c.me as string] : 0}%`, { note: `Last ${r.window_days} days`, explain })] }]);
  const people = r.people.map((p) => ({ id: p.person_id, name: c.v.people.get(p.person_id) ?? "Unnamed person", share: p.share })).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  return section("shares", title, [
    { type: "stats", items: [stat("half", "Half of it was done by", count(r.bus_factor ?? 0, "person", "people"), { tone: r.bus_factor === 1 && people.length > 1 ? "warning" : "neutral", note: `Last ${r.window_days} days`, explain: "If this is one person, the work stalls when that person is away." })] },
    { type: "bars", title, unit: "%", items: people.slice(0, PEOPLE).map((p) => ({ id: p.id, label: p.name, value: pct[p.id] ?? 0, display: `${pct[p.id] ?? 0}%` })) },
    ...(people.length > PEOPLE ? [note(`${count(people.length - PEOPLE, "more person", "more people")} not shown.`)] : []),
    note(explain),
  ]);
}

function mix(c: Ctx): Section {
  const title = "Kinds and sizes of work";
  const { v, asOf } = c;
  const blocks: Block[] = [];
  const tally = (of: (t: TaskInput) => string | null | undefined, order?: (k: string) => number): { key: string; open: number; all: number }[] => {
    const by = new Map<string, { open: number; all: number }>();
    for (const t of c.items) {
      const k = of(t);
      if (k === null || k === undefined) continue;
      const e = by.get(k) ?? { open: 0, all: 0 };
      e.all++;
      if (t.status !== "done") e.open++;
      by.set(k, e);
    }
    return [...by].map(([key, e]) => ({ key, ...e })).sort((a, b) => (order ? order(a.key) - order(b.key) : b.all - a.all) || (a.key < b.key ? -1 : 1));
  };
  const bars = (t: string, list: ReturnType<typeof tally>): Block[] => (list.length > 0 ? [{ type: "bars", title: t, unit: "Tasks", items: list.slice(0, 12).map((x) => ({ id: x.key, label: x.key, value: x.all, display: String(x.all), note: `${x.open} open` })) }, ...(list.length > 12 ? [note(`${list.length - 12} more not shown.`)] : [])] : []);
  if (c.col("size")) blocks.push(...bars("Tasks by size", tally((t) => t.size, (k) => ["XS", "S", "M", "L", "XL"].indexOf(k))));
  else if (c.col("points")) blocks.push(...bars("Tasks by points", tally((t) => (t.points_c === null || t.points_c === undefined ? null : hundredthsText(t.points_c)), Number)));
  const hides = (field: Field, names: ReadonlyMap<string, string>) => c.guard.hides(field, [...new Set(names.values())].map((n) => ({ id: "", name: n })));
  if (c.col("priority") && !hides("priority", v.priorities)) blocks.push(...bars("Tasks by priority", tally((t) => v.priorities.get(t.id), (k) => -(priorityScale(k) ?? 0))));
  if (c.col("category") && !hides("category", v.categories)) {
    const e = effortMix({ as_of: asOf, calendar: v.project.calendar ?? {}, subject: { project_id: c.pr.id }, projects: [work(v.project)] });
    const label = new Map([...v.categories.values()].map((x) => [fold(x) || x, x]));
    if (e.available && !e.low_confidence && e.by_category.length > 0) blocks.push({ type: "bars", title: `Finished work by ${c.col("category")}, last ${e.window_days} days`, unit: "%", items: e.by_category.slice(0, 12).map((r) => ({ id: r.key, label: label.get(r.key) ?? "None given", value: r.percent, display: `${r.percent}%` })) });
    else blocks.push(...bars(`Tasks by ${c.col("category")}`, tally((t) => v.categories.get(t.id))));
  }
  if (blocks.length === 0) return lacking("mix", title, "Add a size, points, priority or type column to see this.");
  const bare = c.m.progress.unestimated_items;
  if (c.col("points") && bare > 0 && c.m.progress.imputation !== "unit") blocks.push(note(`${count(bare, "task has", "tasks have")} no points; each counts as the middle value, ${hundredthsText(c.m.progress.imputed_points_c ?? 0)}.`));
  return section("mix", title, blocks);
}

function trust(c: Ctx): Section {
  const f = c.v.facts;
  const title = "How complete the record is";
  if (f.tasks === 0) return lacking("trust", title, "There are no tasks in this table yet.");
  const items: Stat[] = [];
  const ok = (a: number, b: number): Tone => (a === b ? "good" : a * 2 >= b ? "neutral" : "warning");
  if (f.done > 0) {
    const known = f.done - f.doneUndated;
    items.push(stat("finish-known", "Finish date known", `${known} of ${f.done}`, { tone: ok(known, f.done), note: f.finishFrom.column > 0 ? `${f.finishFrom.recorded} recorded, ${f.finishFrom.column} from "${c.col("completed")}"` : null, explain: "Finished tasks whose finish date is recorded or filled in. The last edit is never used as a finish date." }));
  }
  const under = f.startFrom.recorded + f.startFrom.column + f.startFrom.added;
  if (under + f.startUnknown > 0) {
    const bits = [f.startFrom.recorded > 0 ? `${f.startFrom.recorded} recorded` : "", f.startFrom.column > 0 ? `${f.startFrom.column} from "${c.col("start")}"` : "", f.startFrom.added > 0 ? `${f.startFrom.added} added already in progress` : ""].filter(Boolean);
    items.push(stat("start-known", "Start date known", `${under} of ${under + f.startUnknown}`, { tone: ok(under, under + f.startUnknown), note: bits.join(", ") || null }));
  }
  if (f.recordingSince) items.push(stat("since", "Changes recorded since", dateWords(f.recordingSince)));
  const blocks: Block[] = items.length > 0 ? [{ type: "stats", items }] : [];
  const l = littlesLaw(c.v.project);
  if (l.available && l.direction === "wip_high") blocks.push(note("More tasks are open than the pace explains. Some may be finished but not marked done.", "warning"));
  if (l.available && l.direction === "wip_low") blocks.push(note("Tasks spend very little time in progress. Some may be moved straight to done.", "warning"));
  if (c.forgotten > 0) blocks.push(note(`${count(c.forgotten, "open sub-task belongs", "open sub-tasks belong")} to a finished task and ${c.forgotten === 1 ? "is" : "are"} counted as closed.`, "warning"));
  blocks.push(note("There are no performance scores here: they need difficulty ratings, reviews and client feedback, which a task table does not hold."));
  return section("trust", title, blocks);
}

function summaryOf(c: Ctx, fin: Finish): { summary: string; tone: Tone } {
  const p = c.m.progress;
  if (p.items === 0) return { summary: "There are no tasks in this table yet.", tone: "neutral" };
  const first = p.done_items === p.items ? (p.items === 1 ? "The only task is done." : `All ${p.items} tasks are done.`) : `${partOf(p.done_items, p.items, "task", "is", "are")} done.`;
  if (fin.kind === "done") return { summary: fin.late ? `${first} The last one finished on ${dateWords(fin.late)}.` : first, tone: "good" };
  const second =
    fin.kind === "range" ? `${ANSWERS} ${fin.early === fin.late ? "" : `${dateWords(fin.early)} (even chance) or `}${dateWords(fin.late)} (17 chances in 20). ${LAST}${fin.rough ? " This is a rough estimate." : ""}`
    : fin.kind === "rough" ? `A rough estimate for the open work is ${dateWords(fin.late)}.`
    : fin.kind === "beyond" ? fin.early ? `${ANSWERS} ${dateWords(fin.early)} (even chance), but it may also take more than 8 years.${fin.rough ? " This is a rough estimate." : ""}` : "The open work may take more than 8 years."
    : FINISH_NEEDS(c);
  const level = c.m.health.level;
  return { summary: `${first} ${second}`, tone: level === "off_track" ? "bad" : level === "at_risk" ? "warning" : level === "on_track" ? "good" : "neutral" };
}

/** Open tasks and open sub-tasks. A sub-task is closed when any task above it is done or cancelled. */
function stillToDo(tasks: readonly TaskInput[]): { todo: TaskInput[]; forgotten: number } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  /** What closes the task from above: "done", "cancelled" or nothing. Remembered, so a long chain is walked once. */
  const above = new Map<string, string>();
  const closedBy = (t: TaskInput): string => {
    const path: TaskInput[] = [];
    let x: TaskInput | undefined = t;
    let by = "";
    while (x?.parent_id) {
      const known = above.get(x.id);
      if (known !== undefined) {
        by = known;
        break;
      }
      path.push(x);
      x = byId.get(x.parent_id);
      if (x && (x.status === "done" || x.status === "cancelled")) {
        by = x.status;
        break;
      }
    }
    for (const p of path) above.set(p.id, by);
    return by;
  };
  const open = tasks.filter((t) => t.status !== "done" && t.status !== "cancelled").map((t) => ({ t, by: closedBy(t) }));
  return { todo: open.filter((x) => x.by === "").map((x) => x.t), forgotten: open.filter((x) => x.by === "done").length };
}

/* ------------------------------------------------------------------------------------------------------------- report */

interface Ctx {
  meanings: ReadonlySet<string>;
}

export function buildReport(raw: SheetInput): ReckonReport {
  const input = sane(raw);
  const reading = readSheet(input);
  const r = reading.recognition;
  const v = fromReading(input, reading);
  const guard = new PeopleGuard(input, reading, v);
  const base = { schema: "reckon.report-view.v1" as const, engine: `reckon ${SPEC_VERSION}`, asOf: v.project.as_of, recognition: guard.recognition(r) };
  if (!r.isTaskSheet) {
    return { ...base, summary: r.reason ?? "This does not look like a list of tasks.", tone: "neutral", sections: [], gaps: requiredIssues(r) };
  }
  const m = computeProjectMetrics(v.project);
  const pr = new Project(v.project);
  const items = pr.items;
  const c: Ctx = {
    input,
    v,
    m,
    pr,
    cal: pr.cal,
    asOf: v.project.as_of,
    items,
    open: items.filter((t) => t.status !== "done"),
    col: (f) => {
      const x = r.fields.find((y) => y.field === f);
      return x?.columnId ? x.columnName || "Unnamed" : null;
    },
    ...stillToDo(v.project.tasks ?? []),
    guard,
    lead: input.viewer.role === "lead",
    me: input.viewer.personId ?? null,
    meanings: new Set(r.statuses.map((s) => s.meaning)),
  };
  const fin = finishOf(c);
  if (items.length === 0) return { ...base, ...summaryOf(c, fin), sections: [], gaps: [] };
  const byField = (f: Field) => reading.columns.get(r.fields.find((x) => x.field === f)?.columnId ?? "") ?? null;
  const gaps = issuesOf({
    recognition: base.recognition,
    facts: v.facts,
    rows: input.rows.map((x) => x.id),
    column: byField,
    all: [...reading.columns.values()],
    asOf: c.asOf,
    tasks: (v.project.tasks ?? []).filter((t) => t.status !== "cancelled"),
    todo: c.todo,
    hasFinish: fin.kind !== "none",
    noDate: fin.kind === "none" ? fin.why : null,
    columns: input.columns.length,
    unreadColumns: v.unreadColumns,
    name: (id) => name(c, id),
  });
  const sections = [
    // What a manager asks first: where are we, when does it end, what is in the way, who can help. The rest explains it.
    overview(c, fin), finish(c, fin), burnUp(c, fin), risks(c), blockedWork(c), milestones(c), workload(c), plan(c), pace(c), ageing(c), chain(c), scope(c), flow(c), shares(c), mix(c), trust(c),
  ].filter((s): s is Section => s !== null);
  return { ...base, ...summaryOf(c, fin), sections, gaps };
}
