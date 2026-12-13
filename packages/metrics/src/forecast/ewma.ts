/**
 * EWMA velocity fallback (MATH_SPEC.md section 7.8). Exact rationals; never labelled with a confidence.
 */
import { isoDate } from "../calendar";
import { Project } from "../project";
import { Rational, int } from "../rational";
import type { History } from "../throughput";
import type { EwmaResult, Unavailable } from "../types";

export const EWMA_LABEL = "rough estimate, not enough history yet";

/** s_0 = mean(x); s_j = s_{j-1} + alpha (x_j - s_{j-1}). Returns s_W, or null for an empty series. */
export function ewmaRate(xs: readonly number[], alpha: Rational): Rational | null {
  if (xs.length === 0) return null;
  let total = 0;
  for (const x of xs) total += x;
  let s = Rational.of(total, xs.length);
  for (const x of xs) s = s.add(alpha.mul(Rational.of(x).sub(s)));
  return s;
}

export function forecastEwma(pr: Project, h: History, remainingC: number): EwmaResult | Unavailable {
  const xs = h.doneC;
  let total = 0;
  for (const x of xs) total += x;
  if (xs.length === 0 || total === 0) return { available: false, reason: "no_completions_in_window" };
  const a = pr.settings.ewma_alpha;
  const s = ewmaRate(xs, a) as Rational;
  if (s.le(0)) return { available: false, reason: "zero_rate" };
  const exactDays = Rational.of(remainingC).div(s).ceil();
  // Beyond the forecast horizon (7.8): no date, like a Monte Carlo quantile beyond the horizon.
  const days = exactDays > BigInt(pr.settings.mc.horizon) ? null : int(exactDays);
  return {
    available: true,
    alpha: a.toString(),
    rate_c_per_day: s.toString(),
    days,
    date: days === null ? null : isoDate(pr.cal.add(pr.asOf, days)),
    label: EWMA_LABEL,
  };
}
