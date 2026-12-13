/**
 * How work flows, people and teams (MATH_SPEC.md sections 21-23): time in status and the bottleneck, cumulative flow,
 * Little's law check, pickup / blocked / review times, focus, commitment ratio, where effort went, collaboration
 * network. Exact rationals throughout; every function deep-equals the Python reference (math-ref/work.py).
 *
 * Blocked is not a status in Reckon: it is a flag on an open task, recorded by `blocked` / `unblocked` events (21.4).
 * A blocked day counts as waiting, never as active, whatever the status underneath.
 */
import { Calendar, dayNum, isoDate, isoWeekday, type CalendarInput, type DayNum } from "./calendar";
import { cycleTimeDays } from "./cycle-time";
import { categoryOf, cmpStr, effortUnits, shareOf } from "./effort";
import { Project } from "./project";
import { Rational, fmt1, fmt2, quantileType1, roundHalfEven } from "./rational";
import { history } from "./throughput";
import type { ProjectInput, TaskEvent, TaskInput } from "./types";

export const FLOW_MIN_ITEMS = 5;
export const FLOW_WINDOW_DAYS = 90;
export const LITTLE_MIN_DAYS = 20;
export const LITTLE_MIN_ITEMS = 10;
export const LITTLE_LOW = Rational.of(2, 3);
export const LITTLE_HIGH = Rational.of(3, 2);
export const COMMIT_WEEKS = 8;
export const COMMIT_TREND_STEP = Rational.of(1, 10);
const Q50 = Rational.of(1, 2);
const Q85 = Rational.of(17, 20);
const OPEN_STATES = new Set(["todo", "in_progress", "blocked", "in_review"]);
export const TIS_BANDS = ["waiting", "in_progress", "blocked", "in_review", "other"] as const;
export type TisBand = (typeof TIS_BANDS)[number];
/** Bottleneck candidates, in tie-break order. */
const WAIT_BANDS = ["waiting", "blocked", "in_review"] as const;
export const CFD_BANDS = ["todo", "blocked", "in_progress", "in_review", "done"] as const;
export type CfdBand = (typeof CFD_BANDS)[number];
export const UNCATEGORISED = "uncategorised";

// ------------------------------------------------------------------ inputs

export interface WorkProjectInput {
  id: string;
  tasks: TaskInput[];
  events?: TaskEvent[];
}

/** `reckon.person_tasks.v1` with the 1.4.0 team subject. */
export interface WorkTasksInput {
  schema?: "reckon.person_tasks.v1";
  as_of: string;
  calendar?: CalendarInput;
  subject: { person_id?: string | null; project_id?: string | null; person_ids?: string[] | null };
  projects: WorkProjectInput[];
  window_days?: number;
  /** commitment only: complete ISO weeks to report (default 8). */
  weeks?: number;
}

/** `reckon.team.v1`. */
export interface TeamInput {
  schema?: "reckon.team.v1";
  as_of: string;
  calendar?: CalendarInput;
  people: string[];
  projects: WorkProjectInput[];
  window_days?: number;
}

// ------------------------------------------------------------------ shared helpers

/** Event status value: empty -> todo; the app's backlog is todo. */
export function normStatus(s: unknown): string {
  if (s === null || s === undefined || s === "" || s === "backlog") return "todo";
  return s as string;
}

export function taskEvents(pj: { events?: readonly TaskEvent[] }): Map<string, TaskEvent[]> {
  const out = new Map<string, TaskEvent[]>();
  for (const e of pj.events ?? []) {
    let l = out.get(e.task_id);
    if (!l) out.set(e.task_id, (l = []));
    l.push(e);
  }
  for (const l of out.values()) l.sort((a, b) => cmpStr(a.at, b.at));
  return out;
}

/** End-of-day status and blocked flag of one task, from its events (21.4). */
export class TaskHistory {
  readonly status: TaskEvent[];
  readonly signals: [DayNum, boolean][];
  /** Closed blocked spells [start, end] and the open one [start, null]. */
  readonly blocks: [DayNum, DayNum | null][];

  constructor(
    readonly t: TaskInput,
    evs: readonly TaskEvent[],
  ) {
    this.status = evs.filter((e) => e.type === "status");
    const sig: [DayNum, boolean][] = [];
    for (const e of evs) {
      if (e.type === "blocked") sig.push([dayNum(e.date), true]);
      else if (e.type === "unblocked") sig.push([dayNum(e.date), false]);
      else if (e.type === "status") {
        const to = normStatus(e.to);
        const fr = normStatus(e.from);
        if (to === "blocked") sig.push([dayNum(e.date), true]);
        else if (to === "done" || to === "cancelled" || fr === "blocked") sig.push([dayNum(e.date), false]);
      }
    }
    this.signals = sig;
    const blocks: [DayNum, DayNum | null][] = [];
    let on = false;
    let start: DayNum = 0;
    for (const [day, v] of sig) {
      if (v && !on) {
        on = true;
        start = day;
      } else if (!v && on) {
        blocks.push([start, day]);
        on = false;
      }
    }
    if (on) blocks.push([start, null]);
    this.blocks = blocks;
  }

  statusAt(x: DayNum): string {
    if (this.status.length > 0) {
      let cur: string | null = null;
      for (const e of this.status) if (dayNum(e.date) <= x) cur = normStatus(e.to);
      return cur ?? normStatus((this.status[0] as TaskEvent).from);
    }
    const t = this.t;
    if (t.status === "done" && t.completed_date && dayNum(t.completed_date) <= x) return "done";
    if (t.started_date && dayNum(t.started_date) <= x) return "in_progress";
    return ["done", "in_progress", "in_review", "blocked"].includes(t.status) ? "todo" : normStatus(t.status);
  }

  blockedAt(x: DayNum): boolean {
    let on = false;
    for (const [day, v] of this.signals) if (day <= x) on = v;
    return on;
  }

  /** `from` of the latest move into done dated <= c: the state the work was in when it finished. */
  doneFrom(c: DayNum): string {
    let st: unknown = null;
    for (const e of this.status) if (normStatus(e.to) === "done" && dayNum(e.date) <= c) st = e.from;
    return st === null || st === undefined || st === "" ? "in_progress" : normStatus(st);
  }
}

