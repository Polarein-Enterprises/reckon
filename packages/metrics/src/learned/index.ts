/**
 * Learned forecasts (MATH_SPEC.md section 27). Coefficients: ./models.json, fitted by ml/r2/17_production.py on the
 * Public Jira Dataset v7 (CC BY 4.0) using only inputs Reckon stores.
 *
 * Feature arithmetic is IEEE double (Math.log1p / expm1 / log / exp), evaluated in the order the Python reference
 * (math-ref/learned.py) uses, so both produce the same integers. Every output is a whole number of working days.
 *
 *   27.1 finish date: linear quantile regression; its P50 / P85 / P95 anchor a monotone map from raw simulated days
 *        (it replaces the Monte Carlo factor 9/8 when the model applies).
 *   27.2 task duration: mean of ridge and LightGBM centres on log working days in [start, finish] (1.7.0); it replaces
 *        the size-class P50 / P85 of the ageing chart (19.2) unless the workspace track record says otherwise (27.2.4).
 */
import { type Calendar, type DayNum, dayNum, isoWeekday } from "../calendar";
import type { Project } from "../project";
import { Rational } from "../rational";
import { Sfc32 } from "../rng";
import type { TaskEvent, TaskInput } from "../types";
import MODELS from "./models.json";
import { type Forest, type RawTree, plant, walk } from "./trees";

interface QModel {
  coef: number[];
  intercept: number;
  shift: number;
}

const FIN = MODELS.finish_date as unknown as {
  features: string[];
  mean: number[];
  sd: number[];
  q: Record<string, QModel>;
  quantiles: number[];
  pace_prior_log: number;
  pace_shrink: number;
  window_days: number;
  runs: number;
  max_days: number;
  min_done: number;
  min_remaining: number;
  scope_lookback_calendar_days: number;
  lo: number[];
  hi: number[];
};

const DUR = MODELS.task_duration as unknown as {
  features: string[];
  mean: number[];
  sd: number[];
  coef: number[];
  intercept: number;
  shifts: Record<string, number>;
  pace_prior_log: number;
  pace_shrink_team: number;
  pace_shrink_person: number;
  lo: number[];
  hi: number[];
  gbm: { trees: RawTree[] };
};

/** The 18 inputs of 27.2.1, in model order. */
export const STANDARD_FEATURES: readonly string[] = DUR.features;

export const LEARNED_SOURCE: string = MODELS.source;

export type LearnedReason =
  | "learned_too_few_done"
  | "learned_too_few_remaining"
  | "learned_no_recent_completions"
  | "learned_runs_unfinished"
  | "setting";

const day = (s: string | null | undefined): DayNum | null => (s ? dayNum(s) : null);

/** numpy.busday_count(a, b) on the project calendar: working days in [a, b); negative when b < a. */
export function busdayCount(cal: Calendar, a: DayNum, b: DayNum): number {
  if (b >= a) return cal.between(a - 1, b - 1);
  return -cal.between(b - 1, a - 1);
}

/** The k-th working day strictly before x. */
export function workingDaysBack(cal: Calendar, x: DayNum, k: number): DayNum {
  let y = x;
  let left = k;
  while (left > 0) {
    y -= 1;
    if (cal.isWorkingDay(y)) left -= 1;
  }
  return y;
}

/** numpy.quantile default (linear): h = (n - 1) q. */
export function linearQuantile(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  const h = (n - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, n - 1);
  const a = sorted[lo] as number;
  return a + (h - lo) * ((sorted[hi] as number) - a);
}

// ------------------------------------------------------------------ 27.1 finish date

export function learnedSeed(projectId: string, asOfIso: string): string {
  return `${projectId}|${asOfIso}|learned`;
}

/** Working days to finish nRem items; each simulated day subtracts one uniformly drawn day of the window. */
export function itemSimulation(nRem: number, hist: readonly number[], runs: number, maxDays: number, seed: string): Int32Array {
  const rng = new Sfc32(seed);
  const days = Int32Array.from(hist);
  const out = new Int32Array(runs);
  for (let r = 0; r < runs; r++) out[r] = Math.min(maxDays, rng.daysToFinish(nRem, days, maxDays));
  return out;
}

