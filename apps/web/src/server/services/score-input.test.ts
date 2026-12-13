import { describe, expect, it } from "vitest";
import { addMonths, asOfFor, endOfLocalDay, localDate, monthPeriod, periodMonth, previousPeriod } from "./score-input";

describe("score periods", () => {
  it("builds calendar months, including leap February", () => {
    expect(monthPeriod("2026-11")).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(monthPeriod("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(() => monthPeriod("2026-13")).toThrow();
  });
  it("steps months across years", () => {
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-11", 3)).toBe("2027-02");
  });
  it("knows the previous period of a month and of a custom range", () => {
    expect(previousPeriod(monthPeriod("2026-01"))).toEqual(monthPeriod("2025-12"));
    expect(previousPeriod({ start: "2026-11-11", end: "2026-11-20" })).toEqual({ start: "2026-11-01", end: "2026-11-10" });
    expect(periodMonth({ start: "2026-11-01", end: "2026-11-29" })).toBeNull();
  });
  it("reads local dates in the workspace time zone", () => {
    const d = new Date("2026-11-30T20:30:00Z");
    expect(localDate(d, "UTC")).toBe("2026-11-30");
    expect(localDate(d, "Asia/Kolkata")).toBe("2026-12-01");
    expect(endOfLocalDay("2026-11-30", "Asia/Kolkata").toISOString()).toBe("2026-11-30T18:29:59.999Z");
  });
  it("reads a closed period at its end plus 24 hours, an open one now", () => {
    const now = new Date("2026-12-15T12:00:00Z");
    expect(asOfFor({ start: "2026-11-01", end: "2026-11-30" }, now, "UTC")).toEqual({ asOf: "2026-11-30", asOfAt: new Date("2026-12-01T23:59:59.999Z") });
    expect(asOfFor({ start: "2026-12-01", end: "2026-12-31" }, now, "UTC")).toEqual({ asOf: "2026-12-15", asOfAt: now });
  });
});