/** When the item became someone's work (22.4): created, or first assigned if it was created unassigned. */
export function readyDate(t: TaskInput, evs: readonly TaskEvent[]): DayNum {
  const created = dayNum(t.created_date as string);
  const aev = evs.filter((e) => e.type === "assignee");
  if (aev.length === 0) return created;
  let cur = new Set(t.assignees ?? []);
  for (let i = aev.length - 1; i >= 0; i--) cur = undoAssignee(cur, aev[i] as TaskEvent);
  if (cur.size > 0) return created;
  for (const e of aev) {
    cur = applyAssignee(cur, e);
    if (cur.size > 0) return Math.max(created, dayNum(e.date));
  }
  return created;
}

const isStr = (x: unknown): x is string => typeof x === "string" && x !== "";

function undoAssignee(cur: Set<string>, e: TaskEvent): Set<string> {
  if (Array.isArray(e.from) || Array.isArray(e.to)) return new Set((e.from as string[] | null) ?? []);
  const out = new Set(cur);
  if (isStr(e.to)) out.delete(e.to);
  if (isStr(e.from)) out.add(e.from);
  return out;
}

function applyAssignee(cur: Set<string>, e: TaskEvent): Set<string> {
  if (Array.isArray(e.from) || Array.isArray(e.to)) return new Set((e.to as string[] | null) ?? []);
  const out = new Set(cur);
  if (isStr(e.from)) out.delete(e.from);
  if (isStr(e.to)) out.add(e.to);
  return out;
}

type SubjectKind = "person" | "project" | "team";
interface Subject {
  kind: SubjectKind;
  label: string | null;
  members: Set<string> | null;
}

export function subjectOf(s: WorkTasksInput["subject"]): Subject {
  const keys = (["person_id", "project_id", "person_ids"] as const).filter((k) => s[k] !== null && s[k] !== undefined);
  if (keys.length !== 1) throw new RangeError("subject needs exactly one of person_id, project_id, person_ids");
  const k = keys[0];
  if (k === "person_id") return { kind: "person", label: s.person_id as string, members: new Set([s.person_id as string]) };
  if (k === "project_id") return { kind: "project", label: s.project_id as string, members: null };
  const ids = s.person_ids as string[];
  if (ids.length === 0 || new Set(ids).size !== ids.length) throw new RangeError("person_ids must be non-empty and distinct");
  return { kind: "team", label: null, members: new Set(ids) };
}

/** The subject's share of an item's centiunits (10.4). */
function subjectUnits(sub: Subject, units: number, assignees: readonly string[]): number {
  if (sub.kind === "project") return units;
  const who = [...new Set(assignees)].sort(cmpStr);
  let s = 0;
  for (const u of who) if ((sub.members as Set<string>).has(u)) s += shareOf(units, who, u);
  return s;
}

function itemMatches(sub: Subject, pjId: string, t: TaskInput): boolean {
  if (sub.kind === "project") return pjId === sub.label;
  return (t.assignees ?? []).some((u) => (sub.members as Set<string>).has(u));
}

function workItems(tasks: readonly TaskInput[]): TaskInput[] {
  return tasks.filter((t) => (t.parent_id ?? null) === null && t.status !== "cancelled");
}

function windowBounds(inp: { as_of: string; window_days?: number }): [DayNum, DayNum, number] {
  const asOf = dayNum(inp.as_of);
  const window = Math.trunc(inp.window_days ?? FLOW_WINDOW_DAYS);
  if (!(window >= 1)) throw new RangeError("window_days must be >= 1");
  return [asOf - (window - 1), asOf, window];
}

export interface WaitQuantiles {
  n: number;
  available: boolean;
  p50_days: number | null;
  p85_days: number | null;
  text?: string | null;
}

function quantiles(xs: number[]): WaitQuantiles {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length < FLOW_MIN_ITEMS) return { n: s.length, available: false, p50_days: null, p85_days: null };
  return { n: s.length, available: true, p50_days: quantileType1(s, Q50), p85_days: quantileType1(s, Q85) };
}

/** Whole percents that sum to exactly 100 (23.1): floor, then one more to the largest remainders (ties: the
 * larger share, then the key). */
export function largestRemainder(parts: readonly [string, Rational][], totalPct = 100): Record<string, number> {
  const base: Record<string, number> = {};
  const rem = new Map<string, Rational>();
  let sum = 0;
  for (const [k, s] of parts) {
    const x = s.mul(totalPct);
    const f = Number(x.floor());
    base[k] = f;
    rem.set(k, x.sub(f));
    sum += f;
  }
  const order = [...parts].sort(
    (a, b) => (rem.get(b[0]) as Rational).cmp(rem.get(a[0]) as Rational) || b[1].cmp(a[1]) || cmpStr(a[0], b[0]),
  );
  for (const [k] of order.slice(0, totalPct - sum)) base[k] = (base[k] as number) + 1;
  return base;
}

function daysPhrase(n: number): string {
  return n === 0 ? "the same working day" : n === 1 ? "1 working day" : `${n} working days`;
}

function workingDays(cal: Calendar, a: DayNum, b: DayNum): DayNum[] {
  const out: DayNum[] = [];
  for (let x = a; x <= b; x++) if (cal.isWorkingDay(x)) out.push(x);
  return out;
}

const fr = (x: Rational | null): string | null => (x === null ? null : x.toString());

// ------------------------------------------------------------------ 22.1 time in status

export interface TimeInStatusRow {
  project_id: string;
  task_id: string;
  ready_date: string;
  lead_days: number;
  waiting_days: number;
  in_progress_days: number;
  blocked_days: number;
  in_review_days: number;
  other_days: number;
}

export interface TimeInStatusResult {
  schema: "reckon.time_in_status_result.v1";
  subject: WorkTasksInput["subject"];
  window_days: number;
  items: number;
  excluded_no_events: number;
  excluded_never_started: number;
  totals: Record<string, number>;
  rows: TimeInStatusRow[];
  available: boolean;
  reason: "not_enough_items" | null;
  shares: Record<TisBand, string> | null;
  shares_display: Record<string, number> | null;
  bottleneck: "waiting" | "blocked" | "in_review" | null;
  bottleneck_share_of_waiting: string | null;
  bottleneck_reason: "no_waiting" | "tie" | null;
  text: string | null;
}

function tisBand(st: string, blocked: boolean, beforeStart: boolean): TisBand {
  if (OPEN_STATES.has(st) && (blocked || st === "blocked")) return "blocked";
  if (st === "in_progress") return "in_progress";
  if (st === "in_review") return "in_review";
  if (st === "todo" && beforeStart) return "waiting";
  return "other";
}

