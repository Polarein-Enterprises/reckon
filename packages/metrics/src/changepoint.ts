/**
 * Change points in daily throughput (MATH_SPEC.md section 19.5): optimal partitioning with PELT pruning (Killick,
 * Fearnhead and Eckley 2012) under a Poisson segment cost scaled by an over-dispersion factor (quasi-Poisson), with a
 * penalty per change point.
 *
 * Log-likelihoods need floats. To keep TypeScript and the Python reference bit-identical: the dispersion is an exact
 * rational rounded to a multiple of 2^-20, logarithms come from `lnDet` (only +, -, *, / in a fixed order, no
 * Math.log), and every sum is a plain left-to-right loop over integers or doubles.
 *
 * Output is a signal for the "risks and signals" panel ("throughput dropped around 3 Dec").
 */
import { Rational } from "./rational";

export const LN2 = 0.6931471805599453;
const SQRT2 = 1.4142135623730951;
/**
 * Penalty multiplier on ln(n) (2 ln n is the BIC penalty for one extra location + rate pair).
 * Checked by simulation on stationary Poisson series of 20, 40 and 60 days at 0.5-4 tasks/day:
 * false "drop" alarms stayed between 1.3% and 4.8% (factor 1.5 gave up to 10.8%, 2.5 lost power).
 */
export const PENALTY_FACTOR = 2;
export const MIN_SEGMENT = 5;
const DISPERSION_STEP = 1n << 20n;

/**
 * Natural logarithm with a fixed sequence of IEEE operations: x = m 2^e with m in [sqrt(1/2), sqrt(2)],
 * ln m = 2 atanh(s), s = (m - 1)/(m + 1), series to s^29. Relative error below 2e-16; bit-identical to math-ref.
 */
export function lnDet(x: number): number {
  if (!(x > 0) || x === Infinity) throw new RangeError("lnDet needs a finite positive number");
  let e = 0;
  let m = x;
  while (m >= 2) {
    m = m / 2;
    e += 1;
  }
  while (m < 1) {
    m = m * 2;
    e -= 1;
  }
  if (m > SQRT2) {
    m = m / 2;
    e += 1;
  }
  const s = (m - 1) / (m + 1);
  const s2 = s * s;
  let term = s;
  let acc = s;
  for (let k = 3; k <= 29; k += 2) {
    term = term * s2;
    acc = acc + term / k;
  }
  return 2 * acc + e * LN2;
}

export interface Segment {
  /** Index of the first day in the segment (inclusive). */
  start: number;
  /** Index after the last day (exclusive). */
  end: number;
  /** Mean count per day in the segment. */
  mean: number;
}

export interface ChangePointOptions {
  /** Minimum segment length in days. Default 5 (one working week). */
  minSegment?: number;
  /** Penalty per change point, in units of the scaled cost. Default: PENALTY_FACTOR * ln(max(2, n)). */
  penalty?: number;
  /** Over-dispersion factor; default estimated from the data (19.5). */
  dispersion?: number | Rational;
}

function checkCounts(counts: readonly number[]): void {
  for (const x of counts) {
    if (!Number.isSafeInteger(x) || x < 0) throw new RangeError("counts must be non-negative integers");
  }
}

/**
 * Over-dispersion phi = Var(first differences) / (2 mean), exact, clamped to [1, 10], rounded half to even to a
 * multiple of 2^-20. For i.i.d. Poisson counts Var(x[t] - x[t-1]) = 2 mean, so phi = 1; differencing makes it robust
 * to level shifts. Fewer than 3 counts or a zero mean: 1.
 */
export function dispersionExact(counts: readonly number[]): Rational {
  const n = counts.length;
  if (n < 3) return Rational.ONE;
  let total = 0;
  for (const x of counts) total += x;
  if (total <= 0) return Rational.ONE;
  const mean = Rational.of(total, n);
  let dsum = 0;
  for (let i = 1; i < n; i++) dsum += (counts[i] as number) - (counts[i - 1] as number);
  const dm = Rational.of(dsum, n - 1);
  let ss = Rational.ZERO;
  for (let i = 1; i < n; i++) {
    const dv = Rational.of((counts[i] as number) - (counts[i - 1] as number)).sub(dm);
    ss = ss.add(dv.mul(dv));
  }
  const v = ss.div(n - 2);
  let phi = v.div(mean.mul(2));
  if (phi.lt(1)) phi = Rational.ONE;
  if (phi.gt(10)) phi = Rational.of(10);
  return Rational.of(phi.mul(DISPERSION_STEP).roundHalfEven(), DISPERSION_STEP);
}

