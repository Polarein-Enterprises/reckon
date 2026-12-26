/**
 * Task- and project-level forecasting additions (MATH_SPEC.md section 19): per-task chance of finishing by the due
 * date (Kaplan-Meier with Greenwood interval), ageing work in progress, per-milestone Monte Carlo, throughput
 * predictability. Exact rationals; the milestone simulation consumes the project's own sfc32 stream in the draw order
 * of 7.2, so every duration equals the Python reference.
 */
import { dayNum, isoDate, type DayNum } from "./calendar";
import { P50, P85, P95 } from "./cycle-time";
import { cmpStr, unitsOf, sizeClass } from "./effort";
import { BEYOND_HORIZON, correctDurations, mcEligibility } from "./forecast/montecarlo";
import { type DurationMode, Project } from "./project";
import {
  Rational,
  chanceDisplay,
  fmt2,
  quantileType1,
  roundHalfEven,
  sqrtFloor,
  type ProbabilityDisplay,
} from "./rational";
import { Sfc32, mcSeed } from "./rng";
import { LearnedWorkspace } from "./learned";
import { type InputsNote, aiNote, durationAnswer } from "./learned/masked";
import { type FinishCurve, type NoFinishReason, chanceWithin, curveAt, curveDays, finishCurve } from "./learned/stages";
import { classifyChance } from "./health";
import { history } from "./throughput";
import type { HealthLevel, MilestoneInput, ProjectInput, TaskInput } from "./types";

export const LOOKBACK_DAYS = 180;
/** Completions of the size class needed for a survival curve (19.1). */
export const KM_MIN_COMPLETED = 10;
/** Completions that took longer than the task's age (19.1). */
export const KM_MIN_LONGER = 3;
/** Completions of the size class needed for P50 / P85 (19.2). */
export const AGEING_MIN_COMPLETED = 5;
/** 27.2.4: the workspace's latest finished work items checked by the track-record switch. */
export const TRACK_WINDOW = 20;
/** 27.2.4: checked items needed before the size-class sample can take over from the learned model. */
export const TRACK_MIN = 10;
const Z95 = Rational.of(49, 25);
/** Default conformal factor for milestone forecasts (19.3), from the task-level backtest. */
export const MILESTONE_FACTOR = Rational.of(19, 10);
/** Chance bands for task due dates (19.1): unlikely below 3/10, likely from 7/10. */
export const CHANCE_BANDS = [Rational.of(3, 10), Rational.of(7, 10)] as const;
export const PRED_MIN_WEEKS = 4;
/** CV below: stable; at or above PRED_ERRATIC: erratic (19.4, thresholds from the backtest). */
export const PRED_STABLE = Rational.of(1, 2);
export const PRED_ERRATIC = Rational.of(1);

// ------------------------------------------------------------------ samples per size class

export interface TaskRiskInput {
  schema?: "reckon.task_risk.v1";
  /** The project whose open tasks are assessed; must be one of `projects`. */
  project_id: string;
  /** reckon.project.v1 inputs: the project and the workspace's other projects (fallback pool). */
  projects: ProjectInput[];
}

interface ClassSample {
  done: number[];
  open: number[];
}

function parseProjects(inp: TaskRiskInput): { target: Project; all: Project[] } {
  const all = inp.projects.map((p) => new Project(p));
  const ids = new Set(all.map((p) => p.id));
  if (ids.size !== all.length) throw new RangeError("duplicate project id");
  const target = all.find((p) => p.id === inp.project_id);
  if (!target) throw new RangeError("project_id is not among the projects");
  return { target, all };
}

/**
 * Per size class: cycle times of work items finished in the 180 calendar days up to as_of (events) and ages of open,
 * started work items (censored).
 */
export function classSamples(pr: Project): Map<string, ClassSample> {
  const units = unitsOf(pr);
  const out = new Map<string, ClassSample>();
  const lo = pr.asOf - LOOKBACK_DAYS;
  const get = (cls: string): ClassSample => {
    let s = out.get(cls);
    if (!s) {
      s = { done: [], open: [] };
      out.set(cls, s);
    }
    return s;
  };
  for (const t of pr.items) {
    if (!t.started_date) continue;
    const cls = sizeClass(units[t.id] as number);
    const s = dayNum(t.started_date);
    if (t.status === "done") {
      if (!t.completed_date) continue;
      const cd = dayNum(t.completed_date);
      if (cd < lo || cd > pr.asOf) continue;
      get(cls).done.push(Math.max(1, pr.cal.index(s, cd)));
    } else {
      const age = pr.cal.index(s, pr.asOf);
      if (age >= 1) get(cls).open.push(age);
    }
  }
  return out;
}

