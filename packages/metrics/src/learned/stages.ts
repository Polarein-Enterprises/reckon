/**
 * Section 28: trained models for what 27 leaves open. Coefficients: ./stages.json, fitted by ml/r7/65_production.py (28.1)
 * and ml/r7/73_finish_export.py (28.2) on the Public Jira Dataset v7 (CC BY 4.0); decisions and tests: ml/r7/PREREG.md,
 * rounds 8 to 10.
 *
 *   28.1 distribution of a task's duration around the duration model's P50: chance by a date, median time left.
 *   28.2 finish date (2.2.0): when as much work as is open now is finished, at the pace so far. One model, blended with
 *        one that reads counts alone by the share of finished items whose finish day is known. It did not pass every rule
 *        set for it (MATH_SPEC 28.2); it replaced a model whose dates did not come closer as work was finished.
 * Exact twin: math-ref/learned.py. Not exported from the package index.
 */
import { dayNum } from "../calendar";
import type { Project } from "../project";
import type { TaskInput } from "../types";
import { standardisedDot } from "./index";
import FITTED from "./models.json";
import MODEL from "./stages.json";

export type ResidualKind = "standard" | "blend";
interface Residual {
  u: number[];
  r: number[];
  alpha: number;
}
interface StageModel {
  features: string[];
  mean: number[];
  sd: number[];
  lo: number[];
  hi: number[];
  quantiles: number[];
  q: Record<string, { coef: number[]; intercept: number }>;
}
const RES = MODEL.residual as Record<ResidualKind, Residual>;
const WORK = MODEL.finish_work as unknown as StageModel;
const COUNTS = MODEL.finish_counts as unknown as StageModel;
const RULES = MODEL.finish_rules;
/** The pace of 27.1 before any item is finished, and how many items that prior weighs. */
const PACE = FITTED.finish_date as { pace_prior_log: number; pace_shrink: number };
export const BLEND_WEIGHT: number = MODEL.blend_weight;
const EPS = 1e-9;

// ------------------------------------------------------------------ 28.1 around a task's P50

/** P(ln T - c > z), c = ln of the model's P50. Linear between the table's points, a Pareto tail beyond the last. */
export function residualSurvival(kind: ResidualKind, z: number): number {
  const { u, r, alpha } = RES[kind];
  const n = r.length;
  if (z < (r[0] as number)) return 1;
  const end = r[n - 1] as number;
  if (z >= end) return (1 - (u[n - 1] as number)) * Math.exp(-alpha * (z - end));
  let lo = 0;
  let hi = n - 1; // r[lo] <= z < r[hi]
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((r[mid] as number) <= z) lo = mid;
    else hi = mid;
  }
  const a = r[lo] as number;
  return 1 - ((u[lo] as number) + ((z - a) / ((r[hi] as number) - a)) * ((u[hi] as number) - (u[lo] as number)));
}

/** The z that a share `s` of tasks exceeds (inverse of residualSurvival). */
export function residualQuantile(kind: ResidualKind, s: number): number {
  const { u, r, alpha } = RES[kind];
  const n = r.length;
  const p = 1 - s;
  if (p <= (u[0] as number)) return r[0] as number;
  const top = u[n - 1] as number;
  if (p >= top) return (r[n - 1] as number) + Math.log((1 - top) / s) / alpha;
  let j = 1;
  while ((u[j] as number) < p) j++;
  const a = u[j - 1] as number;
  return (r[j - 1] as number) + ((p - a) / ((u[j] as number) - a)) * ((r[j] as number) - (r[j - 1] as number));
}

/** P(T <= age + horizon | T > age) in millionths; T = the task's cycle time, c = ln of its P50. */
export function chanceWithin(kind: ResidualKind, c: number, age: number, horizon: number): number {
  const base = age >= 1 ? residualSurvival(kind, Math.log(age) - c) : 1;
  const p = 1 - residualSurvival(kind, Math.log(Math.max(0, age) + horizon) - c) / base;
  return Math.min(1000000, Math.max(0, Math.floor(p * 1000000 + 0.5)));
}

/** Median working days still needed by a task open for `age` days (0 = not started), at least 1. */
export function medianLeft(kind: ResidualKind, c: number, age: number): number {
  if (age < 1) return Math.max(1, Math.ceil(Math.exp(c) - EPS));
  const s = residualSurvival(kind, Math.log(age) - c);
  return Math.max(1, Math.ceil(Math.exp(c + residualQuantile(kind, s / 2)) - age - EPS));
}

