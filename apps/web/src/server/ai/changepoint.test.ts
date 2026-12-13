import { describe, expect, it } from "vitest";
import { detectChangePoints, detectThroughputShift, estimateDispersion, naiveDropRule, segmentsFrom } from "./changepoint";

const fill = (n: number, v: number): number[] => new Array<number>(n).fill(v);

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function poisson(r: () => number, lambda: number): number {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= r();
  } while (p > L);
  return k - 1;
}

describe("detectChangePoints", () => {
  it("returns nothing for short, empty, constant or all-zero series", () => {
    expect(detectChangePoints([])).toEqual([]);
    expect(detectChangePoints([1, 2, 3])).toEqual([]);
    expect(detectChangePoints(fill(30, 2))).toEqual([]);
    expect(detectChangePoints(fill(30, 0))).toEqual([]);
  });
  it("finds an obvious step change at the right place", () => {
    const x = [...fill(20, 4), ...fill(15, 0)];
    expect(detectChangePoints(x)).toEqual([20]);
  });
  it("respects the minimum segment length", () => {
    const x = [...fill(20, 3), 0, 0, 0];
    expect(detectChangePoints(x, { minSegment: 5 })).toEqual([]);
  });
  it("rejects negative or non-finite counts", () => {
    expect(() => detectChangePoints([...fill(10, 1), -1])).toThrow(RangeError);
  });
  it("is deterministic and segments cover the series", () => {
    const r = rng(1);
    const x = Array.from({ length: 50 }, (_, i) => poisson(r, i < 30 ? 3 : 1));
    const a = detectChangePoints(x);
    expect(detectChangePoints(x)).toEqual(a);
    const segs = segmentsFrom(x, a);
    expect(segs[0].start).toBe(0);
    expect(segs.at(-1)!.end).toBe(50);
    for (let i = 1; i < segs.length; i++) expect(segs[i].start).toBe(segs[i - 1].end);
  });
});

describe("detectThroughputShift", () => {
  it("reports the last shift as a drop with before/after means", () => {
    const x = [...fill(20, 3), ...fill(10, 1)];
    const s = detectThroughputShift(x);
    expect(s.lastShift).toMatchObject({ index: 20, direction: "drop" });
    expect(s.lastShift!.before.mean).toBe(3);
    expect(s.lastShift!.after.mean).toBe(1);
    expect(s.lastShift!.ratio).toBeCloseTo(1 / 3, 12);
  });

  it("keeps false drop alarms near 5% on stationary Poisson series (seeded)", () => {
    const r = rng(42);
    let alarms = 0;
    const sims = 300;
    for (let i = 0; i < sims; i++) {
      const x = Array.from({ length: 40 }, () => poisson(r, 2));
      if (detectThroughputShift(x).lastShift?.direction === "drop") alarms++;
    }
    expect(alarms / sims).toBeLessThan(0.08);
  });

  it("detects a halving of a busy team's throughput most of the time (seeded)", () => {
    const r = rng(7);
    let hits = 0;
    const sims = 200;
    for (let i = 0; i < sims; i++) {
      const x = Array.from({ length: 40 }, (_, d) => poisson(r, d < 25 ? 4 : 2));
      const s = detectThroughputShift(x).lastShift;
      if (s?.direction === "drop" && Math.abs(s.index - 25) <= 5) hits++;
    }
    expect(hits / sims).toBeGreaterThan(0.6);
  });
});

describe("helpers", () => {
  it("dispersion is about 1 for Poisson data and larger for clumped data", () => {
    const r = rng(3);
    const pois = Array.from({ length: 400 }, () => poisson(r, 3));
    expect(estimateDispersion(pois)).toBeLessThan(1.3);
    const clumped = Array.from({ length: 400 }, () => (r() < 0.25 ? poisson(r, 12) : 0));
    expect(estimateDispersion(clumped)).toBeGreaterThan(2);
  });
  it("naive rule compares recent and earlier means", () => {
    expect(naiveDropRule([...fill(30, 4), ...fill(10, 1)])).toBe(true);
    expect(naiveDropRule(fill(40, 2))).toBe(false);
  });
});
