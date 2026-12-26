/**
 * Monte Carlo forecast on throughput (MATH_SPEC.md sections 7.2-7.6).
 *
 * Integer-only simulation driven by sfc32; the draw order is normative so every duration equals the Python reference.
 */
import { isoDate } from "../calendar";
import { P50, P85, P95 } from "../cycle-time";
import { Project } from "../project";
import { Rational, int, probabilityDisplay, quantileType1 } from "../rational";
import { Sfc32, mcSeed } from "../rng";
import type { History } from "../throughput";
import { finishFeatures, finishQuantiles, learnedMap } from "../learned";
import { type FinishCurve, curveAt, curveDays, curveRuns, finishCurve } from "../learned/stages";
import type { MonteCarloResult, Unavailable } from "../types";

/** Marker for a run that did not finish within the horizon. */
export const BEYOND_HORIZON = -1;
const INF = 1_000_000_000;

export interface SimulateParams {
  remainingC: number;
  /** Daily completed points over the window (the sampling pool). */
  doneC: readonly number[];
  /** Recent daily added scope, sampled only when non-empty with a positive sum. */
  addedRecentC?: readonly number[] | null;
  runs: number;
  horizon: number;
  seed: string;
}

/**
 * Raw durations in working days after as_of; `BEYOND_HORIZON` (-1) when a run did not finish.
 * Per simulated day: `r -= doneC[index(W)]`; then, only with scope sampling, `r += addedRecentC[index(len)]`.
 */
export function simulate(p: SimulateParams): Int32Array {
  const rng = new Sfc32(p.seed);
  const w = p.doneC.length;
  if (w === 0) throw new RangeError("empty throughput window");
  const pool = Int32Array.from(p.doneC);
  const recent = p.addedRecentC && p.addedRecentC.length > 0 ? Int32Array.from(p.addedRecentC) : null;
  const nr = recent ? recent.length : 0;
  const out = new Int32Array(p.runs);
  const { remainingC, horizon } = p;
  if (recent === null && horizon >= 1) {
    for (let run = 0; run < p.runs; run++) {
      const day = rng.daysToFinish(remainingC, pool, horizon);
      out[run] = day > horizon ? BEYOND_HORIZON : day;
    }
    return out;
  }
  for (let run = 0; run < p.runs; run++) {
    let r = remainingC;
    let day = 0;
    let res = BEYOND_HORIZON;
    for (;;) {
      day += 1;
      r -= pool[rng.index(w)] as number;
      if (recent) r += recent[rng.index(nr)] as number;
      if (r <= 0) {
        res = day;
        break;
      }
      if (day >= horizon) break;
    }
    out[run] = res;
  }
  return out;
}

/** Conformal correction (7.6): `ceil(f x raw)` per run; beyond-horizon stays beyond. */
export function correctDurations(raw: Int32Array, factor: Rational): Int32Array {
  const out = new Int32Array(raw.length);
  const fn = factor.n;
  const fd = factor.d;
  const small = fn > 0n && fn < 1n << 20n && fd < 1n << 20n;
  const n = Number(fn);
  const d = Number(fd);
  for (let i = 0; i < raw.length; i++) {
    const x = raw[i] as number;
    if (x === BEYOND_HORIZON) out[i] = BEYOND_HORIZON;
    else if (small) out[i] = Math.floor((n * x + d - 1) / d);
    else out[i] = int(factor.mul(x).ceil());
  }
  return out;
}

function sortedWithInf(xs: Int32Array): Int32Array {
  const s = new Int32Array(xs.length);
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] as number;
    s[i] = x === BEYOND_HORIZON ? INF : x;
  }
  s.sort();
  return s;
}

export type McReason = "history_too_short" | "not_enough_history" | "no_completions_in_window";

/** Section 7.1 availability rule (classic forecasts only). */
export function mcEligibility(pr: Project, h: History, doneItemsTotal: number): { ok: boolean; reason: McReason | "ok" } {
  const s = pr.settings.mc;
  if (h.historyDays < s.min_history_floor) return { ok: false, reason: "history_too_short" };
  if (!(doneItemsTotal >= s.min_done_items || h.historyDays >= s.min_history_days)) {
    return { ok: false, reason: "not_enough_history" };
  }
  let sum = 0;
  for (const x of h.doneC) sum += x;
  if (sum <= 0) return { ok: false, reason: "no_completions_in_window" };
  return { ok: true, reason: "ok" };
}

