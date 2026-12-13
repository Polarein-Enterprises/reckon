import { describe, expect, it } from "vitest";
import { addMonths, bandEntries, medianWhole, periodMonth, ratio, units, wholeHalfEven } from "./format";

describe("contribution display helpers", () => {
  it("formats hundredths of a unit exactly", () => {
    expect(units(1375)).toBe("13.75");
    expect(units(300)).toBe("3.00");
    expect(units(13)).toBe("0.13");
    expect(units(0)).toBe("0.00");
    expect(units(-5)).toBe("−0.05");
  });

  it("rounds rationals half to even without floats", () => {
    expect(wholeHalfEven("175/2")).toBe(88); // 87.5 -> 88 (8 is even)
    expect(wholeHalfEven("173/2")).toBe(86); // 86.5 -> 86
    expect(wholeHalfEven("1625/26")).toBe(62); // 62.5 exactly -> 62
    expect(wholeHalfEven("100")).toBe(100);
    expect(wholeHalfEven("-5/2")).toBe(-2);
    expect(wholeHalfEven("2/3")).toBe(1);
  });

  it("gives geometry ratios", () => {
    expect(ratio("1/4")).toBe(0.25);
    expect(ratio(null)).toBe(0);
    expect(ratio("3")).toBe(3);
  });

  it("takes the median of displayed scores", () => {
    expect(medianWhole([])).toBeNull();
    expect(medianWhole([70])).toBe(70);
    expect(medianWhole([90, 10, 50])).toBe(50);
    expect(medianWhole([61, 62])).toBe(62); // 61.5 -> 62
    expect(medianWhole([60, 63, 10, 99])).toBe(62); // 61.5 -> 62
    expect(medianWhole([62, 63])).toBe(62); // 62.5 -> 62
  });

  it("lists bands hardest first and drops empty ones", () => {
    expect(bandEntries({ very_light: 13, light: 0, standard: 300, hard: 0, very_hard: 943, unrated: 5 })).toEqual([
      ["very_hard", 943],
      ["standard", 300],
      ["very_light", 13],
      ["unrated", 5],
    ]);
  });

  it("recognises whole months", () => {
    expect(periodMonth({ start: "2026-12-01", end: "2026-12-31" })).toBe("2026-12");
    expect(periodMonth({ start: "2026-02-01", end: "2026-02-28" })).toBe("2026-02");
    expect(periodMonth({ start: "2026-12-01", end: "2026-12-13" })).toBeNull();
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
  });
});
