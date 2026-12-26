import { describe, expect, it } from "vitest";
import masked from "../src/learned/masked.json";
import models from "../src/learned/models.json";
import { plant, walk, type RawTree } from "../src/learned/trees";

/** LightGBM's own walk, one node at a time (the reading of 27.2.2 that math-ref/learned.py follows). */
function plain(trees: readonly RawTree[], x: readonly number[]): number {
  const xs = x.map((v) => Math.fround(Number.isNaN(v) ? v : Math.floor(v * 1048576 + 0.5) / 1048576));
  let s = 0;
  for (const t of trees) {
    let i = t.f.length ? 0 : -1;
    while (i >= 0) {
      const missing = t.m[i]! >> 1;
      let v = xs[t.f[i]!]!;
      if (Number.isNaN(v) && missing === 0) v = 0;
      if (Number.isNaN(v)) i = t.m[i]! & 1 ? t.l[i]! : t.r[i]!;
      else i = v <= t.t[i]! ? t.l[i]! : t.r[i]!;
    }
    s += t.v[~i]!;
  }
  return s;
}

describe("the fast tree walk gives the plain walk's sum, bit for bit", () => {
  const cases: [string, RawTree[], number[], number[]][] = [
    ["18 inputs", models.task_duration.gbm.trees as RawTree[], models.task_duration.lo, models.task_duration.hi],
    ["46 inputs", masked.trees as RawTree[], masked.lo, masked.hi],
  ];
  it.each(cases)("%s", (_name, trees, lo, hi) => {
    const forest = plant(trees, lo.length);
    let seed = 7;
    const u = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let k = 0; k < 1500; k++) {
      const x = lo.map((a, i) => {
        const p = u();
        if (p < 0.2) return NaN;
        if (p < 0.3) return 0;
        // On a threshold itself, a hair off it, or anywhere in (and a little outside) the training range.
        const c = forest.cuts[i]!;
        if (p < 0.6 && c.length) return c[Math.floor(u() * c.length)]! + (u() < 0.5 ? 0 : (u() - 0.5) * 4e-6);
        return a - 1 + u() * (hi[i]! - a + 2);
      });
      const want = plain(trees, x);
      expect(walk(forest, x)).toBe(want);
      expect(walk(forest, x)).toBe(want); // the remembered one
    }
    expect(walk(forest, lo.map(() => NaN))).toBe(plain(trees, lo.map(() => NaN)));
  });

  it("a tree that is one leaf, and a number of trees that is no multiple of four", () => {
    const trees: RawTree[] = [{ f: [], t: [], l: [], r: [], m: [], v: [0.25] }, { f: [0], t: [1], l: [-1], r: [-2], m: [5], v: [1, 2] }];
    const forest = plant(trees, 1);
    for (const x of [0, 1, 1.5, NaN]) expect(walk(forest, [x])).toBe(plain(trees, [x]));
  });
});
