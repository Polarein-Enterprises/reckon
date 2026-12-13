/**
 * Phase 2 leaderboard: beta-binomial shrinkage of the rate components (12.1), component percentiles, weighted score,
 * competition rank, eligibility (MATH_SPEC.md 12).
 */
import { cmpStr } from "./effort";
import { band, midRankPercentile, type Band } from "./percentile";
import { Rational, roundHalfEven } from "./rational";
import { COMPONENTS, DEFAULT_WEIGHTS, weightedScore, type Component, type Weights } from "./score";

export const RATE_COMPONENTS = ["delivery", "reliability", "quality"] as const;
export type RateComponent = (typeof RATE_COMPONENTS)[number];
/** Below this many people with a value the prior strength is not estimated (12.1). */
export const SHRINK_MIN_PEOPLE = 5;
/** Floor on the prior strength, in effort units: one median task (10.2). */
export const PRIOR_FLOOR_UNITS = Rational.of(3);

export interface UnitRate {
  /** Successes in hundredths of a unit (e.g. delivered_cu). */
  num_cu: number;
  /** Trials in hundredths of a unit (e.g. assigned_cu). */
  den_cu: number;
}

export interface LeaderboardInput {
  schema?: "reckon.leaderboard.v1";
  people: {
    id: string;
    tasks_counted: number;
    components: Partial<Record<Component, string | number | null>>;
    /** Unit sums behind the rate components (score result `units`): delivery = delivered/assigned, reliability =
     * on_time/due, quality = never_reopened/delivered. Needed for shrinkage. */
    rates?: Partial<Record<RateComponent, UnitRate | null>>;
  }[];
  weights?: Weights;
  min_tasks?: number;
  min_people?: number;
  /** Shrink the rate components toward the team rate before ranking (default true, 12.1). */
  shrinkage?: boolean;
}

export type PriorRule =
  | "moments"
  | "floor"
  | "floor_fewer_than_5_people"
  | "floor_no_variation"
  | "cap_no_excess_variance"
  | "cap_team_units";

export interface ShrinkageInfo {
  applied: boolean;
  reason: "disabled" | "no_values" | "rates_missing" | null;
  team_rate: string | null;
  prior_units: string | null;
  rule: PriorRule | null;
  people: number;
}

export interface LeaderboardRow {
  person_id: string;
  score: string;
  score_display: number;
  rank: number;
  score_percentile: string;
  band: Band;
  /** The values ranked: shrunk for delivery, reliability and quality when shrinkage applied, else raw. */
  component_values: Record<Component, string | null>;
  component_percentiles: Record<Component, string | null>;
}

export interface LeaderboardResult {
  schema: "reckon.leaderboard_result.v1";
  eligible: number;
  not_ranked: string[];
  visible: boolean;
  shrinkage: Record<RateComponent, ShrinkageInfo>;
  rows: LeaderboardRow[];
}

/**
 * Method-of-moments beta-binomial prior (12.1): team rate mu = sum x / sum n; intra-class correlation
 * rho = (S / (mu (1 - mu)) - (k - 1)) / (N - sum n^2 / N) with S = sum n (p - mu)^2; prior strength M = 1/rho - 1
 * capped at N (rho <= 0 gives the cap) and floored at 3 units. Fewer than 5 people or mu in {0, 1}: the floor.
 */
export function betaBinomialPrior(trials: readonly Rational[], successes: readonly Rational[]): { mu: Rational; m: Rational; rule: PriorRule } {
  const k = trials.length;
  let N = Rational.ZERO;
  let X = Rational.ZERO;
  for (let i = 0; i < k; i++) {
    N = N.add(trials[i] as Rational);
    X = X.add(successes[i] as Rational);
  }
  const mu = X.div(N);
  if (k < SHRINK_MIN_PEOPLE) return { mu, m: PRIOR_FLOOR_UNITS, rule: "floor_fewer_than_5_people" };
  if (mu.isZero() || mu.eq(1)) return { mu, m: PRIOR_FLOOR_UNITS, rule: "floor_no_variation" };
  let S = Rational.ZERO;
  let n2 = Rational.ZERO;
  for (let i = 0; i < k; i++) {
    const n = trials[i] as Rational;
    const dev = (successes[i] as Rational).div(n).sub(mu);
    S = S.add(n.mul(dev).mul(dev));
    n2 = n2.add(n.mul(n));
  }
  const denom = N.sub(n2.div(N));
  const rho = S.div(mu.mul(Rational.ONE.sub(mu))).sub(k - 1).div(denom);
  let m: Rational;
  let rule: PriorRule;
  if (rho.le(0)) {
    m = N;
    rule = "cap_no_excess_variance";
  } else {
    m = Rational.ONE.div(rho).sub(1);
    rule = "moments";
    if (m.gt(N)) {
      m = N;
      rule = "cap_team_units";
    }
  }
  if (m.lt(PRIOR_FLOOR_UNITS)) {
    m = PRIOR_FLOOR_UNITS;
    rule = "floor";
  }
  return { mu, m, rule };
}