/** Working days finished items spent in each band, from ready to done; shares and the bottleneck (22.1). */
export function timeInStatus(inp: WorkTasksInput): TimeInStatusResult {
  const cal = new Calendar(inp.calendar ?? {});
  const [lo, asOf, window] = windowBounds(inp);
  const sub = subjectOf(inp.subject);
  const rows: TimeInStatusRow[] = [];
  let noEvents = 0;
  let neverStarted = 0;
  for (const pj of inp.projects) {
    const evmap = taskEvents(pj);
    for (const t of workItems(pj.tasks)) {
      if (t.status !== "done" || !t.completed_date) continue;
      const c = dayNum(t.completed_date);
      if (c < lo || c > asOf || !itemMatches(sub, pj.id, t)) continue;
      if (!t.started_date) {
        neverStarted++;
        continue;
      }
      const evs = evmap.get(t.id) ?? [];
      const h = new TaskHistory(t, evs);
      if (h.status.length === 0) {
        noEvents++;
        continue;
      }
      const s = dayNum(t.started_date);
      const r = readyDate(t, evs);
      const s0 = Math.min(r, s, c);
      let days = workingDays(cal, s0, c);
      if (days.length === 0) days = [c];
      const cnt: Record<TisBand, number> = { waiting: 0, in_progress: 0, blocked: 0, in_review: 0, other: 0 };
      for (const x of days) {
        const band = x === c ? tisBand(h.doneFrom(c), false, x < s) : tisBand(h.statusAt(x), h.blockedAt(x), x < s);
        cnt[band]++;
      }
      if (days.length !== cycleTimeDays(cal, s0, c)) throw new Error("time in status does not sum to lead time");
      rows.push({
        project_id: pj.id,
        task_id: t.id,
        ready_date: isoDate(r),
        lead_days: days.length,
        waiting_days: cnt.waiting,
        in_progress_days: cnt.in_progress,
        blocked_days: cnt.blocked,
        in_review_days: cnt.in_review,
        other_days: cnt.other,
      });
    }
  }
  rows.sort((a, b) => cmpStr(a.project_id, b.project_id) || cmpStr(a.task_id, b.task_id));
  const tot: Record<TisBand, number> = { waiting: 0, in_progress: 0, blocked: 0, in_review: 0, other: 0 };
  let lead = 0;
  for (const r of rows) {
    lead += r.lead_days;
    for (const b of TIS_BANDS) tot[b] += r[`${b}_days`];
  }
  const waiting = lead - tot.in_progress;
  const totals: Record<string, number> = { lead_days: lead, waiting_total_days: waiting };
  for (const b of TIS_BANDS) totals[`${b}_days`] = tot[b];
  const base = {
    schema: "reckon.time_in_status_result.v1" as const,
    subject: inp.subject,
    window_days: window,
    items: rows.length,
    excluded_no_events: noEvents,
    excluded_never_started: neverStarted,
    totals,
    rows,
  };
  if (rows.length < FLOW_MIN_ITEMS) {
    return {
      ...base,
      available: false,
      reason: "not_enough_items",
      shares: null,
      shares_display: null,
      bottleneck: null,
      bottleneck_share_of_waiting: null,
      bottleneck_reason: null,
      text: null,
    };
  }
  const shares = {} as Record<TisBand, string>;
  const parts: [string, Rational][] = [];
  for (const b of TIS_BANDS) {
    const x = Rational.of(tot[b], lead);
    shares[b] = x.toString();
    parts.push([b, x]);
  }
  let bn: TimeInStatusResult["bottleneck"] = null;
  let bnShare: Rational | null = null;
  let why: TimeInStatusResult["bottleneck_reason"] = null;
  if (waiting === 0) why = "no_waiting";
  else {
    const top = Math.max(...WAIT_BANDS.map((b) => tot[b]));
    const best = WAIT_BANDS.filter((b) => tot[b] === top);
    if (top === 0) why = "no_waiting";
    else if (best.length > 1) why = "tie";
    else {
      bn = best[0] as (typeof WAIT_BANDS)[number];
      bnShare = Rational.of(top, waiting);
    }
  }
  const words = { waiting: "before work starts", blocked: "while blocked", in_review: "in review" };
  const text =
    bn !== null && bnShare !== null
      ? `Most waiting happens ${words[bn]}: ${roundHalfEven(bnShare.mul(100))}% of the time items were not being worked on`
      : "No single place where work waits";
  return {
    ...base,
    available: true,
    reason: null,
    shares,
    shares_display: largestRemainder(parts),
    bottleneck: bn,
    bottleneck_share_of_waiting: fr(bnShare),
    bottleneck_reason: why,
    text,
  };
}

// ------------------------------------------------------------------ 22.2 cumulative flow

export interface CfdResult {
  schema: "reckon.cfd_result.v1";
  project_id: string;
  as_of: string;
  window_days: number;
  bands: CfdBand[];
  days: string[];
  counts: Record<CfdBand, number[]>;
  units_cu: Record<CfdBand, number[]>;
  arrivals: number;
  departures: number;
  available: boolean;
  reason: "not_enough_history" | null;
  arrival_rate: string | null;
  departure_rate: string | null;
  arrivals_per_week_display: string | null;
  departures_per_week_display: string | null;
  text: string | null;
}

function cfdBand(st: string, blocked: boolean): CfdBand | null {
  if (st === "cancelled") return null;
  if (st === "done") return "done";
  if (blocked || st === "blocked") return "blocked";
  if (st === "in_progress" || st === "in_review") return st;
  return "todo";
}