type PoolSource = "project" | "workspace";

function pool(
  target: Project,
  all: readonly Project[],
  cls: string,
  minimum: number,
  cache: Map<string, Map<string, ClassSample>>,
): { source: PoolSource | null; sample: ClassSample | null } {
  for (const p of all) if (!cache.has(p.id)) cache.set(p.id, classSamples(p));
  const own = (cache.get(target.id) as Map<string, ClassSample>).get(cls) ?? { done: [], open: [] };
  if (own.done.length >= minimum) return { source: "project", sample: own };
  const done: number[] = [];
  const open: number[] = [];
  for (const p of [...all].sort((a, b) => cmpStr(a.id, b.id))) {
    const c = (cache.get(p.id) as Map<string, ClassSample>).get(cls);
    if (c) {
      done.push(...c.done);
      open.push(...c.open);
    }
  }
  if (done.length >= minimum) return { source: "workspace", sample: { done, open } };
  return { source: null, sample: null };
}

// ------------------------------------------------------------------ 19.1 chance of finishing by the due date

/**
 * Kaplan-Meier: P(T <= age + horizon | T > age), its Greenwood variance, and the number of completions longer than
 * age. At an event time t the risk set is every observation with time >= t (censored ones at t included).
 */
export function kmConditional(sample: ClassSample, age: number, horizon: number): { p: Rational; v: Rational; longer: number } {
  const times = [...new Set(sample.done.filter((x) => x > age && x <= age + horizon))].sort((a, b) => a - b);
  let cond = Rational.ONE;
  let gsum = Rational.ZERO;
  for (const tj of times) {
    let nj = 0;
    for (const x of sample.done) if (x >= tj) nj++;
    for (const x of sample.open) if (x >= tj) nj++;
    let dj = 0;
    for (const x of sample.done) if (x === tj) dj++;
    cond = cond.mul(Rational.ONE.sub(Rational.of(dj, nj)));
    if (nj > dj) gsum = gsum.add(Rational.of(dj, nj * (nj - dj)));
  }
  let longer = 0;
  for (const x of sample.done) if (x > age) longer++;
  return { p: Rational.ONE.sub(cond), v: cond.mul(cond).mul(gsum), longer };
}

/** The value for `key`, computed the first time it is asked for. */
function once<K, V>(m: Map<K, V>, key: K, make: () => V): V {
  let v = m.get(key);
  if (v === undefined) m.set(key, (v = make()));
  return v;
}

const bandOf = (p: Rational): "unlikely" | "toss_up" | "likely" => (p.lt(CHANCE_BANDS[0]) ? "unlikely" : p.lt(CHANCE_BANDS[1]) ? "toss_up" : "likely");

export type TaskChanceStatus =
  | "estimated"
  | "no_due_date"
  | "overdue"
  | "due_now"
  | "not_enough_history"
  | "older_than_history";

export interface TaskChanceRow {
  task_id: string;
  size_class: string;
  age_days: number;
  due_date: string | null;
  remaining_days: number | null;
  /** 28.1: "learned" = the trained duration model; the sample counts and the interval are then null. */
  source: PoolSource | "learned" | null;
  completed_in_sample: number | null;
  open_in_sample: number | null;
  longer_than_age: number | null;
  chance: ProbabilityDisplay | null;
  /** unlikely (< 3/10), toss_up (< 7/10), likely: the display leads with this (19.1). */
  band: "unlikely" | "toss_up" | "likely" | null;
  interval: { lo: string; hi: string; lo_display: number; hi_display: number } | null;
  status: TaskChanceStatus;
}

export interface TaskChanceResult {
  schema: "reckon.task_chance_result.v1";
  project_id: string;
  as_of: string;
  tasks: TaskChanceRow[];
}

/**
 * For each open, started work item: chance of finishing by its due date. 28.1: from the trained duration model, unless
 * the team's own history has proved much closer (27.2.4) and can answer; with `prediction: "classic"`, always 19.1.
 */