const cmpId = (a: TaskInput, b: TaskInput): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** What 27.1 and 28.2 read about a set of items, as of `as_of`. `v` holds every input except the simulated days. */
export interface FinishBasis {
  done: number;
  open: number;
  started: number;
  hist: number[];
  recent: number;
  v: Record<string, number>;
}

export function finishBasis(pr: Project, from: readonly TaskInput[] = pr.items): FinishBasis {
  const cal = pr.cal;
  const a = pr.asOf;
  const o = cal.add(a, 1);
  const items = [...from].sort(cmpId);
  const done = items.filter((t) => t.status === "done" && !!t.completed_date && dayNum(t.completed_date) <= a);
  const open = items.filter((t) => t.status !== "done" && !!t.created_date && dayNum(t.created_date) <= a);
  const started = open.filter((t) => !!t.started_date && dayNum(t.started_date) <= a);
  const W = FIN.window_days;
  const pos = new Map<number, number>();
  cal.lastN(a, W).forEach((x, i) => pos.set(x, i));
  const hist = new Array<number>(W).fill(0);
  for (const t of done) {
    const i = pos.get(cal.prev(dayNum(t.completed_date as string)));
    if (i !== undefined) hist[i] = (hist[i] as number) + 1;
  }
  let recent = 0;
  for (const v of hist) recent += v;
  let first: number | null = null;
  for (const t of items) {
    if (!t.started_date) continue;
    const s = dayNum(t.started_date);
    if (s <= a && (first === null || s < first)) first = s;
  }
  if (first === null) first = a;
  const lo = o - FIN.scope_lookback_calendar_days;
  let scope = 0;
  for (const t of items) {
    if (!t.created_date) continue;
    const c = dayNum(t.created_date);
    if (lo <= c && c < o) scope++;
  }
  let asum = 0;
  for (const t of started) asum += Math.log1p(busdayCount(cal, dayNum(t.started_date as string), o));
  let ssum = 0;
  let nly = 0;
  for (const t of done) {
    if (!t.started_date) continue;
    ssum += Math.log(Math.max(1, busdayCount(cal, dayNum(t.started_date), dayNum(t.completed_date as string))));
    nly++;
  }
  let last20 = 0;
  for (let i = W - 20; i < W; i++) last20 += hist[i] as number;
  return {
    done: done.length,
    open: open.length,
    started: started.length,
    hist,
    recent,
    v: {
      log_n_done: Math.log1p(done.length),
      log_n_rem: Math.log1p(open.length),
      log_n_started: Math.log1p(started.length),
      log_n_unstarted: Math.log1p(open.length - started.length),
      thr60: recent / W,
      thr20: last20 / 20,
      log_age_wd: Math.log1p(Math.max(0, busdayCount(cal, first, o))),
      log_scope60: Math.log1p(scope),
      mean_log_age_open: started.length ? asum / started.length : 0,
      vpace: (ssum + FIN.pace_shrink * FIN.pace_prior_log) / (nly + FIN.pace_shrink),
      share_started: started.length / Math.max(1, open.length),
    },
  };
}

/**
 * The 14 inputs of 27.1 as of `as_of`, or the reason the model does not apply. `items` and `seedId`: the project's own by
 * default, or one milestone's (28.3).
 */
export function finishFeatures(
  pr: Project,
  items: readonly TaskInput[] = pr.items,
  seedId: string = pr.id,
): { x: number[] } | { x: null; reason: LearnedReason } {
  const b = finishBasis(pr, items);
  if (b.done < FIN.min_done) return { x: null, reason: "learned_too_few_done" };
  if (b.open < FIN.min_remaining) return { x: null, reason: "learned_too_few_remaining" };
  if (b.recent === 0) return { x: null, reason: "learned_no_recent_completions" };
  const sim = itemSimulation(b.open, b.hist, FIN.runs, FIN.max_days, learnedSeed(seedId, pr.asOfIso));
  sim.sort();
  const [b50, b85, b95] = FIN.quantiles.map((q) => Math.log1p(linearQuantile(sim, q)));
  const v: Record<string, number> = { ...b.v, log_B50: b50 as number, log_B85: b85 as number, log_B95: b95 as number };
  return { x: FIN.features.map((f) => v[f] as number) };
}