// ------------------------------------------------------------------ 28.2 finish date

/** "release" (27.1) answers only with prediction "classic"; "pace" and "counts" are the two models of 28.2. */
export type FinishModel = "release" | "pace" | "counts";
/** Why no date is given (28.2.3). */
export type NoFinishReason = "too_few_tasks" | "nothing_started" | "nothing_finished" | "no_recent_finish" | "no_finish_dates" | "added_finished";

/** A finish-date distribution: ln(1 + working days from the day after as_of) at each level, ascending. */
export interface FinishCurve {
  model: FinishModel;
  levels: readonly number[];
  logs: readonly number[];
  /** An input lies above everything the model was fitted on and was held at that limit (28.2.4). */
  beyond_training: boolean;
  /** Model "counts": why most finishes give no pace. "added_finished": at least some were added already finished (28.2.1). */
  undated: "no_finish_dates" | "added_finished" | null;
}

const START = new Set(["in_progress", "in_review", "blocked"]);
const faded = (k: number): number => Math.exp(-k / RULES.pace_days);

function predict(m: StageModel, v: Record<string, number>): { logs: number[]; beyond: boolean } {
  const x = m.features.map((f, i) => Math.min(Math.max(v[f] as number, m.lo[i] as number), m.hi[i] as number));
  return {
    logs: m.quantiles
      .map((q) => {
        const k = m.q[String(q)] as { coef: number[]; intercept: number };
        return Math.min(RULES.max_log, Math.max(0, standardisedDot(k.coef, k.intercept, x, m.mean, m.sd)));
      })
      .sort((a, b) => a - b),
    beyond: m.features.some((f, i) => (v[f] as number) > (m.hi[i] as number) + 1e-6),
  };
}

const once = <K>(m: Map<K, number>, k: K): void => {
  m.set(k, (m.get(k) ?? 0) + 1);
};

/** Finished on the day it was added, never started, several at once: a pasted or imported list, not a pace (28.2.1). */
export function addedFinished(items: readonly TaskInput[]): Set<string> {
  const days = new Map<string, string[]>();
  for (const t of items)
    if (t.status === "done" && !t.started_date && t.completed_date && t.completed_date === t.created_date) (days.get(t.completed_date) ?? days.set(t.completed_date, []).get(t.completed_date))?.push(t.id);
  return new Set([...days.values()].filter((ids) => ids.length >= RULES.import_same_day).flat());
}

/**
 * When as much work as is open now is finished, for a project or one of its milestones (`items`), or why there is no date.
 * Work added later does not delay it, and it does not say that exactly these items are done by then. Nothing here has an
 * edge in time: finishes fade out exponentially and the days since the last one enter as a logarithm. More open work never
 * gives an earlier date (the fit held the coefficients to that sign).
 */