export function taskChance(inp: TaskRiskInput): TaskChanceResult {
  const { target: pr, all } = parseProjects(inp);
  const cache = new Map<string, Map<string, ClassSample>>();
  const units = unitsOf(pr);
  const ws = pr.settings.mc.prediction === "ml" ? new LearnedWorkspace(all) : null;
  const mode = pr.settings.mc.duration_model;
  let own: boolean | null = null;
  const pools = new Map<string, ReturnType<typeof pool>>();
  const kms = new Map<string, ReturnType<typeof kmConditional>>();
  const rows: TaskChanceRow[] = [];
  for (const t of [...pr.items].sort((a, b) => cmpStr(a.id, b.id))) {
    if (t.status === "done" || !t.started_date) continue;
    const cls = sizeClass(units[t.id] as number);
    const age = pr.cal.index(dayNum(t.started_date), pr.asOf);
    const due: DayNum | null = t.due_date ? dayNum(t.due_date) : null;
    const asks = due !== null && due > pr.asOf && pr.cal.between(pr.asOf, due) > 0;
    if (ws !== null && asks && own === null) own = trackRecord(all, ws, mode).switched;
    const { source, sample } = ws !== null && !own ? { source: null, sample: null } : once(pools, cls, () => pool(pr, all, cls, KM_MIN_COMPLETED, cache));
    const row: Omit<TaskChanceRow, "status"> = {
      task_id: t.id,
      size_class: cls,
      age_days: age,
      due_date: due === null ? null : isoDate(due),
      remaining_days: null,
      source,
      completed_in_sample: sample === null ? null : sample.done.length,
      open_in_sample: sample === null ? null : sample.open.length,
      longer_than_age: null,
      chance: null,
      band: null,
      interval: null,
    };
    if (due === null) {
      rows.push({ ...row, status: "no_due_date" });
      continue;
    }
    if (due < pr.asOf) {
      rows.push({ ...row, status: "overdue" });
      continue;
    }
    const r = pr.cal.between(pr.asOf, due);
    row.remaining_days = r;
    if (r === 0) {
      rows.push({ ...row, status: "due_now" });
      continue;
    }
    const byModel = (): TaskChanceRow => {
      const { c, kind } = durationAnswer(pr, ws as LearnedWorkspace, t, mode);
      const p = Rational.of(chanceWithin(kind, c, age, r), 1000000);
      const none = { completed_in_sample: null, open_in_sample: null, longer_than_age: null, interval: null };
      return { ...row, ...none, source: "learned", status: "estimated", chance: chanceDisplay(p), band: bandOf(p) };
    };
    if (sample === null) {
      rows.push(ws !== null ? byModel() : { ...row, status: "not_enough_history" });
      continue;
    }
    const km = once(kms, `${cls}|${age}|${r}`, () => kmConditional(sample, age, r));
    row.longer_than_age = km.longer;
    if (km.longer < KM_MIN_LONGER) {
      rows.push(ws !== null ? byModel() : { ...row, status: "older_than_history" });
      continue;
    }
    const half = Z95.mul(sqrtFloor(km.v));
    const lo0 = km.p.sub(half);
    const hi0 = km.p.add(half);
    const lo = lo0.lt(0) ? Rational.ZERO : lo0;
    const hi = hi0.gt(1) ? Rational.ONE : hi0;
    rows.push({
      ...row,
      status: "estimated",
      chance: chanceDisplay(km.p),
      band: bandOf(km.p),
      interval: {
        lo: lo.toString(),
        hi: hi.toString(),
        lo_display: roundHalfEven(lo.mul(100)),
        hi_display: roundHalfEven(hi.mul(100)),
      },
    });
  }
  return { schema: "reckon.task_chance_result.v1", project_id: pr.id, as_of: pr.asOfIso, tasks: rows };
}

// ------------------------------------------------------------------ 19.2 ageing work in progress

export interface AgeingRow {
  task_id: string;
  status: string;
  size_class: string;
  age_days: number;
  source: PoolSource | "learned" | null;
  p50_days: number | null;
  p85_days: number | null;
  band: "below_p50" | "p50_to_p85" | "above_p85" | null;
  ageing: boolean;
  /** 27.2.5: only on tasks that carry `ai_inputs`. */
  inputs?: InputsNote;
}

export interface AgeingResult {
  schema: "reckon.ageing_result.v1";
  project_id: string;
  as_of: string;
  ageing_items: number;
  /** 27.2.4: null when the size-class sample is pinned (mc.correction "factor"). */
  track_record: TrackRecord | null;
  tasks: AgeingRow[];
}

export interface TrackRecord {
  /** Finished work items checked (at most TRACK_WINDOW). */
  tasks: number;
  /** Sum of |P50 - actual| working days over them: learned model, and size-class sample, each as on the item's start day. */
  learned_abs_error: number;
  history_abs_error: number;
  /** The size-class sample replaces the learned model for this workspace. */
  switched: boolean;
}

/**
 * 27.2.4 track-record switch. On the workspace's latest TRACK_WINDOW finished work items (by completion date, then
 * project id, then task id) for which both methods had an answer on the item's start day, the absolute P50 errors of
 * the learned model and of the size-class sample (19.2 as it stood on the morning of the start day: own project with 5
 * completions of the class in the 180 days before, else the workspace pool). The sample takes over when at least
 * TRACK_MIN items were checked and its total error is at most half the learned model's. The learned P50 is the one the
 * engine would have shown for the item, with its `ai_inputs` if it has usable ones and `duration` lets them in (27.2.5-6).
 */