export function standardisedDot(coef: readonly number[], intercept: number, x: readonly number[], mean: readonly number[], sd: readonly number[]): number {
  let s = intercept;
  for (let i = 0; i < coef.length; i++) {
    const xi = x[i] as number;
    if (Number.isNaN(xi)) continue; // a missing input sits at the training mean (z = 0)
    s += (coef[i] as number) * ((xi - (mean[i] as number)) / (sd[i] as number));
  }
  return s;
}

/** Model P50 / P85 / P95 as ln(1 + working days counted from the day after as_of), ascending. */
export function finishLogs(x: readonly number[]): { levels: readonly number[]; logs: number[] } {
  // 27.1.2: inputs are clipped to the range of the fitted releases (the model is linear and would otherwise
  // extrapolate without limit: a team finishing 40 tasks a day got P95s of thousands of years).
  const xc = x.map((v, i) => Math.min(Math.max(v, FIN.lo[i] as number), FIN.hi[i] as number));
  const logs = FIN.quantiles.map((q) => {
    const m = FIN.q[String(q)] as QModel;
    return Math.max(0, standardisedDot(m.coef, m.intercept, xc, FIN.mean, FIN.sd) + m.shift);
  });
  return { levels: FIN.quantiles, logs: logs.sort((p, q) => p - q) };
}

/** Model P50 / P85 / P95 as working days after as_of. */
export function finishQuantiles(x: readonly number[]): number[] {
  return finishLogs(x).logs.map((v) => Math.ceil(Math.expm1(v)) + 1);
}

/** The monotone map g of 27.1 through (raw_q, model_q); proportional beyond the end anchors. Exact rationals. */
export function learnedMap(rawAnchor: readonly number[], model: readonly number[]): (x: number) => number {
  const pts: [number, number][] = [];
  for (let i = 0; i < rawAnchor.length; i++) {
    const r = rawAnchor[i] as number;
    const l = model[i] as number;
    const last = pts[pts.length - 1];
    if (last && last[0] === r) last[1] = Math.max(last[1], l);
    else pts.push([r, l]);
  }
  const first = pts[0] as [number, number];
  const end = pts[pts.length - 1] as [number, number];
  const cache = new Map<number, number>();
  return (x: number): number => {
    const hit = cache.get(x);
    if (hit !== undefined) return hit;
    let v: Rational;
    if (x <= first[0]) v = Rational.of(first[1], first[0]).mul(x);
    else if (x > end[0]) v = Rational.of(end[1], end[0]).mul(x);
    else {
      v = Rational.ZERO;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ra, la] = pts[i] as [number, number];
        const [rb, lb] = pts[i + 1] as [number, number];
        if (ra < x && x <= rb) {
          v = Rational.of(lb - la, rb - ra).mul(x - ra).add(la);
          break;
        }
      }
    }
    const out = Math.max(1, Number(v.ceil()));
    cache.set(x, out);
    return out;
  };
}

// ------------------------------------------------------------------ 27.2 task duration

const firstAssignee = (t: TaskInput): string | null => (t.assignees && t.assignees.length ? (t.assignees[0] as string) : null);

/** `events` = the task's own events (LearnedWorkspace.taskEvents), in input order. */
function firstAssign(events: readonly TaskEvent[], t: TaskInput): DayNum | null {
  const mine = events.filter((e) => e.task_id === t.id && e.type === "assignee");
  const withTo = mine.filter((e) => !!e.to).sort((p, q) => (p.at < q.at ? -1 : p.at > q.at ? 1 : 0));
  if (withTo.length) return dayNum((withTo[0] as TaskEvent).date);
  if (t.assignees && t.assignees.length && mine.length === 0) return day(t.created_date);
  return null;
}