/** Over-dispersion factor as a number (see `dispersionExact`). */
export function estimateDispersion(counts: readonly number[]): number {
  checkCounts(counts);
  return dispersionExact(counts).toNumber();
}

/** -2 x Poisson log-likelihood at the segment MLE, dropping terms that cancel across segmentations. */
function segmentCost(sum: number, len: number): number {
  if (sum <= 0) return 0;
  return 2 * (sum - sum * lnDet(sum / len));
}

function defaultPenalty(n: number): number {
  return PENALTY_FACTOR * lnDet(Math.max(2, n));
}

function phiOf(counts: readonly number[], d: number | Rational | undefined): { exact: Rational; f: number } {
  if (d === undefined) {
    const exact = dispersionExact(counts);
    return { exact, f: exact.toNumber() };
  }
  if (d instanceof Rational) return { exact: d, f: d.toNumber() };
  return { exact: Number.isSafeInteger(d) ? Rational.of(d) : Rational.ONE, f: d };
}

/** Change points (indices where a new segment starts), in increasing order. */
export function detectChangePoints(counts: readonly number[], opts: ChangePointOptions = {}): number[] {
  checkCounts(counts);
  const n = counts.length;
  const m = Math.max(1, Math.trunc(opts.minSegment ?? MIN_SEGMENT));
  if (n < 2 * m) return [];
  const phi = phiOf(counts, opts.dispersion).f;
  const beta = opts.penalty ?? defaultPenalty(n);

  const prefix = new Array<number>(n + 1);
  prefix[0] = 0;
  for (let i = 0; i < n; i++) prefix[i + 1] = (prefix[i] as number) + (counts[i] as number);
  const cost = (a: number, b: number) => segmentCost((prefix[b] as number) - (prefix[a] as number), b - a) / phi;

  // F[t] = optimal cost of counts[0..t); last[t] = start of the final segment.
  const F = new Array<number>(n + 1).fill(Infinity);
  const last = new Array<number>(n + 1).fill(-1);
  F[0] = -beta;
  let candidates: number[] = [0];
  for (let t = m; t <= n; t++) {
    let best = Infinity;
    let arg = -1;
    for (const s of candidates) {
      if (t - s < m) continue;
      const v = (F[s] as number) + cost(s, t) + beta;
      if (v < best) {
        best = v;
        arg = s;
      }
    }
    F[t] = best;
    last[t] = arg;
    // PELT pruning: drop s that can never be optimal again (K = 0 for likelihood costs).
    const kept: number[] = [];
    for (const s of candidates) {
      if (t - s < m || (F[s] as number) + cost(s, t) <= (F[t] as number)) kept.push(s);
    }
    if (t + 1 - m >= m) kept.push(t + 1 - m);
    candidates = [...new Set(kept)].sort((a, b) => a - b);
  }

  const cps: number[] = [];
  let t = n;
  while (t > 0) {
    const s = last[t] as number;
    if (s <= 0) break;
    cps.push(s);
    t = s;
  }
  return cps.reverse();
}

export function segmentsFrom(counts: readonly number[], changePoints: readonly number[]): Segment[] {
  const bounds = [0, ...changePoints, counts.length];
  const out: Segment[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const a = bounds[i] as number;
    const b = bounds[i + 1] as number;
    let sum = 0;
    for (let j = a; j < b; j++) sum += counts[j] as number;
    out.push({ start: a, end: b, mean: b > a ? sum / (b - a) : 0 });
  }
  return out;
}

export interface ThroughputShift {
  /** Index of the first day at the new level. */
  index: number;
  before: Segment;
  after: Segment;
  /** after.mean / before.mean (Infinity when before.mean is 0). */
  ratio: number;
  direction: "drop" | "rise";
}

export interface ThroughputSignal {
  changePoints: number[];
  segments: Segment[];
  dispersion: number;
  penalty: number;
  /** The most recent change, if any. */
  lastShift: ThroughputShift | null;
}

/**
 * Detect level shifts in a daily throughput series (one value per working day, oldest first).
 * Needs at least 2 x minSegment days; returns no shift for shorter series.
 */