export function trackRecord(all: readonly Project[], ws: LearnedWorkspace, duration: DurationMode | boolean = "standard"): TrackRecord {
  const mode: DurationMode = typeof duration === "string" ? duration : duration ? "masked" : "standard";
  // Per project and class: completion days (ascending) and cycle times, for "finished in [day - 180, day)".
  const byProject = new Map<string, Map<string, { cd: number[]; ct: number[] }>>();
  const done: { cd: DayNum; p: Project; t: TaskInput; cls: string }[] = [];
  for (const p of all) {
    const units = unitsOf(p);
    const m = new Map<string, { cd: number[]; ct: number[]; pairs: [number, number][] }>();
    for (const t of p.items) {
      if (t.status !== "done" || !t.started_date || !t.completed_date) continue;
      const cls = sizeClass(units[t.id] as number);
      const cd = dayNum(t.completed_date);
      let e = m.get(cls);
      if (!e) {
        e = { cd: [], ct: [], pairs: [] };
        m.set(cls, e);
      }
      e.pairs.push([cd, Math.max(1, p.cal.index(dayNum(t.started_date), cd))]);
      done.push({ cd, p, t, cls });
    }
    const out = new Map<string, { cd: number[]; ct: number[] }>();
    for (const [cls, e] of m) {
      e.pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      out.set(cls, { cd: e.pairs.map((x) => x[0]), ct: e.pairs.map((x) => x[1]) });
    }
    byProject.set(p.id, out);
  }
  const lower = (a: readonly number[], x: number): number => {
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((a[mid] as number) < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const slice = (pid: string, cls: string, day: number): number[] => {
    const e = byProject.get(pid)?.get(cls);
    if (!e) return [];
    return e.ct.slice(lower(e.cd, day - LOOKBACK_DAYS), lower(e.cd, day));
  };
  const sorted = [...all].sort((a, b) => cmpStr(a.id, b.id));
  done.sort((a, b) => a.cd - b.cd || cmpStr(a.p.id, b.p.id) || cmpStr(a.t.id, b.t.id));
  let n = 0;
  let el = 0;
  let ee = 0;
  for (let i = done.length - 1; i >= 0 && n < TRACK_WINDOW; i--) {
    const { cd, p, t, cls } = done[i] as (typeof done)[number];
    const s = dayNum(t.started_date as string);
    let sample = slice(p.id, cls, s);
    if (sample.length < AGEING_MIN_COMPLETED) {
      sample = [];
      for (const q of sorted) sample.push(...slice(q.id, cls, s));
      if (sample.length < AGEING_MIN_COMPLETED) continue;
    }
    const y = Math.max(1, p.cal.index(s, cd));
    const e50 = quantileType1(sample.sort((a, b) => a - b), P50);
    const l50 = durationAnswer(p, ws, t, mode).p50;
    n++;
    el += Math.abs(l50 - y);
    ee += Math.abs(e50 - y);
  }
  return { tasks: n, learned_abs_error: el, history_abs_error: ee, switched: n >= TRACK_MIN && 2 * ee <= el };
}

/** Open, started work items against P50 / P85 of finished items of the same size class; flagged above P85 (19.2). */
export function ageingWip(inp: TaskRiskInput): AgeingResult {
  const { target: pr, all } = parseProjects(inp);
  const cache = new Map<string, Map<string, ClassSample>>();
  const units = unitsOf(pr);
  const useModel = pr.settings.mc.correction === "learned";
  const ws = useModel ? new LearnedWorkspace(all) : null;
  const mode = pr.settings.mc.duration_model;
  const record = useModel ? trackRecord(all, ws as LearnedWorkspace, mode) : null;
  const own = record !== null && record.switched;
  const pools = new Map<string, ReturnType<typeof pool>>();
  const typical = new Map<string, { p50: number; p85: number }>();
  const rows: AgeingRow[] = [];
  for (const t of [...pr.items].sort((a, b) => cmpStr(a.id, b.id))) {
    if (t.status === "done" || !t.started_date) continue;
    const cls = sizeClass(units[t.id] as number);
    const age = pr.cal.index(dayNum(t.started_date), pr.asOf);
    const { source, sample } = own || !useModel ? once(pools, cls, () => pool(pr, all, cls, AGEING_MIN_COMPLETED, cache)) : { source: null, sample: null };
    if (useModel && sample === null) {
      // 27.2: the learned duration model replaces the size-class sample (unless the workspace's track record says
      // otherwise, 27.2.4).
      const { p50, p85, note } = durationAnswer(pr, ws as LearnedWorkspace, t, mode);
      const band = age > p85 ? "above_p85" : age > p50 ? "p50_to_p85" : "below_p50";
      rows.push({ task_id: t.id, status: t.status, size_class: cls, age_days: age, source: "learned", p50_days: p50, p85_days: p85, band, ageing: band === "above_p85", ...(note ? { inputs: note } : {}) });
      continue;
    }
    // 27.2.5: a task that carries ai_inputs always says what became of them.
    const raw = t.ai_inputs ?? null;
    const extra = raw === null ? {} : { inputs: aiNote(raw, null, own ? "own_history_used" : "learned_off") };
    if (sample === null) {
      rows.push({ task_id: t.id, status: t.status, size_class: cls, age_days: age, source: null, p50_days: null, p85_days: null, band: null, ageing: false, ...extra });
      continue;
    }
    const { p50, p85 } = once(typical, cls, () => {
      const cts = [...sample.done].sort((a, b) => a - b);
      return { p50: quantileType1(cts, P50), p85: quantileType1(cts, P85) };
    });
    const band = age > p85 ? "above_p85" : age > p50 ? "p50_to_p85" : "below_p50";
    rows.push({ task_id: t.id, status: t.status, size_class: cls, age_days: age, source, p50_days: p50, p85_days: p85, band, ageing: band === "above_p85", ...extra });
  }
  let ageing = 0;
  for (const r of rows) if (r.ageing) ageing++;
  return { schema: "reckon.ageing_result.v1", project_id: pr.id, as_of: pr.asOfIso, ageing_items: ageing, track_record: record, tasks: rows };
}

// ------------------------------------------------------------------ 19.3 per-milestone forecasts

/**
 * The project simulation of 7.2 (same seed, same draws, same stopping rule) that also records, per run, the first day
 * cumulative completed points reach each threshold. Added scope (when sampled) goes after every milestone.
 * Returns one Int32Array per threshold (BEYOND_HORIZON when not reached) and the project durations.
 */
export function simulateMilestones(p: {
  remainingC: number;
  doneC: readonly number[];
  addedRecentC?: readonly number[] | null;
  runs: number;
  horizon: number;
  seed: string;
  thresholds: readonly number[];
}): { milestones: Int32Array[]; project: Int32Array } {
  const rng = new Sfc32(p.seed);
  const w = p.doneC.length;
  if (w === 0) throw new RangeError("empty throughput window");
  const pool = Int32Array.from(p.doneC);
  const recent = p.addedRecentC && p.addedRecentC.length > 0 ? Int32Array.from(p.addedRecentC) : null;
  const nr = recent ? recent.length : 0;
  const kn = p.thresholds.length;
  const th = Float64Array.from(p.thresholds);
  const out = Array.from({ length: kn }, () => new Int32Array(p.runs).fill(BEYOND_HORIZON));
  const proj = new Int32Array(p.runs);
  for (let run = 0; run < p.runs; run++) {
    let r = p.remainingC;
    let cum = 0;
    let day = 0;
    let k = 0;
    let res = BEYOND_HORIZON;
    for (;;) {
      day += 1;
      const x = pool[rng.index(w)] as number;
      r -= x;
      cum += x;
      if (recent) r += recent[rng.index(nr)] as number;
      while (k < kn && cum >= (th[k] as number)) {
        (out[k] as Int32Array)[run] = day;
        k++;
      }
      if (r <= 0) {
        res = day;
        break;
      }
      if (day >= p.horizon) break;
    }
    proj[run] = res;
  }
  return { milestones: out, project: proj };
}

export function stragglerSeed(projectId: string, asOfIso: string): string {
  return `${projectId}|${asOfIso}|mc-stragglers`;
}

/**
 * A milestone cannot finish before its slowest started task (19.3). Per run and milestone (in order), each open
 * started work item of the milestone (by id) draws a cycle time from the project's completions of its size class
 * longer than its age (ascending; index from the straggler stream); remaining = draw - age. A task older than every
 * completion of its class sets no bound (no draw). Duration = max(throughput day, slowest remaining); beyond-horizon runs stay beyond. Modifies `durs`.
 */
export function stragglerBound(pr: Project, milestoneIds: readonly string[], durs: Int32Array[], runs: number): void {
  const units = unitsOf(pr);
  const samples = classSamples(pr);
  const items = [...pr.items].sort((a, b) => cmpStr(a.id, b.id));
  const perMs: { age: number; longer: number[] }[][] = milestoneIds.map((mid) => {
    const out: { age: number; longer: number[] }[] = [];
    for (const t of items) {
      if (t.status === "done" || !t.started_date || t.milestone_id !== mid) continue;
      const age = pr.cal.index(dayNum(t.started_date), pr.asOf);
      const done = samples.get(sizeClass(units[t.id] as number))?.done ?? [];
      out.push({ age, longer: done.filter((x) => x > age).sort((a, b) => a - b) });
    }
    return out;
  });
  if (perMs.every((x) => x.length === 0)) return;
  const rng = new Sfc32(stragglerSeed(pr.id, pr.asOfIso));
  for (let run = 0; run < runs; run++) {
    for (let k = 0; k < perMs.length; k++) {
      let tail = 0;
      for (const it of perMs[k] as { age: number; longer: number[] }[]) {
        const rem = it.longer.length > 0 ? (it.longer[rng.index(it.longer.length)] as number) - it.age : 0;
        if (rem > tail) tail = rem;
      }
      const arr = durs[k] as Int32Array;
      const x = arr[run] as number;
      if (x !== BEYOND_HORIZON && tail > x) arr[run] = tail;
    }
  }
}

/** Due date ascending (no due date last), then `order` (missing last), then id. */
export function milestoneOrder(ms: readonly MilestoneInput[]): MilestoneInput[] {
  const big = 1e9;
  return [...ms].sort((a, b) => {
    const an = a.due_date === null || a.due_date === undefined;
    const bn = b.due_date === null || b.due_date === undefined;
    if (an !== bn) return an ? 1 : -1;
    const c = cmpStr(a.due_date ?? "", b.due_date ?? "");
    if (c !== 0) return c;
    const ao = a.order ?? big;
    const bo = b.order ?? big;
    if (ao !== bo) return ao < bo ? -1 : 1;
    return cmpStr(a.id, b.id);
  });
}

export interface MilestoneForecastRow {
  milestone_id: string;
  name: string | null;
  due_date: string | null;
  position: number;
  remaining_c: number;
  cumulative_c: number;
  /** No dates (28.3): "not_started" when nothing in it has started, else "no_forecast"; `reason` says why. */
  status: "forecast" | "no_open_work" | "not_started" | "no_forecast";
  reason: NoFinishReason | null;
  /** 28.3: the trained model behind the dates; null without dates, and with prediction "classic" (19.3). */
  model: FinishCurve["model"] | null;
  unfinished_runs: number | null;
  p50_days: number | null;
  p50_date: string | null;
  p85_days: number | null;
  p85_date: string | null;
  p95_days: number | null;
  p95_date: string | null;
  p85_days_raw: number | null;
  target_days: number | null;
  /** P85 later than the milestone's date (beyond the horizon counts as later); null without a date. */
  p85_after_due: boolean | null;
  /** 28.3: the health rule of 9.2 for this milestone and its own date; null without either, and with prediction "classic". */
  level: HealthLevel | null;
}

export interface MilestoneForecastResult {
  schema: "reckon.milestone_forecast_result.v1";
  project_id: string;
  as_of: string;
  order_rule: "due_date";
  available: boolean;
  reason: string | null;
  runs?: number;
  seed?: string;
  straggler_seed?: string;
  calibration_factor?: string;
  scope_sampling?: boolean;
  remaining_c?: number;
  unassigned_remaining_c?: number;
  milestones: MilestoneForecastRow[];
}

const INF = 1_000_000_000;

function sortedWithInf(xs: Int32Array): Int32Array {
  const s = new Int32Array(xs.length);
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] as number;
    s[i] = x === BEYOND_HORIZON ? INF : x;
  }
  s.sort();
  return s;
}