/** Per working day of the throughput window: items and units in each band at the end of the day (22.2). */
export function cumulativeFlow(inp: ProjectInput): CfdResult {
  const pr = new Project(inp);
  const h = history(pr);
  const days = h.days;
  const w = days.length;
  const units = effortUnits({ tasks: [...pr.tasks] }).units_cu;
  const evmap = taskEvents(inp);
  const zeros = () => new Array<number>(w).fill(0);
  const counts = Object.fromEntries(CFD_BANDS.map((b) => [b, zeros()])) as Record<CfdBand, number[]>;
  const ucu = Object.fromEntries(CFD_BANDS.map((b) => [b, zeros()])) as Record<CfdBand, number[]>;
  const pos = new Set(days);
  let arrivals = 0;
  for (const t of pr.items) {
    const hs = new TaskHistory(t, evmap.get(t.id) ?? []);
    const cd = dayNum(t.created_date as string);
    if (pos.has(pr.cal.prev(cd))) arrivals++;
    days.forEach((x, j) => {
      if (cd > x) return;
      const b = cfdBand(hs.statusAt(x), hs.blockedAt(x));
      if (b === null) return;
      const cArr = counts[b];
      const uArr = ucu[b];
      cArr[j] = (cArr[j] as number) + 1;
      uArr[j] = (uArr[j] as number) + (units[t.id] as number);
    });
  }
  const departures = h.doneN.reduce((a, b) => a + b, 0);
  const base = {
    schema: "reckon.cfd_result.v1" as const,
    project_id: pr.id,
    as_of: pr.asOfIso,
    window_days: w,
    bands: [...CFD_BANDS],
    days: days.map(isoDate),
    counts,
    units_cu: ucu,
    arrivals,
    departures,
  };
  if (w < 5) {
    return {
      ...base,
      available: false,
      reason: "not_enough_history",
      arrival_rate: null,
      departure_rate: null,
      arrivals_per_week_display: null,
      departures_per_week_display: null,
      text: null,
    };
  }
  const k = pr.cal.workingDaysPerWeek;
  const ar = Rational.of(arrivals, w);
  const dr = Rational.of(departures, w);
  const aD = fmt1(ar.mul(k));
  const dD = fmt1(dr.mul(k));
  const trend = ar.gt(dr)
    ? "more work is arriving than finishing"
    : ar.lt(dr)
      ? "work is finishing faster than it arrives"
      : "work arrives as fast as it finishes";
  return {
    ...base,
    available: true,
    reason: null,
    arrival_rate: ar.toString(),
    departure_rate: dr.toString(),
    arrivals_per_week_display: aD,
    departures_per_week_display: dD,
    text: `${aD} items a week arrived and ${dD} finished: ${trend}`,
  };
}

// ------------------------------------------------------------------ 22.3 Little's law

export interface LittlesLawResult {
  schema: "reckon.littles_law_result.v1";
  project_id: string;
  as_of: string;
  window_days: number;
  wip_item_days: number;
  completed_items: number;
  cycle_days_total: number;
  done_never_started: number;
  tolerance: [string, string];
  available: boolean;
  reason: "not_enough_history" | "not_enough_completions" | null;
  avg_wip: string | null;
  throughput_per_day: string | null;
  avg_cycle_days: string | null;
  throughput_x_cycle: string | null;
  ratio: string | null;
  ratio_display: string | null;
  consistent: boolean | null;
  direction: "wip_high" | "wip_low" | null;
  text: string | null;
}

/** Average WIP against throughput x average cycle time over the throughput window (22.3). */
export function littlesLaw(inp: ProjectInput): LittlesLawResult {
  const pr = new Project(inp);
  const h = history(pr);
  const days = h.days;
  const w = days.length;
  const pos = new Set(days);
  let wipSum = 0;
  let ctSum = 0;
  let n = 0;
  let never = 0;
  for (const t of pr.items) {
    const s = t.started_date ? dayNum(t.started_date) : null;
    const done = t.status === "done" && !!t.completed_date;
    const c = done ? dayNum(t.completed_date as string) : null;
    if (s !== null) for (const x of days) if (s <= x && (c === null || x <= c)) wipSum++;
    if (done && pos.has(pr.cal.prev(c as DayNum))) {
      if (s === null) never++;
      else {
        n++;
        ctSum += cycleTimeDays(pr.cal, s, c as DayNum);
      }
    }
  }
  const base = {
    schema: "reckon.littles_law_result.v1" as const,
    project_id: pr.id,
    as_of: pr.asOfIso,
    window_days: w,
    wip_item_days: wipSum,
    completed_items: n,
    cycle_days_total: ctSum,
    done_never_started: never,
    tolerance: [LITTLE_LOW.toString(), LITTLE_HIGH.toString()] as [string, string],
  };
  const none = {
    avg_wip: null,
    throughput_per_day: null,
    avg_cycle_days: null,
    throughput_x_cycle: null,
    ratio: null,
    ratio_display: null,
    consistent: null,
    direction: null,
    text: null,
  };
  if (w < LITTLE_MIN_DAYS) return { ...base, available: false, reason: "not_enough_history", ...none };
  if (n < LITTLE_MIN_ITEMS) return { ...base, available: false, reason: "not_enough_completions", ...none };
  const ratio = Rational.of(wipSum, ctSum);
  const ok = ratio.ge(LITTLE_LOW) && ratio.le(LITTLE_HIGH);
  const direction = ok ? null : ratio.gt(LITTLE_HIGH) ? "wip_high" : "wip_low";
  const text = ok
    ? "Work in progress matches the finish rate and cycle times"
    : direction === "wip_high"
      ? "More work shows as in progress than the finish rate explains: tasks may be left open after work stops"
      : "Work finishes faster than the in-progress count explains: tasks may be started late on the board or moved straight to done";
  return {
    ...base,
    available: true,
    reason: null,
    avg_wip: Rational.of(wipSum, w).toString(),
    throughput_per_day: Rational.of(n, w).toString(),
    avg_cycle_days: Rational.of(ctSum, n).toString(),
    throughput_x_cycle: Rational.of(ctSum, w).toString(),
    ratio: ratio.toString(),
    ratio_display: fmt2(ratio),
    consistent: ok,
    direction,
    text,
  };
}

// ------------------------------------------------------------------ 22.4 pickup, blocked, review

export interface WaitTimesResult {
  schema: "reckon.wait_times_result.v1";
  subject: WorkTasksInput["subject"];
  window_days: number;
  pickup: WaitQuantiles;
  blocked: WaitQuantiles;
  review: WaitQuantiles;
  excluded_recurring: number;
  open_blocks: number;
  open_reviews: number;
  available: boolean;
}