export function forecastMonteCarlo(
  pr: Project,
  h: History,
  remainingC: number,
  doneItemsTotal: number,
): MonteCarloResult | Unavailable {
  const el = mcEligibility(pr, h, doneItemsTotal);
  const s = pr.settings.mc;
  const ml = s.prediction === "ml";
  const { runs, horizon } = s;
  const factor = s.calibration_factor;
  const seed = mcSeed(pr.id, pr.asOfIso);
  let srtRaw: Int32Array | null = null;
  let useScope = false;
  let correction: "learned" | "factor" = "factor";
  let model: FinishCurve["model"] | null = null;
  let note: string | null = "setting";
  let learnedDays: number[] | null = null;
  let durs: Int32Array | null = null;
  let raw: Int32Array | null = null;
  // Simulated once, and only when something reads it: 27.1 maps the runs, the factor stretches them.
  const simulated = (): { raw: Int32Array; sorted: Int32Array } => {
    if (raw === null || srtRaw === null) {
      const recent = s.scope_mode === "recent" ? h.addedC.slice(-s.scope_recent_days) : [];
      let recentSum = 0;
      for (const x of recent) recentSum += x;
      useScope = recentSum > 0;
      raw = simulate({ remainingC, doneC: h.doneC, addedRecentC: useScope ? recent : null, runs, horizon, seed });
      srtRaw = sortedWithInf(raw);
    }
    return { raw, sorted: srtRaw };
  };
  // 28.2: the trained finish model, its runs read off its own quantiles. It answers alone: on real releases the
  // simulation, stretched or not, was right far less often than it claimed.
  let beyond = false;
  let p70: number | null = null;
  let undated: FinishCurve["undated"] = null;
  if (ml) {
    const curve = finishCurve(pr);
    if ("reason" in curve) return { available: false, reason: curve.reason };
    durs = curveRuns(curve, runs, horizon);
    learnedDays = [0.5, 0.85, 0.95].map((p) => curveDays(curveAt(curve, p)));
    correction = "learned";
    model = curve.model;
    note = null;
    beyond = curve.beyond_training;
    undated = curve.undated;
    const k = curveDays(curveAt(curve, 0.7));
    p70 = k > horizon ? null : k;
  }
  // Classic, correction (27.1): the learned finish-date model when it applies.
  if (!ml && el.ok && s.correction === "learned") {
    const f = finishFeatures(pr);
    if (f.x === null) note = f.reason;
    else {
      const sim = simulated();
      const anchors = [P50, P85, P95].map((p) => quantileType1(sim.sorted, p));
      if (anchors.includes(INF)) note = "learned_runs_unfinished";
      else {
        learnedDays = finishQuantiles(f.x);
        const g = learnedMap(anchors, learnedDays);
        durs = new Int32Array(runs);
        for (let i = 0; i < runs; i++) {
          const x = sim.raw[i] as number;
          // 27.1.3: a corrected run past the horizon is beyond the horizon, as a raw one is.
          const gx = x === BEYOND_HORIZON ? BEYOND_HORIZON : g(x);
          durs[i] = gx !== BEYOND_HORIZON && gx > horizon ? BEYOND_HORIZON : gx;
        }
        correction = "learned";
        model = "release";
        note = null;
      }
    }
  }
  if (durs === null) {
    if (!el.ok) return { available: false, reason: el.reason };
    durs = correctDurations(simulated().raw, factor); // the conformal factor of 7.6
  }
  const from = raw as Int32Array | null;
  const sortedRaw = from === null ? null : (srtRaw as unknown as Int32Array);
  const srt = sortedWithInf(durs);
  let unfinished = 0;
  const counted: Int32Array = from ?? durs;
  for (let i = 0; i < counted.length; i++) if (counted[i] === BEYOND_HORIZON) unfinished++;

  const q = (sorted: Int32Array, p: Rational): number | null => {
    const v = quantileType1(sorted, p);
    return v === INF ? null : v;
  };
  const dateOf = (k: number | null): string | null => (k === null ? null : isoDate(pr.cal.add(pr.asOf, k)));
  const p50 = q(srt, P50);
  const p85 = q(srt, P85);
  const p95 = q(srt, P95);

  let targetDays: number | null = null;
  let prob: MonteCarloResult["prob_by_target"] = null;
  if (pr.target !== null) {
    const kt = pr.cal.between(pr.asOf, pr.target);
    let hits = 0;
    if (kt > 0) for (let i = 0; i < srt.length; i++) if ((srt[i] as number) <= kt) hits++;
    targetDays = kt;
    // Trained dates: rounded down, so the text never says more than the health rule of 9.2, and none once the target has passed.
    const ml = s.prediction === "ml";
    prob = ml && pr.target < pr.asOf ? null : probabilityDisplay(hits, runs, ml);
  }

  const counts = new Map<number, number>();
  for (let i = 0; i < durs.length; i++) {
    const x = durs[i] as number;
    if (x !== BEYOND_HORIZON) counts.set(x, (counts.get(x) ?? 0) + 1);
  }
  const histogram = [...counts.entries()].sort((a, b) => a[0] - b[0]) as [number, number][];

  return {
    available: true,
    runs,
    seed,
    window_days: h.doneC.length,
    scope_mode: s.scope_mode,
    scope_sampling: useScope,
    horizon_days: horizon,
    calibration_factor: factor.toString(),
    correction,
    model,
    correction_note: note,
    learned_days: learnedDays,
    beyond_training: beyond,
    unfinished_runs: unfinished,
    p50_days_raw: sortedRaw === null ? null : q(sortedRaw, P50),
    p50_days: p50,
    p50_date: dateOf(p50),
    p70_days: p70,
    undated,
    p85_days_raw: sortedRaw === null ? null : q(sortedRaw, P85),
    p85_days: p85,
    p85_date: dateOf(p85),
    p95_days_raw: sortedRaw === null ? null : q(sortedRaw, P95),
    p95_days: p95,
    p95_date: dateOf(p95),
    target_days: targetDays,
    prob_by_target: prob,
    histogram,
  };
}