/**
 * Monte Carlo P50/P85/P95 and chance by due date per milestone; milestones done in sequence by due date, sharing the
 * project's throughput (19.3).
 */
export function milestoneForecast(inp: ProjectInput): MilestoneForecastResult {
  const pr = new Project(inp);
  const base = {
    schema: "reckon.milestone_forecast_result.v1" as const,
    project_id: pr.id,
    as_of: pr.asOfIso,
    order_rule: "due_date" as const,
  };
  if (pr.milestones.length === 0) return { ...base, available: false, reason: "no_milestones", milestones: [] };
  if (pr.items.length === 0) return { ...base, available: false, reason: "no_tasks", milestones: [] };
  if (pr.allDone()) return { ...base, available: false, reason: "done", milestones: [] };
  const h = history(pr);
  let doneItems = 0;
  for (const t of pr.items) if (t.status === "done") doneItems++;
  const el = mcEligibility(pr, h, doneItems);
  // 28.3: each milestone's own items through the trained finish models, and nothing else.
  const curves = new Map<string, FinishCurve>();
  const why = new Map<string, NoFinishReason>();
  const ml = pr.settings.mc.prediction === "ml";
  if (ml) {
    const own = new Map<string, TaskInput[]>(pr.milestones.map((m) => [m.id, []]));
    for (const t of pr.items) if (t.milestone_id) own.get(t.milestone_id)?.push(t);
    for (const [id, items] of own) {
      const c = finishCurve(pr, items);
      if ("reason" in c) why.set(id, c.reason);
      else curves.set(id, c);
    }
  }
  if (!ml && !el.ok) return { ...base, available: false, reason: el.reason, milestones: [] };
  const s = pr.settings.mc;
  const mf = inp.settings?.mc?.milestone_factor;
  const factor = mf === undefined || mf === null ? MILESTONE_FACTOR : Rational.from(mf);
  const recent = s.scope_mode === "recent" ? h.addedC.slice(-s.scope_recent_days) : [];
  let recentSum = 0;
  for (const x of recent) recentSum += x;
  const useScope = recentSum > 0;
  const ordered = milestoneOrder(pr.milestones);
  const rem = new Map<string, number>();
  for (const m of ordered) rem.set(m.id, 0);
  let unassigned = 0;
  let total = 0;
  for (const t of pr.items) {
    if (t.status === "done") continue;
    const pts = pr.pts(t);
    total += pts;
    const mid = t.milestone_id ?? null;
    if (mid !== null && rem.has(mid)) rem.set(mid, (rem.get(mid) as number) + pts);
    else unassigned += pts;
  }
  const thresholds: number[] = [];
  const simulated = !ml && ordered.some((m) => (rem.get(m.id) as number) > 0);
  const which = new Map<number, number>();
  let cum = 0;
  ordered.forEach((m, i) => {
    const r = rem.get(m.id) as number;
    cum += r;
    if (r > 0 && simulated) {
      which.set(i, thresholds.length);
      thresholds.push(cum);
    }
  });
  const seed = mcSeed(pr.id, pr.asOfIso);
  const sim = !simulated ? { milestones: [] } : simulateMilestones({
    remainingC: total,
    doneC: h.doneC,
    addedRecentC: useScope ? recent : null,
    runs: s.runs,
    horizon: s.horizon,
    seed,
    thresholds,
  });
  const msIds: string[] = [];
  ordered.forEach((m, i) => {
    if (which.has(i)) msIds.push(m.id);
  });
  stragglerBound(pr, msIds, sim.milestones, s.runs);
  if (factor.lt(1)) throw new RangeError("milestone_factor must be >= 1");
  const rows: MilestoneForecastRow[] = [];
  cum = 0;
  ordered.forEach((m, i) => {
    const r = rem.get(m.id) as number;
    cum += r;
    const due = m.due_date ? dayNum(m.due_date) : null;
    const row = {
      milestone_id: m.id,
      name: m.name ?? null,
      due_date: due === null ? null : isoDate(due),
      position: i + 1,
      remaining_c: r,
      cumulative_c: cum,
    };
    if (r === 0) {
      rows.push({
        ...row,
        status: "no_open_work",
        reason: null,
        model: null,
        unfinished_runs: null,
        p50_days: null,
        p50_date: null,
        p85_days: null,
        p85_date: null,
        p95_days: null,
        p95_date: null,
        p85_days_raw: null,
        target_days: null,
        p85_after_due: null,
        level: null,
      });
      return;
    }
    const curve = curves.get(m.id);
    const blank = { p50_days: null, p50_date: null, p85_days: null, p85_date: null, p95_days: null, p95_date: null, p85_days_raw: null };
    if (curve !== undefined || !which.has(i)) {
      const at = (p: number): number | null => {
        const k = curve === undefined ? INF : curveDays(curveAt(curve, p));
        return k > s.horizon ? null : k;
      };
      const on = (k: number | null): string | null => (k === null ? null : isoDate(pr.cal.add(pr.asOf, k)));
      const [a, b, c] = [at(0.5), at(0.85), at(0.95)];
      const kt = due === null ? null : pr.cal.between(pr.asOf, due);
      rows.push({
        ...row,
        ...blank,
        ...(curve === undefined ? {} : { p50_days: a, p50_date: on(a), p85_days: b, p85_date: on(b), p95_days: c, p95_date: on(c) }),
        status: curve !== undefined ? "forecast" : why.get(m.id) === "nothing_started" ? "not_started" : "no_forecast",
        reason: why.get(m.id) ?? null,
        model: curve?.model ?? null,
        unfinished_runs: null,
        target_days: kt,
        p85_after_due: curve === undefined || kt === null ? null : b === null || b > kt,
        level: curve === undefined || kt === null ? null : classifyChance((a ?? s.horizon + 1) - kt, (at(0.7) ?? s.horizon + 1) - kt),
      });
      return;
    }
    const raw = sim.milestones[which.get(i) as number] as Int32Array;
    const cor = correctDurations(raw, factor);
    const srt = sortedWithInf(cor);
    const srtRaw = sortedWithInf(raw);
    let unfinished = 0;
    for (let j = 0; j < raw.length; j++) if (raw[j] === BEYOND_HORIZON) unfinished++;
    const q = (sorted: Int32Array, p: Rational): number | null => {
      const v = quantileType1(sorted, p);
      return v === INF ? null : v;
    };
    const dateOf = (k: number | null): string | null => (k === null ? null : isoDate(pr.cal.add(pr.asOf, k)));
    const p50 = q(srt, P50);
    const p85 = q(srt, P85);
    const p95 = q(srt, P95);
    // No chance by the milestone date: it was worse than a constant in the backtest (19.3).
    let targetDays: number | null = null;
    let after: boolean | null = null;
    if (due !== null) {
      targetDays = pr.cal.between(pr.asOf, due);
      after = p85 === null || p85 > targetDays;
    }
    rows.push({
      ...row,
      status: "forecast",
      reason: null,
      model: null,
      unfinished_runs: unfinished,
      p50_days: p50,
      p50_date: dateOf(p50),
      p85_days: p85,
      p85_date: dateOf(p85),
      p95_days: p95,
      p95_date: dateOf(p95),
      p85_days_raw: q(srtRaw, P85),
      target_days: targetDays,
      p85_after_due: after,
      level: null,
    });
  });
  return {
    ...base,
    available: true,
    reason: null,
    runs: s.runs,
    seed,
    straggler_seed: stragglerSeed(pr.id, pr.asOfIso),
    calibration_factor: factor.toString(),
    scope_sampling: useScope,
    remaining_c: total,
    unassigned_remaining_c: unassigned,
    milestones: rows,
  };
}