/** Pickup (ready -> first start), blocked (blocked -> unblocked), review (into in_review -> next status) (22.4). */
export function waitTimes(inp: WorkTasksInput): WaitTimesResult {
  const cal = new Calendar(inp.calendar ?? {});
  const [lo, asOf, window] = windowBounds(inp);
  const sub = subjectOf(inp.subject);
  const pickup: number[] = [];
  const blocked: number[] = [];
  const review: number[] = [];
  let openBlocks = 0;
  let openReviews = 0;
  let recurring = 0;
  for (const pj of inp.projects) {
    const evmap = taskEvents(pj);
    for (const t of workItems(pj.tasks)) {
      if (!itemMatches(sub, pj.id, t)) continue;
      const evs = evmap.get(t.id) ?? [];
      if (t.started_date) {
        const s = dayNum(t.started_date);
        if (lo <= s && s <= asOf) {
          if (t.recurrence_id) recurring++;
          else pickup.push(cal.between(readyDate(t, evs), s));
        }
      }
      for (const [a, b] of new TaskHistory(t, evs).blocks) {
        if (b === null) openBlocks++;
        else if (lo <= b && b <= asOf) blocked.push(cal.between(a, b));
      }
      let enter: DayNum | null = null;
      for (const e of evs) {
        if (e.type !== "status") continue;
        const to = normStatus(e.to);
        const from = normStatus(e.from);
        if (enter === null && to === "in_review" && from !== "in_review") enter = dayNum(e.date);
        else if (enter !== null && to !== "in_review") {
          const x = dayNum(e.date);
          if (lo <= x && x <= asOf) review.push(cal.between(enter, x));
          enter = null;
        }
      }
      if (enter !== null) openReviews++;
    }
  }
  const out: WaitTimesResult = {
    schema: "reckon.wait_times_result.v1",
    subject: inp.subject,
    window_days: window,
    pickup: quantiles(pickup),
    blocked: quantiles(blocked),
    review: quantiles(review),
    excluded_recurring: recurring,
    open_blocks: openBlocks,
    open_reviews: openReviews,
    available: false,
  };
  for (const [key, what] of [
    ["pickup", "picked up"],
    ["blocked", "unblocked"],
    ["review", "reviewed"],
  ] as const) {
    const q = out[key];
    q.text = q.available
      ? `Half are ${what} within ${daysPhrase(q.p50_days as number)}, 85% within ${daysPhrase(q.p85_days as number)}`
      : null;
    if (q.available) out.available = true;
  }
  return out;
}

// ------------------------------------------------------------------ 22.5 focus

export interface MixResult {
  available: boolean;
  reason: "no_categories" | "not_enough_items" | null;
  areas: number;
  hhi: string | null;
  effective_areas: string | null;
  effective_display: string | null;
  evenness: string | null;
  text: string | null;
}

export interface FocusResult {
  schema: "reckon.focus_result.v1";
  person_id: string;
  window_days: number;
  working_days: number;
  delivered_items: number;
  wip: { available: boolean; mean: string | null; display: string | null; max: number | null; text: string | null };
  switching: {
    available: boolean;
    active_weeks: number;
    weeks: { week_start: string; projects: number }[];
    mean: string | null;
    display: string | null;
    max: number | null;
    text: string | null;
  };
  mix_by_category: MixResult;
  mix_by_project: MixResult;
}

function addTo(m: Map<string, number>, k: string, v: number): void {
  m.set(k, (m.get(k) ?? 0) + v);
}

/** Concurrent WIP, projects per active week, and the spread of delivered units (1/HHI) (22.5). */
export function focus(inp: WorkTasksInput): FocusResult {
  const cal = new Calendar(inp.calendar ?? {});
  const [lo, asOf, window] = windowBounds(inp);
  const sub = subjectOf(inp.subject);
  if (sub.kind !== "person") throw new RangeError("focus needs a person subject");
  const person = sub.label as string;
  const days = workingDays(cal, lo, asOf);
  const wip = new Array<number>(days.length).fill(0);
  const weeks = new Map<DayNum, Set<string>>();
  const byCat = new Map<string, number>();
  const byProj = new Map<string, number>();
  let delivered = 0;
  let anyCat = false;
  for (const pj of inp.projects) {
    const units = effortUnits(pj).units_cu;
    for (const t of workItems(pj.tasks)) {
      if (!(t.assignees ?? []).includes(person)) continue;
      const s = t.started_date ? dayNum(t.started_date) : null;
      const done = t.status === "done" && !!t.completed_date;
      const c = done ? dayNum(t.completed_date as string) : null;
      if (s !== null) {
        days.forEach((x, j) => {
          if (s <= x && (c === null || x <= c)) wip[j] = (wip[j] as number) + 1;
        });
      }
      if (done && lo <= (c as number) && (c as number) <= asOf) {
        const who = [...new Set(t.assignees ?? [])].sort(cmpStr);
        const u = shareOf(units[t.id] as number, who, person);
        const cat = categoryOf(t);
        anyCat = anyCat || cat !== null;
        addTo(byCat, cat ?? UNCATEGORISED, u);
        addTo(byProj, pj.id, u);
        delivered++;
      }
    }
    for (const e of pj.events ?? []) {
      if (e.type !== "status" || e.actor_id !== person) continue;
      if (normStatus(e.from) === normStatus(e.to)) continue;
      const x = dayNum(e.date);
      if (lo <= x && x <= asOf) {
        const mon = x - (isoWeekday(x) - 1);
        let set = weeks.get(mon);
        if (!set) weeks.set(mon, (set = new Set()));
        set.add(pj.id);
      }
    }
  }
  const wk = [...weeks.entries()].sort((a, b) => a[0] - b[0]).map(([w, ps]) => ({ week_start: isoDate(w), projects: ps.size }));
  const wipSum = wip.reduce((a, b) => a + b, 0);
  let wipOut: FocusResult["wip"];
  if (days.length > 0 && wipSum > 0) {
    const m = Rational.of(wipSum, days.length);
    wipOut = {
      available: true,
      mean: m.toString(),
      display: fmt1(m),
      max: Math.max(...wip),
      text: `${fmt1(m)} tasks in progress at once on a typical working day`,
    };
  } else wipOut = { available: false, mean: null, display: null, max: null, text: null };
  let sw: FocusResult["switching"];
  if (wk.length >= 2) {
    const m = Rational.of(wk.reduce((a, w) => a + w.projects, 0), wk.length);
    sw = {
      available: true,
      active_weeks: wk.length,
      weeks: wk,
      mean: m.toString(),
      display: fmt1(m),
      max: Math.max(...wk.map((w) => w.projects)),
      text: `Worked on ${fmt1(m)} projects in a typical active week`,
    };
  } else sw = { available: false, active_weeks: wk.length, weeks: wk, mean: null, display: null, max: null, text: null };
  return {
    schema: "reckon.focus_result.v1",
    person_id: person,
    window_days: window,
    working_days: days.length,
    delivered_items: delivered,
    wip: wipOut,
    switching: sw,
    mix_by_category: mix(byCat, delivered, anyCat ? "categories" : null),
    mix_by_project: mix(byProj, delivered, "projects"),
  };
}