interface Completion {
  done: DayNum;
  ly: number;
  person: string | null;
}

export interface PersonPace {
  /** Completions before the day, the sum of their logs, and the latest day. */
  n: number;
  s: number;
  last: DayNum | null;
  /** The same over the 60 calendar days before it. */
  n60: number;
  s60: number;
}

/** Workspace-level counts for 27.2, over every project given. */
export class LearnedWorkspace {
  readonly items: TaskInput[];
  readonly created: DayNum[];
  readonly resolved: DayNum[];
  readonly doneDates: DayNum[];
  private comps: Completion[] | null = null;

  constructor(projects: readonly Project[]) {
    const prs = [...projects].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.items = prs.flatMap((p) => [...p.items].sort(cmpId));
    const num = (a: number, b: number) => a - b;
    this.created = prs.flatMap((p) => p.tasks.filter((t) => !!t.created_date).map((t) => dayNum(t.created_date as string))).sort(num);
    this.resolved = prs
      .flatMap((p) => p.tasks.filter((t) => t.status === "done" && !!t.completed_date).map((t) => dayNum(t.completed_date as string)))
      .sort(num);
    this.doneDates = this.items
      .filter((t) => t.status === "done" && !!t.completed_date)
      .map((t) => dayNum(t.completed_date as string))
      .sort(num);
  }

  completions(cal: Calendar): Completion[] {
    if (this.comps) return this.comps;
    const out: Completion[] = [];
    for (const t of this.items) {
      if (t.status === "done" && t.started_date && t.completed_date) {
        const s = dayNum(t.started_date);
        const c = dayNum(t.completed_date);
        out.push({ done: c, ly: Math.log(Math.max(1, busdayCount(cal, s, c))), person: firstAssignee(t) });
      }
    }
    this.comps = out;
    return out;
  }

  // Indexes for durationFeatures (27.2). They change no result: sums keep the order of `completions`, counts are
  // integers, events keep their input order. They only avoid rescanning the workspace for every open task.
  private teamMemo = new Map<number, { n: number; s: number }>();
  private byPerson: Map<string, Completion[]> | null = null;
  private wipIdx: Map<string, { started: number[]; done: number[] }> | null = null;
  private evIdx = new WeakMap<readonly TaskEvent[], Map<string, TaskEvent[]>>();

  /** Count and left-to-right sum of completion logs finished before t0, in `completions` order. */
  teamBefore(cal: Calendar, t0: DayNum): { n: number; s: number } {
    const hit = this.teamMemo.get(t0);
    if (hit) return hit;
    let n = 0;
    let s = 0;
    for (const c of this.completions(cal)) {
      if (c.done < t0) {
        n++;
        s += c.ly;
      }
    }
    const out = { n, s };
    this.teamMemo.set(t0, out);
    return out;
  }

  /** The person's completions, in `completions` order. */
  personCompletions(cal: Calendar, person: string): readonly Completion[] {
    if (!this.byPerson) {
      const m = new Map<string, Completion[]>();
      for (const c of this.completions(cal)) {
        if (c.person === null) continue;
        const a = m.get(c.person);
        if (a) a.push(c);
        else m.set(c.person, [c]);
      }
      this.byPerson = m;
    }
    return this.byPerson.get(person) ?? [];
  }

  private paceMemo = new Map<string, PersonPace>();

  /** What 27.2.1 and 27.2.5 read of a person's completions before t0. Sums keep the order of `completions`. */
  personBefore(cal: Calendar, person: string, t0: DayNum): PersonPace {
    const key = `${t0}|${person}`;
    const hit = this.paceMemo.get(key);
    if (hit) return hit;
    const out: PersonPace = { n: 0, s: 0, last: null, n60: 0, s60: 0 };
    for (const c of this.personCompletions(cal, person)) {
      if (c.done >= t0) continue;
      out.n++;
      out.s += c.ly;
      if (out.last === null || c.done > out.last) out.last = c.done;
      if (c.done >= t0 - 60) {
        out.n60++;
        out.s60 += c.ly;
      }
    }
    this.paceMemo.set(key, out);
    return out;
  }