export function leaderboard(inp: LeaderboardInput): LeaderboardResult {
  const weights = inp.weights ?? DEFAULT_WEIGHTS;
  const minTasks = Math.trunc(inp.min_tasks ?? 5);
  const minPeople = Math.trunc(inp.min_people ?? 5);
  const shrink = inp.shrinkage ?? true;
  const people = inp.people;
  const elig = people.filter((p) => Math.trunc(p.tasks_counted) >= minTasks);
  const used = new Map<string, Record<Component, Rational | null>>();
  for (const p of elig) {
    const row = {} as Record<Component, Rational | null>;
    for (const c of COMPONENTS) {
      const v = p.components[c];
      row[c] = v === null || v === undefined ? null : Rational.from(v);
    }
    used.set(p.id, row);
  }
  const shrinkOut = {} as Record<RateComponent, ShrinkageInfo>;
  for (const c of RATE_COMPONENTS) {
    const group = elig.filter((p) => p.components[c] !== null && p.components[c] !== undefined);
    const info: ShrinkageInfo = { applied: false, reason: null, team_rate: null, prior_units: null, rule: null, people: group.length };
    const rates = group.map((p) => p.rates?.[c] ?? null);
    if (!shrink) info.reason = "disabled";
    else if (group.length === 0) info.reason = "no_values";
    else if (rates.some((r) => r === null || Math.trunc(r.den_cu) <= 0)) info.reason = "rates_missing";
    else {
      const trials: Rational[] = [];
      const succ: Rational[] = [];
      group.forEach((p, i) => {
        const r = rates[i] as UnitRate;
        const num = Math.trunc(r.num_cu);
        const den = Math.trunc(r.den_cu);
        if (!(num >= 0 && num <= den) || !Rational.of(100 * num, den).eq(Rational.from(p.components[c] as string | number))) {
          throw new RangeError(`rates for ${p.id}.${c} do not match the component`);
        }
        trials.push(Rational.of(den, 100));
        succ.push(Rational.of(num, 100));
      });
      const { mu, m, rule } = betaBinomialPrior(trials, succ);
      group.forEach((p, i) => {
        (used.get(p.id) as Record<Component, Rational | null>)[c] = (succ[i] as Rational)
          .add(m.mul(mu))
          .div((trials[i] as Rational).add(m))
          .mul(100);
      });
      info.applied = true;
      info.team_rate = mu.toString();
      info.prior_units = m.toString();
      info.rule = rule;
    }
    shrinkOut[c] = info;
  }
  const pr = new Map<string, Record<Component, Rational | null>>();
  for (const p of elig) pr.set(p.id, {} as Record<Component, Rational | null>);
  for (const c of COMPONENTS) {
    const vals: Rational[] = [];
    for (const p of elig) {
      const v = (used.get(p.id) as Record<Component, Rational | null>)[c];
      if (v !== null) vals.push(v);
    }
    for (const p of elig) {
      const v = (used.get(p.id) as Record<Component, Rational | null>)[c];
      (pr.get(p.id) as Record<Component, Rational | null>)[c] = v === null ? null : midRankPercentile(vals, v);
    }
  }
  const scores = new Map<string, Rational | null>();
  for (const p of elig) scores.set(p.id, weightedScore(pr.get(p.id) as Record<Component, Rational | null>, weights));
  const ranked = [...scores.keys()].filter((id) => scores.get(id) !== null);
  const svals = ranked.map((id) => scores.get(id) as Rational);
  const order = [...ranked].sort((a, b) => {
    const c = (scores.get(b) as Rational).cmp(scores.get(a) as Rational);
    return c !== 0 ? c : cmpStr(a, b);
  });
  const rows: LeaderboardRow[] = order.map((pid) => {
    const s = scores.get(pid) as Rational;
    let higher = 0;
    for (const v of svals) if (v.gt(s)) higher++;
    const spr = midRankPercentile(svals, s);
    const comps = pr.get(pid) as Record<Component, Rational | null>;
    const cp = {} as Record<Component, string | null>;
    const cv = {} as Record<Component, string | null>;
    const u = used.get(pid) as Record<Component, Rational | null>;
    for (const c of COMPONENTS) {
      cp[c] = comps[c] === null ? null : (comps[c] as Rational).toString();
      cv[c] = u[c] === null ? null : (u[c] as Rational).toString();
    }
    return {
      person_id: pid,
      score: s.toString(),
      score_display: roundHalfEven(s),
      rank: 1 + higher, // standard competition ranking (1224)
      score_percentile: spr.toString(),
      band: band(spr),
      component_values: cv,
      component_percentiles: cp,
    };
  });
  const rankedSet = new Set(ranked);
  return {
    schema: "reckon.leaderboard_result.v1",
    eligible: ranked.length,
    not_ranked: people
      .filter((p) => !rankedSet.has(p.id))
      .map((p) => p.id)
      .sort(cmpStr),
    visible: ranked.length >= minPeople,
    shrinkage: shrinkOut,
    rows,
  };
}
