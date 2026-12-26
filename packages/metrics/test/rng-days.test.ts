import { describe, expect, it } from "vitest";
import { Sfc32 } from "../src/rng";

describe("daysToFinish draws exactly what `index` in a loop draws", () => {
  const plain = (rng: Sfc32, left: number, days: Int32Array, max: number): number => {
    for (let k = 1; k <= max; k++) {
      left -= days[rng.index(days.length)]!;
      if (left <= 0) return k;
    }
    return max + 1;
  };
  it.each([
    ["a usual window", 60, 40, 7, 2000],
    ["one day", 1, 5, 3, 50],
    ["the largest window done in whole numbers", 1 << 14, 90, 4, 400],
    ["a wider one", (1 << 14) + 1, 90, 4, 400],
    ["an amount above 32 bits", 60, 5e9, 90_000_000, 400],
    ["never done", 30, 1000, 1, 100],
    ["done on the last day, or not at all", 2, 9, 2, 9],
  ])("%s", (name, n, left, most, max) => {
    const days = Int32Array.from({ length: n }, (_, i) => (i * 7919) % (most + 1));
    const [a, b] = [new Sfc32(name), new Sfc32(name)];
    for (let run = 0; run < 200; run++) expect(a.daysToFinish(left, days, max)).toBe(plain(b, left, days, max));
    expect(a.nextU32()).toBe(b.nextU32()); // the stream goes on from the same place
  });
});