// ------------------------------------------------------------------ 19.4 throughput predictability

export interface PredictabilityResult {
  schema: "reckon.predictability_result.v1";
  project_id: string;
  as_of: string;
  window_days: number;
  week_days: number;
  weeks: number[];
  thresholds: { stable_below: string; erratic_from: string };
  available: boolean;
  reason: "not_enough_history" | "no_completions_in_window" | null;
  mean_c: string | null;
  cv_squared: string | null;
  cv_display: string | null;
  label: "stable" | "variable" | "erratic" | null;
}

/** Coefficient of variation of weekly completed points over the throughput window (19.4). */
export function throughputPredictability(inp: ProjectInput): PredictabilityResult {
  const pr = new Project(inp);
  const h = history(pr);
  const w = h.doneC.length;
  const per = pr.cal.workingDaysPerWeek;
  const k = Math.floor(w / per);
  const weeks: number[] = [];
  for (let j = k - 1; j >= 0; j--) {
    let sum = 0;
    for (let i = w - (j + 1) * per; i < w - j * per; i++) sum += h.doneC[i] as number;
    weeks.push(sum);
  }
  const base = {
    schema: "reckon.predictability_result.v1" as const,
    project_id: pr.id,
    as_of: pr.asOfIso,
    window_days: w,
    week_days: per,
    weeks,
    thresholds: { stable_below: PRED_STABLE.toString(), erratic_from: PRED_ERRATIC.toString() },
  };
  const none = { mean_c: null, cv_squared: null, cv_display: null, label: null };
  if (k < PRED_MIN_WEEKS) return { ...base, ...none, available: false, reason: "not_enough_history" };
  let total = 0;
  for (const x of weeks) total += x;
  const mean = Rational.of(total, k);
  if (mean.isZero()) return { ...base, ...none, available: false, reason: "no_completions_in_window" };
  let ss = Rational.ZERO;
  for (const x of weeks) {
    const dv = Rational.of(x).sub(mean);
    ss = ss.add(dv.mul(dv));
  }
  const cv2 = ss.div(k - 1).div(mean.mul(mean));
  const label = cv2.lt(PRED_STABLE.mul(PRED_STABLE)) ? "stable" : cv2.lt(PRED_ERRATIC.mul(PRED_ERRATIC)) ? "variable" : "erratic";
  return {
    ...base,
    available: true,
    reason: null,
    mean_c: mean.toString(),
    cv_squared: cv2.toString(),
    cv_display: fmt2(sqrtFloor(cv2)),
    label,
  };
}