export function finishCurve(pr: Project, items: readonly TaskInput[] = pr.items): FinishCurve | { reason: NoFinishReason } {
  const a = pr.asOf;
  const { cal } = pr;
  const upTo = (s: string | null | undefined): number | null => {
    const k = s ? dayNum(s) : null;
    return k !== null && k <= a ? k : null;
  };
  const list = items.filter((t) => t.status === "done" || !t.created_date || dayNum(t.created_date) <= a);
  const bulk = addedFinished(list);
  const finished = (t: TaskInput): number | null => (t.status === "done" && !bulk.has(t.id) ? upTo(t.completed_date) : null);
  let done = 0;
  let started = false;
  let begun = Infinity;
  let firstAdded = Infinity;
  let cyc = 0;
  let ncyc = 0;
  const ages = new Map<number, number>();
  const days = new Map<number, number>();
  for (const t of [...list].sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0))) {
    const c = upTo(t.created_date);
    const s = upTo(t.started_date);
    const f = finished(t);
    if (c !== null) {
      once(days, c);
      firstAdded = Math.min(firstAdded, c);
    }
    begun = Math.min(begun, c ?? a, s ?? a, f ?? a);
    if (t.status !== "done") {
      if (START.has(t.status) || s !== null) started = true;
      continue;
    }
    done++;
    if (f === null) continue;
    once(ages, cal.between(f, a));
    if (s !== null && s <= f) {
      cyc += Math.log(Math.max(1, cal.between(s, f)));
      ncyc++;
    }
  }
  const open = list.length - done;
  if (open < 1 || list.length < RULES.min_tasks) return { reason: "too_few_tasks" };
  if (done === 0) return { reason: started ? "nothing_finished" : "nothing_started" };
  const age = cal.between(begun, a);
  const history = [...ages].sort((p, q) => q[0] - p[0]); // oldest finish day first
  const dated = history.reduce((s, [, n]) => s + n, 0);
  const quiet = history[history.length - 1]?.[0] ?? Infinity;
  // The share of finished items whose finish day is known: how much each model says.
  const w = dated / done;
  const undated = list.some((t) => bulk.has(t.id)) ? "added_finished" : "no_finish_dates";
  if (2 * w < 1) {
    // Creation dates that mostly fall on the first day are the day of an import, not the age of the work.
    const imported = firstAdded === Infinity || 2 * (days.get(firstAdded) as number) > list.length;
    if (imported || age > RULES.counts_max_age) return { reason: undated };
  } else if (quiet >= RULES.quiet_days) return { reason: "no_recent_finish" };
  const counts = w < 1 ? predict(COUNTS, { load_all: Math.log1p((open * (age + 1)) / (done + 0.5)) }) : null;
  if (w === 0 && counts !== null) return { model: "counts", levels: COUNTS.quantiles, logs: counts.logs, beyond_training: counts.beyond, undated };
  // Working days the faded counts stand for, plus a prior: a pace read off a few days is held back.
  const span = (1 - faded(age + 1)) / (1 - faded(1)) + RULES.pace_prior_days;
  const vpace = (cyc + PACE.pace_shrink * PACE.pace_prior_log) / (ncyc + PACE.pace_shrink);
  // The earliest answer over the list as it stood after each finish day, later finishes counted as still open: the fitted
  // slopes alone can move the date later when one more task is finished on a large list (28.2.2).
  let own = { logs: WORK.quantiles.map(() => Infinity), beyond: false };
  let left = open + dated;
  let finishes = 0;
  let finishDays = 0;
  for (const [k, n] of history) {
    left -= n;
    finishes += n * faded(k);
    finishDays += faded(k);
    const load = Math.log1p((left * span) / (finishes + 0.5));
    const regular = Math.max(0, RULES.regular_shift + Math.log((finishDays + 0.5) / span));
    const then = predict(WORK, { load, regular, load_regular: load * regular, vpace, quiet: Math.log1p(k / RULES.quiet_days) });
    own = { logs: own.logs.map((v, x) => Math.min(v, then.logs[x] as number)), beyond: then.beyond };
  }
  const logs = counts === null ? own.logs : own.logs.map((v, i) => w * v + (1 - w) * (counts.logs[i] as number));
  return { model: 2 * w < 1 ? "counts" : "pace", levels: WORK.quantiles, logs, beyond_training: own.beyond || (counts?.beyond ?? false), undated: 2 * w < 1 ? undated : null };
}

/** Working days after as_of for a log value of a curve. */
export const curveDays = (log: number): number => Math.max(1, Math.ceil(Math.expm1(log) - EPS) + 1);

/** The log value at level p: linear between the curve's levels, from 0 below the first; beyond the last (P85) an exponential tail that no test covers. */
export function curveAt(c: Pick<FinishCurve, "levels" | "logs">, p: number): number {
  const { levels: L, logs: V } = c;
  const n = L.length;
  if (p <= (L[0] as number)) return ((V[0] as number) * p) / (L[0] as number);
  for (let j = 1; j < n; j++) {
    const b = L[j] as number;
    if (p > b) continue;
    if (p === b) return V[j] as number;
    const a = L[j - 1] as number;
    return (V[j - 1] as number) + ((p - a) / (b - a)) * ((V[j] as number) - (V[j - 1] as number));
  }
  return (V[n - 1] as number) + RULES.tail_slope * Math.log((1 - (L[n - 1] as number)) / (1 - p));
}

/** The curve as `runs` equally likely durations, ascending; -1 beyond the horizon. No random draws. */
export function curveRuns(c: Pick<FinishCurve, "levels" | "logs">, runs: number, horizon: number): Int32Array {
  const out = new Int32Array(runs);
  for (let i = 0; i < runs; i++) {
    const k = curveDays(curveAt(c, i + 1 === runs ? 1 - 0.5 / runs : (i + 1) / runs));
    out[i] = k > horizon ? -1 : k;
  }
  return out;
}
