import { scaleUtc } from "d3-scale";
import { describe, expect, it } from "vitest";
import { formatDay } from "@/components/projects/format";
import { fittingTicks } from "./date-ticks";

const now = new Date(2026, 11, 26);
const label = (d: Date) => formatDay(d.toISOString().slice(0, 10), now);
const axis = (from: string, to: string, width: number) => {
  const x = scaleUtc().domain([new Date(from), new Date(to)]).range([14.5, width - 14.5]);
  const most = width < 360 ? 3 : 4;
  return { x, most, ticks: fittingTicks((n) => x.ticks(n), most, (d) => x(d), label) };
};

describe("date labels under the dots", () => {
  it("never touch, from a few weeks to eight years, at any width", () => {
    for (const to of ["2027-01-20", "2027-04-01", "2027-10-01", "2028-05-20", "2030-01-01", "2034-12-20"])
      for (let width = 240; width <= 700; width += 20) {
        const { x, ticks } = axis("2026-12-24", to, width);
        // A real "1 Jul 2027" at 12 px is about 60 px wide: 6 px a character.
        ticks.slice(1).forEach((d, i) => {
          const a = ticks[i]!;
          expect(x(d) - x(a), `${to} at ${width}`).toBeGreaterThan((label(a).length + label(d).length) * 3);
        });
      }
  });
  it("still show at least two dates on a long axis", () => {
    for (const width of [240, 340, 500]) expect(axis("2026-12-24", "2028-05-20", width).ticks.length).toBeGreaterThanOrEqual(2);
  });
  it("leaves an axis with room as it was", () => {
    const { x, most, ticks } = axis("2026-12-24", "2027-04-01", 500);
    expect(ticks).toEqual(x.ticks(most));
  });
});
