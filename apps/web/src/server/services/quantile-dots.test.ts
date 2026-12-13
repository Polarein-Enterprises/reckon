import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { quantileType1, Rational } from "@reckon/metrics";
import { quantileDots } from "./project-view";

/** ACTR: the header's 20 quantile dots must be exactly the engine's type-1 quantiles at p = 1/40, 3/40, ..., 39/40. */

const histogramOf = (durs: number[]) => {
  const counts = new Map<number, number>();
  for (const d of durs) if (d >= 0) counts.set(d, (counts.get(d) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => a[0] - b[0]) as [number, number][];
};

describe("quantileDots", () => {
  it("equals quantileType1 of the sorted durations (unfinished runs last) for every dot", () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.integer({ min: 0, max: 60 }), fc.constant(-1)), { minLength: 1, maxLength: 400 }), (durs) => {
        const sorted = durs.map((d) => (d < 0 ? Number.POSITIVE_INFINITY : d)).sort((a, b) => a - b);
        const dots = quantileDots(histogramOf(durs), durs.length, (k) => `day+${k}`);
        expect(dots).toHaveLength(20);
        dots.forEach((dot, i) => {
          const q = quantileType1(sorted, Rational.of(2 * i + 1, 40));
          const want = Number.isFinite(q) ? q : null;
          expect(dot.days).toBe(want);
          expect(dot.date).toBe(want === null ? null : `day+${want}`);
        });
      }),
      { numRuns: 300 },
    );
  });

  it("is ordered, with dots beyond the horizon only at the end", () => {
    const dots = quantileDots(histogramOf([3, 1, 2, -1, -1, 5, 8, 2, 2, -1]), 10, String);
    const finite = dots.flatMap((d) => (d.days === null ? [] : [d.days]));
    expect(finite).toEqual([...finite].sort((a, b) => a - b));
    expect(dots.slice(finite.length).every((d) => d.days === null)).toBe(true);
    expect(dots.filter((d) => d.days === null)).toHaveLength(6); // 3 of 10 runs unfinished: p > 7/10, i.e. 6 dots
  });

  it("shows nothing for zero runs instead of 20 copies of the first bucket", () => {
    expect(quantileDots([[4, 1]], 0, String).every((d) => d.days === null && d.date === null)).toBe(true);
  });
});