  /** Items of the person started before t0, minus items of the person completed (done) before t0. */
  wip(person: string, t0: DayNum): number {
    if (!this.wipIdx) {
      const m = new Map<string, { started: number[]; done: number[] }>();
      for (const u of this.items) {
        const who = firstAssignee(u);
        if (who === null) continue;
        let e = m.get(who);
        if (!e) {
          e = { started: [], done: [] };
          m.set(who, e);
        }
        if (u.started_date) e.started.push(dayNum(u.started_date));
        if (u.status === "done" && u.completed_date) e.done.push(dayNum(u.completed_date));
      }
      for (const e of m.values()) {
        e.started.sort((a, b) => a - b);
        e.done.sort((a, b) => a - b);
      }
      this.wipIdx = m;
    }
    const e = this.wipIdx.get(person);
    return e ? countBefore(e.started, t0) - countBefore(e.done, t0) : 0;
  }

  private startIdx: { all: DayNum[]; first: Map<string, DayNum>; firsts: DayNum[] } | null = null;

  /** 27.2.5: started items and people with a start before t0. */
  startedBefore(t0: DayNum): { items: number; people: number } {
    const s = this.starts();
    return { items: countBefore(s.all, t0), people: countBefore(s.firsts, t0) };
  }

  /** 27.2.5: start days of every started item (ascending), each person's earliest, and those days ascending. */
  starts(): { all: readonly DayNum[]; first: ReadonlyMap<string, DayNum>; firsts: readonly DayNum[] } {
    if (!this.startIdx) {
      const all: DayNum[] = [];
      const first = new Map<string, DayNum>();
      for (const u of this.items) {
        if (!u.started_date) continue;
        const s = dayNum(u.started_date);
        all.push(s);
        const who = firstAssignee(u);
        if (who !== null && s < (first.get(who) ?? Infinity)) first.set(who, s);
      }
      const num = (a: number, b: number) => a - b;
      this.startIdx = { all: all.sort(num), first, firsts: [...first.values()].sort(num) };
    }
    return this.startIdx;
  }

  /** The events of one task, in input order. */
  taskEvents(events: readonly TaskEvent[], taskId: string): readonly TaskEvent[] {
    let m = this.evIdx.get(events);
    if (!m) {
      m = new Map<string, TaskEvent[]>();
      for (const e of events) {
        const a = m.get(e.task_id);
        if (a) a.push(e);
        else m.set(e.task_id, [e]);
      }
      this.evIdx.set(events, m);
    }
    return m.get(taskId) ?? [];
  }
}