function mix(by: Map<string, number>, items: number, what: string | null): MixResult {
  let total = 0;
  for (const v of by.values()) total += v;
  const none = { hhi: null, effective_areas: null, effective_display: null, evenness: null, text: null };
  if (what === null) return { available: false, reason: "no_categories", areas: by.size, ...none };
  if (items < FLOW_MIN_ITEMS || total === 0) return { available: false, reason: "not_enough_items", areas: by.size, ...none };
  let hhi = Rational.ZERO;
  for (const v of by.values()) {
    const s = Rational.of(v, total);
    hhi = hhi.add(s.mul(s));
  }
  const eff = Rational.ONE.div(hhi);
  const k = by.size;
  return {
    available: true,
    reason: null,
    areas: k,
    hhi: hhi.toString(),
    effective_areas: eff.toString(),
    effective_display: fmt1(eff),
    evenness: eff.div(k).toString(),
    text: `Delivered work spread across about ${fmt1(eff)} of ${k} ${what}`,
  };
}

// ------------------------------------------------------------------ 22.6 commitment

export interface CommitmentWeek {
  week_start: string;
  due_items: number;
  done_items: number;
  due_cu: number;
  done_cu: number;
  descoped_items: number;
  ratio: string | null;
  display: number | null;
}

export interface CommitmentResult {
  schema: "reckon.commitment_result.v1";
  subject: WorkTasksInput["subject"];
  weeks: CommitmentWeek[];
  due_items: number;
  due_cu: number;
  done_cu: number;
  available: boolean;
  reason: "not_enough_items" | null;
  ratio: string | null;
  display: number | null;
  trend: "up" | "down" | "steady" | null;
  recent_ratio: string | null;
  earlier_ratio: string | null;
  text: string | null;
}

/** Due date at the end of `day`: undo due-date events dated after it, newest first. */
function dueAsOf(t: TaskInput, evs: readonly TaskEvent[], day: DayNum): string | null {
  let due: unknown = t.due_date ?? null;
  const dev = evs.filter((e) => e.type === "due_date");
  for (let i = dev.length - 1; i >= 0; i--) {
    const e = dev[i] as TaskEvent;
    if (dayNum(e.date) > day) due = e.from ?? null;
  }
  return isStr(due) ? due : null;
}

/** Per complete ISO week: units due (as known at the start of the week, open then) and done by its end (22.6). */
export function commitment(inp: WorkTasksInput): CommitmentResult {
  const asOf = dayNum(inp.as_of);
  const nWeeks = Math.trunc(inp.weeks ?? COMMIT_WEEKS);
  if (!(nWeeks >= 1)) throw new RangeError("weeks must be >= 1");
  const sub = subjectOf(inp.subject);
  const lastSunday = asOf - (isoWeekday(asOf) % 7);
  const starts: DayNum[] = [];
  for (let k = nWeeks - 1; k >= 0; k--) starts.push(lastSunday - (6 + 7 * k));
  const prepared = inp.projects.map((pj) => {
    const units = effortUnits(pj).units_cu;
    const evmap = taskEvents(pj);
    const tasks = pj.tasks
      .filter((t) => (t.parent_id ?? null) === null && itemMatches(sub, pj.id, t))
      .map((t) => {
        const evs = evmap.get(t.id) ?? [];
        return { t, evs, h: new TaskHistory(t, evs), created: dayNum(t.created_date as string) };
      });
    return { units, tasks };
  });
  const rows: CommitmentWeek[] = [];
  for (const w0 of starts) {
    const w1 = w0 + 6;
    const before = w0 - 1;
    let dueCu = 0;
    let doneCu = 0;
    let items = 0;
    let doneItems = 0;
    let descoped = 0;
    for (const { units, tasks } of prepared) {
      for (const { t, evs, h, created } of tasks) {
        if (created > before) continue;
        const due = dueAsOf(t, evs, before);
        if (due === null) continue;
        const dd = dayNum(due);
        if (dd < w0 || dd > w1) continue;
        const st0 = h.statusAt(before);
        if (st0 === "done" || st0 === "cancelled") continue;
        const end = h.statusAt(w1);
        if (end === "cancelled" || t.status === "cancelled") {
          descoped++;
          continue;
        }
        const u = subjectUnits(sub, units[t.id] as number, t.assignees ?? []);
        items++;
        dueCu += u;
        if (end === "done") {
          doneCu += u;
          doneItems++;
        }
      }
    }
    const r = dueCu ? Rational.of(doneCu, dueCu) : null;
    rows.push({
      week_start: isoDate(w0),
      due_items: items,
      done_items: doneItems,
      due_cu: dueCu,
      done_cu: doneCu,
      descoped_items: descoped,
      ratio: fr(r),
      display: r === null ? null : roundHalfEven(r.mul(100)),
    });
  }
  const sum = (xs: CommitmentWeek[], k: "due_cu" | "done_cu" | "due_items") => xs.reduce((a, x) => a + x[k], 0);
  const totDue = sum(rows, "due_cu");
  const totItems = sum(rows, "due_items");
  const base = {
    schema: "reckon.commitment_result.v1" as const,
    subject: inp.subject,
    weeks: rows,
    due_items: totItems,
    due_cu: totDue,
    done_cu: sum(rows, "done_cu"),
  };
  if (totItems < FLOW_MIN_ITEMS || totDue === 0) {
    return {
      ...base,
      available: false,
      reason: "not_enough_items",
      ratio: null,
      display: null,
      trend: null,
      recent_ratio: null,
      earlier_ratio: null,
      text: null,
    };
  }
  const ratio = Rational.of(base.done_cu, totDue);
  const half = Math.floor(rows.length / 2);
  let trend: CommitmentResult["trend"] = null;
  let rr: Rational | null = null;
  let er: Rational | null = null;
  if (half >= 1) {
    const early = rows.slice(0, rows.length - half);
    const late = rows.slice(rows.length - half);
    const eDue = sum(early, "due_cu");
    const lDue = sum(late, "due_cu");
    if (sum(early, "due_items") >= FLOW_MIN_ITEMS && sum(late, "due_items") >= FLOW_MIN_ITEMS && eDue && lDue) {
      er = Rational.of(sum(early, "done_cu"), eDue);
      rr = Rational.of(sum(late, "done_cu"), lDue);
      trend = rr.sub(er).ge(COMMIT_TREND_STEP) ? "up" : er.sub(rr).ge(COMMIT_TREND_STEP) ? "down" : "steady";
    }
  }
  const p = roundHalfEven(ratio.mul(100));
  return {
    ...base,
    available: true,
    reason: null,
    ratio: ratio.toString(),
    display: p,
    trend,
    recent_ratio: fr(rr),
    earlier_ratio: fr(er),
    text: `Finished ${p}% of the work due each week over the last ${rows.length} weeks`,
  };
}