export function detectThroughputShift(counts: readonly number[], opts: ChangePointOptions = {}): ThroughputSignal {
  checkCounts(counts);
  const n = counts.length;
  const phi = phiOf(counts, opts.dispersion).f;
  const penalty = opts.penalty ?? defaultPenalty(n);
  const cps = detectChangePoints(counts, { ...opts, dispersion: phi, penalty });
  const segments = segmentsFrom(counts, cps);
  let lastShift: ThroughputShift | null = null;
  if (segments.length >= 2) {
    const before = segments[segments.length - 2] as Segment;
    const after = segments[segments.length - 1] as Segment;
    const ratio = before.mean > 0 ? after.mean / before.mean : Infinity;
    lastShift = { index: after.start, before, after, ratio, direction: after.mean < before.mean ? "drop" : "rise" };
  }
  return { changePoints: cps, segments, dispersion: phi, penalty, lastShift };
}

/**
 * Baseline used in the backtest: flag a drop when the mean of the last `recent` days is below
 * `factor` x the mean of the `history` days before them.
 */
export function naiveDropRule(counts: readonly number[], recent = 10, history = 30, factor = 0.7): boolean {
  if (counts.length < recent + 5) return false;
  const r = counts.slice(-recent);
  const h = counts.slice(Math.max(0, counts.length - recent - history), counts.length - recent);
  const hm = h.reduce((s, x) => s + x, 0) / h.length;
  const rm = r.reduce((s, x) => s + x, 0) / r.length;
  return hm > 0 && rm < factor * hm;
}

// ------------------------------------------------------------------ reckon.changepoint.v1

export interface ChangePointInput {
  schema?: "reckon.changepoint.v1";
  /** Daily counts (items or hundredths of points), one per working day, oldest first. Non-negative integers. */
  counts: number[];
  min_segment?: number;
  /** Penalty per change point; default 2 ln(max(2, n)). */
  penalty?: number | null;
  /** Fixed dispersion "n/d"; default estimated. */
  dispersion?: string | number | null;
}

export interface ChangePointResult {
  schema: "reckon.changepoint_result.v1";
  days: number;
  min_segment: number;
  dispersion: string;
  penalty: number;
  change_points: number[];
  segments: { start: number; end: number; mean: string }[];
  last_shift: { index: number; before_mean: string; after_mean: string; ratio: string | null; direction: "drop" | "rise" } | null;
}

/** `reckon.changepoint.v1` -> change points, segments with exact means and the latest shift (19.5). */
export function changePoints(inp: ChangePointInput): ChangePointResult {
  const counts = inp.counts;
  checkCounts(counts);
  const m = Math.trunc(inp.min_segment ?? MIN_SEGMENT);
  const phi = inp.dispersion === null || inp.dispersion === undefined ? dispersionExact(counts) : Rational.from(inp.dispersion);
  const beta = inp.penalty === null || inp.penalty === undefined ? defaultPenalty(counts.length) : inp.penalty;
  const cps = detectChangePoints(counts, { minSegment: m, penalty: beta, dispersion: phi });
  const bounds = [0, ...cps, counts.length];
  const segs: { start: number; end: number; mean: Rational }[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const a = bounds[i] as number;
    const b = bounds[i + 1] as number;
    let sum = 0;
    for (let j = a; j < b; j++) sum += counts[j] as number;
    segs.push({ start: a, end: b, mean: b > a ? Rational.of(sum, b - a) : Rational.ZERO });
  }
  let shift: ChangePointResult["last_shift"] = null;
  if (segs.length >= 2) {
    const before = segs[segs.length - 2] as (typeof segs)[number];
    const after = segs[segs.length - 1] as (typeof segs)[number];
    shift = {
      index: after.start,
      before_mean: before.mean.toString(),
      after_mean: after.mean.toString(),
      ratio: before.mean.gt(0) ? after.mean.div(before.mean).toString() : null,
      direction: after.mean.lt(before.mean) ? "drop" : "rise",
    };
  }
  return {
    schema: "reckon.changepoint_result.v1",
    days: counts.length,
    min_segment: m,
    dispersion: phi.toString(),
    penalty: beta,
    change_points: cps,
    segments: segs.map((s) => ({ start: s.start, end: s.end, mean: s.mean.toString() })),
    last_shift: shift,
  };
}