/** Number of values below x in an ascending array (binary search). */
const countBefore = (xs: readonly number[], x: number): number => {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((xs[mid] as number) < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

export function wordCount(title: string): number {
  return title.split(/[ \t\n\r\f\v]+/).filter((w) => w.length > 0).length;
}

/** The 18 inputs of 27.2 for a started task (NaN = missing). */
export function durationFeatures(pr: Project, ws: LearnedWorkspace, t: TaskInput): number[] {
  const cal = pr.cal;
  const t0 = dayNum(t.started_date as string);
  const person = firstAssignee(t);
  const { n, s } = ws.teamBefore(cal, t0);
  const team = (s + DUR.pace_shrink_team * DUR.pace_prior_log) / (n + DUR.pace_shrink_team);
  let personPace = NaN;
  let personN = NaN;
  let logWip = NaN;
  if (person !== null) {
    const { n: qn, s: qs } = ws.personBefore(cal, person, t0);
    const pmean = (qs + DUR.pace_shrink_person * team) / (qn + DUR.pace_shrink_person);
    personPace = pmean - team;
    personN = Math.log1p(qn);
    logWip = Math.log1p(Math.max(0, ws.wip(person, t0)));
  }
  const created = day(t.created_date);
  const fa = firstAssign(ws.taskEvents(pr.events, t.id), t);
  const due = day(t.due_date);
  const hasDue = due !== null && created !== null && due >= created ? 1 : 0;
  const aN = countBefore(ws.doneDates, t0);
  const bN = countBefore(ws.doneDates, workingDaysBack(cal, t0, 10));
  const cN = countBefore(ws.doneDates, workingDaysBack(cal, t0, 40));
  const crN = countBefore(ws.created, t0);
  const cr20 = countBefore(ws.created, workingDaysBack(cal, t0, 20));
  const rsN = countBefore(ws.resolved, t0);
  const pts = t.points_c ?? null;
  const est = t.estimate_hours_c ?? null;
  const v: Record<string, number> = {
    log_points: pts !== null ? Math.log1p(Math.max(0, pts) / 100) : 0,
    has_points: pts !== null ? 1 : 0,
    log_est_h: est !== null ? Math.log1p(Math.max(0, est) / 100) : 0,
    has_est: est !== null ? 1 : 0,
    title_len: t.title ? wordCount(t.title) : NaN,
    log_wip: logWip,
    person_pace: personPace,
    person_n: personN,
    team_pace: team,
    log_wait: created !== null ? Math.log1p(Math.max(0, busdayCount(cal, created, t0))) : NaN,
    log_assign_lag: created !== null ? Math.log1p(Math.max(0, busdayCount(cal, created, fa !== null ? Math.min(fa, t0) : t0))) : NaN,
    has_due: hasDue,
    due_slack: hasDue ? Math.min(250, Math.max(-60, busdayCount(cal, t0, due as number))) : 0,
    thr_regime: Math.log((aN - bN + 1) / ((bN - cN) / 3 + 1)),
    scope_week: Math.log1p((crN - cr20) / 4),
    log_open: Math.log1p(Math.max(0, crN - rsN)),
    log_age: ws.created.length ? Math.log1p(Math.max(0, busdayCount(cal, ws.created[0] as number, t0))) : NaN,
    dow: isoWeekday(t0) - 1,
  };
  return DUR.features.map((f) => v[f] as number);
}

let TREES: Forest | null = null;

/**
 * 27.2.2: sum of the LightGBM trees' leaf values, trees in order. A missing input follows the split's missing rule
 * (LightGBM NumericalDecision): missing type None reads it as 0, NaN sends it down the default branch.
 */
export function gbmCentre(x: readonly number[]): number {
  if (!TREES) TREES = plant(DUR.gbm.trees, DUR.features.length);
  return walk(TREES, x);
}

/**
 * P50 / P85 cycle time in the ageing chart's convention (working days in [start, finish], 19.2).
 * Centre = mean of the ridge centre (inputs clipped, missing at the mean) and the LightGBM centre (27.2.2).
 */
export function durationQuantiles(x: readonly number[]): { p50: number; p85: number } {
  const { q50, q85 } = durationLogs(x);
  return durationDays(q50, q85);
}

export function durationDays(q50: number, q85: number): { p50: number; p85: number } {
  // 1.7.0: the model is fitted on working days in [start, finish] (same day = 1), so no conversion is added.
  return { p50: Math.max(1, Math.ceil(Math.exp(q50))), p85: Math.max(1, Math.ceil(Math.exp(q85))) };
}

/** ln P50 and ln P85 of 27.2.2, before rounding up to whole days. */
export function durationLogs(x: readonly number[]): { q50: number; q85: number } {
  // 27.2.2: ridge inputs are clipped to the range of the fitted tasks; a missing input (NaN) stays missing.
  const xc = x.map((v, i) => (Number.isNaN(v) ? v : Math.min(Math.max(v, DUR.lo[i] as number), DUR.hi[i] as number)));
  const c = 0.5 * (standardisedDot(DUR.coef, DUR.intercept, xc, DUR.mean, DUR.sd) + gbmCentre(x));
  const a = c + (DUR.shifts["0.5"] as number);
  const b = c + (DUR.shifts["0.85"] as number);
  return a <= b ? { q50: a, q85: b } : { q50: b, q85: a };
}