// ------------------------------------------------------------------ 23.1 where effort went

export interface MixRow {
  key: string;
  units_cu: number;
  share: string;
  percent: number;
}

export interface EffortMixResult {
  schema: "reckon.effort_mix_result.v1";
  subject: WorkTasksInput["subject"];
  window_days: number;
  items: number;
  total_cu: number;
  low_confidence: boolean;
  available: boolean;
  reason: "no_delivered_work" | null;
  by_project: MixRow[];
  by_category: MixRow[];
  text: string | null;
}

/** Delivered units by project and category; exact shares and percents that add to 100 (23.1). */
export function effortMix(inp: WorkTasksInput): EffortMixResult {
  const [lo, asOf, window] = windowBounds(inp);
  const sub = subjectOf(inp.subject);
  const byProj = new Map<string, number>();
  const byCat = new Map<string, number>();
  let items = 0;
  for (const pj of inp.projects) {
    const units = effortUnits(pj).units_cu;
    for (const t of workItems(pj.tasks)) {
      if (t.status !== "done" || !t.completed_date) continue;
      const c = dayNum(t.completed_date);
      if (c < lo || c > asOf || !itemMatches(sub, pj.id, t)) continue;
      const u = subjectUnits(sub, units[t.id] as number, t.assignees ?? []);
      items++;
      addTo(byProj, pj.id, u);
      addTo(byCat, categoryOf(t) ?? UNCATEGORISED, u);
    }
  }
  let total = 0;
  for (const v of byProj.values()) total += v;
  const base = {
    schema: "reckon.effort_mix_result.v1" as const,
    subject: inp.subject,
    window_days: window,
    items,
    total_cu: total,
    low_confidence: items < FLOW_MIN_ITEMS,
  };
  if (total === 0) return { ...base, available: false, reason: "no_delivered_work", by_project: [], by_category: [], text: null };
  const rows = (by: Map<string, number>): MixRow[] => {
    const parts: [string, Rational][] = [...by.entries()].map(([k, v]) => [k, Rational.of(v, total)]);
    const pct = largestRemainder(parts);
    return [...by.keys()]
      .sort((a, b) => (by.get(b) as number) - (by.get(a) as number) || cmpStr(a, b))
      .map((k) => ({ key: k, units_cu: by.get(k) as number, share: Rational.of(by.get(k) as number, total).toString(), percent: pct[k] as number }));
  };
  const bp = rows(byProj);
  const bc = rows(byCat);
  const top = bp[0] as MixRow;
  return {
    ...base,
    available: true,
    reason: null,
    by_project: bp,
    by_category: bc,
    text: `${top.percent}% of delivered work went to ${top.key}`,
  };
}

// ------------------------------------------------------------------ 23.2 collaboration network

export interface CollaborationEdge {
  from: string;
  to: string;
  reviews: number;
  blockers_cleared: number;
  co_assigned_units: string;
  weight: string;
}

export interface CollaborationPerson {
  person_id: string;
  help_given: string;
  help_received: string;
  people_helped: number;
  helped_by: number;
  reciprocity: string | null;
  text: string;
  betweenness: string;
  connector: boolean;
}

export interface CollaborationResult {
  schema: "reckon.collaboration_result.v1";
  as_of: string;
  window_days: number;
  people: CollaborationPerson[];
  edges: CollaborationEdge[];
  components: number;
  connectors: string[];
  available: boolean;
  reason: "not_enough_people" | "no_collaboration" | null;
  density: string | null;
  density_display: string | null;
  reciprocity: string | null;
  text: string | null;
}

const ek = (a: string, b: string) => `${a}\u0000${b}`;

