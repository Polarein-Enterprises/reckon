/**
 * Mid-rank (Hazen) percentile ranks (MATH_SPEC.md section 12).
 */
import { Rational } from "./rational";

/** PR = 100 x (#below + #equal / 2) / N, where #equal includes x itself. Ties share a value; one value -> 50. */
export function midRankPercentile(values: readonly Rational[], x: Rational): Rational {
  if (values.length === 0) throw new RangeError("percentile of empty list");
  let below = 0;
  let equal = 0;
  for (const v of values) {
    const c = v.cmp(x);
    if (c < 0) below++;
    else if (c === 0) equal++;
  }
  return Rational.of(2 * below + equal, 2).mul(100).div(values.length);
}

export type Band = "top_10" | "top_25" | "top_50" | "bottom_50";

/** >= 90 top 10%, >= 75 top 25%, >= 50 top half, else lower half. */
export function band(percentile: Rational): Band {
  if (percentile.ge(90)) return "top_10";
  if (percentile.ge(75)) return "top_25";
  if (percentile.ge(50)) return "top_50";
  return "bottom_50";
}