/** Directed help edges, per-person help and reciprocity, team density, betweenness and connectors (23.2). */
export function collaborationNetwork(inp: TeamInput): CollaborationResult {
  const [lo, asOf, window] = windowBounds(inp);
  const people = [...inp.people];
  if (new Set(people).size !== people.length) throw new RangeError("duplicate person id");
  const ps = new Set(people);
  const rv = new Map<string, Set<string>>();
  const bl = new Map<string, Set<string>>();
  const co = new Map<string, Rational>();
  const pairs = new Map<string, [string, string]>();
  const note = (a: string, b: string) => {
    const k = ek(a, b);
    if (!pairs.has(k)) pairs.set(k, [a, b]);
    return k;
  };
  for (const pj of inp.projects) {
    const units = effortUnits(pj).units_cu;
    const byId = new Map(pj.tasks.map((t) => [t.id, t]));
    for (const e of pj.events ?? []) {
      const a = e.actor_id;
      const t = byId.get(e.task_id);
      if (a === null || a === undefined || !ps.has(a) || t === undefined) continue;
      const x = dayNum(e.date);
      if (x < lo || x > asOf) continue;
      const who = new Set(t.assignees ?? []);
      if (who.has(a)) continue;
      let tgt: Map<string, Set<string>>;
      if (e.type === "status" && normStatus(e.from) === "in_review" && normStatus(e.to) === "done") tgt = rv;
      else if (e.type === "unblocked") tgt = bl;
      else continue;
      for (const b of who) {
        if (!ps.has(b)) continue;
        const k = note(a, b);
        let s = tgt.get(k);
        if (!s) tgt.set(k, (s = new Set()));
        s.add(`${pj.id}\u0000${t.id}`);
      }
    }
    for (const t of workItems(pj.tasks)) {
      if (t.status !== "done" || !t.completed_date) continue;
      const c = dayNum(t.completed_date);
      if (c < lo || c > asOf) continue;
      const who = [...new Set(t.assignees ?? [])].sort(cmpStr);
      if (who.length < 2) continue;
      for (const a of who) {
        if (!ps.has(a)) continue;
        const sa = Rational.of(shareOf(units[t.id] as number, who, a), 100);
        if (sa.isZero()) continue; // a zero-unit share is not help
        for (const b of who) {
          if (b === a || !ps.has(b)) continue;
          const k = note(a, b);
          co.set(k, (co.get(k) ?? Rational.ZERO).add(sa));
        }
      }
    }
  }
  const keys = [...pairs.values()].sort((x, y) => cmpStr(x[0], y[0]) || cmpStr(x[1], y[1]));
  const w = new Map<string, Rational>();
  for (const [a, b] of keys) {
    const k = ek(a, b);
    w.set(k, (co.get(k) ?? Rational.ZERO).add((rv.get(k)?.size ?? 0) + (bl.get(k)?.size ?? 0)));
  }
  const wOf = (a: string, b: string) => w.get(ek(a, b)) ?? Rational.ZERO;
  const edges: CollaborationEdge[] = keys.map(([a, b]) => {
    const k = ek(a, b);
    return {
      from: a,
      to: b,
      reviews: rv.get(k)?.size ?? 0,
      blockers_cleared: bl.get(k)?.size ?? 0,
      co_assigned_units: (co.get(k) ?? Rational.ZERO).toString(),
      weight: wOf(a, b).toString(),
    };
  });
  const adj = new Map<string, Set<string>>(people.map((p) => [p, new Set<string>()]));
  for (const [a, b] of keys) {
    (adj.get(a) as Set<string>).add(b);
    (adj.get(b) as Set<string>).add(a);
  }
  const sorted = [...people].sort(cmpStr);
  const btw = betweenness(sorted, adj);
  const comps = components(sorted, adj);
  const cut = sorted.filter((p) => {
    const rest = sorted.filter((q) => q !== p);
    const sub = new Map(rest.map((q) => [q, new Set([...(adj.get(q) as Set<string>)].filter((x) => x !== p))]));
    return components(rest, sub) > comps;
  });
  const cutSet = new Set(cut);
  const rows: CollaborationPerson[] = sorted.map((p) => {
    let given = Rational.ZERO;
    let recv = Rational.ZERO;
    let mutual = Rational.ZERO;
    const helped = new Set<string>();
    const helpedBy = new Set<string>();
    for (const [a, b] of keys) {
      if (a === p) {
        given = given.add(wOf(a, b));
        const back = wOf(b, a);
        mutual = mutual.add(back.lt(wOf(a, b)) ? back : wOf(a, b));
        helped.add(b);
      }
      if (b === p) {
        recv = recv.add(wOf(a, b));
        helpedBy.add(a);
      }
    }
    return {
      person_id: p,
      help_given: given.toString(),
      help_received: recv.toString(),
      people_helped: helped.size,
      helped_by: helpedBy.size,
      reciprocity: given.isZero() ? null : mutual.div(given).toString(),
      text: `Helped ${helped.size} ${helped.size === 1 ? "person" : "people"}, helped by ${helpedBy.size}`,
      betweenness: (btw.get(p) as Rational).toString(),
      connector: cutSet.has(p),
    };
  });
  let totalW = Rational.ZERO;
  let mutualAll = Rational.ZERO;
  for (const [a, b] of keys) {
    const x = wOf(a, b);
    const y = wOf(b, a);
    totalW = totalW.add(x);
    mutualAll = mutualAll.add(y.lt(x) ? y : x);
  }
  const n = people.length;
  const base = {
    schema: "reckon.collaboration_result.v1" as const,
    as_of: isoDate(asOf),
    window_days: window,
    people: rows,
    edges,
    components: comps,
    connectors: cut,
  };
  if (n < 3 || keys.length === 0) {
    return {
      ...base,
      available: false,
      reason: n < 3 ? "not_enough_people" : "no_collaboration",
      density: null,
      density_display: null,
      reciprocity: null,
      text: null,
    };
  }
  const dens = Rational.of(keys.length, n * (n - 1));
  return {
    ...base,
    available: true,
    reason: null,
    density: dens.toString(),
    density_display: fmt2(dens),
    reciprocity: mutualAll.div(totalW).toString(),
    text:
      cut.length > 0
        ? `${cut.length} ${cut.length === 1 ? "person connects" : "people connect"} otherwise separate groups`
        : "No one person holds the team together",
  };
}

/** Brandes betweenness on the undirected, unweighted help graph; exact; normalised by (n-1)(n-2)/2. */
function betweenness(nodes: readonly string[], adj: ReadonlyMap<string, Set<string>>): Map<string, Rational> {
  const bc = new Map<string, Rational>(nodes.map((v) => [v, Rational.ZERO]));
  for (const s of nodes) {
    const stack: string[] = [];
    const pred = new Map<string, string[]>(nodes.map((v) => [v, []]));
    const sigma = new Map<string, bigint>(nodes.map((v) => [v, 0n]));
    const dist = new Map<string, number>(nodes.map((v) => [v, -1]));
    sigma.set(s, 1n);
    dist.set(s, 0);
    const q = [s];
    let qi = 0;
    while (qi < q.length) {
      const v = q[qi++] as string;
      stack.push(v);
      for (const x of [...(adj.get(v) as Set<string>)].sort(cmpStr)) {
        if ((dist.get(x) as number) < 0) {
          dist.set(x, (dist.get(v) as number) + 1);
          q.push(x);
        }
        if (dist.get(x) === (dist.get(v) as number) + 1) {
          sigma.set(x, (sigma.get(x) as bigint) + (sigma.get(v) as bigint));
          (pred.get(x) as string[]).push(v);
        }
      }
    }
    const delta = new Map<string, Rational>(nodes.map((v) => [v, Rational.ZERO]));
    while (stack.length > 0) {
      const x = stack.pop() as string;
      for (const v of pred.get(x) as string[]) {
        const add = Rational.of(sigma.get(v) as bigint, sigma.get(x) as bigint).mul((delta.get(x) as Rational).add(1));
        delta.set(v, (delta.get(v) as Rational).add(add));
      }
      if (x !== s) bc.set(x, (bc.get(x) as Rational).add(delta.get(x) as Rational));
    }
  }
  const n = nodes.length;
  const out = new Map<string, Rational>();
  for (const v of nodes) {
    out.set(v, n >= 3 ? (bc.get(v) as Rational).div(2).div(Rational.of((n - 1) * (n - 2), 2)) : Rational.ZERO);
  }
  return out;
}

function components(nodes: readonly string[], adj: ReadonlyMap<string, Set<string>>): number {
  const seen = new Set<string>();
  let k = 0;
  for (const s of nodes) {
    if (seen.has(s)) continue;
    k++;
    const stack = [s];
    seen.add(s);
    while (stack.length > 0) {
      const v = stack.pop() as string;
      for (const x of adj.get(v) ?? []) {
        if (!seen.has(x) && adj.has(x)) {
          seen.add(x);
          stack.push(x);
        }
      }
    }
  }
  return k;
}
