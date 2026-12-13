import { describe, expect, it } from "vitest";
import { computeFit, median, NO_PACE_TEXT, paceFromCompletions, type Pace } from "./fit";

const cal = { working_weekdays: [1, 2, 3, 4, 5], holidays: [] };
const pace = (m: number): Pace => ({ kind: "history", medianPointsPerDay: m, windowDays: 60, windowStart: "2026-09-18", windowEnd: "2026-12-11", completedTasks: 80 });
const base = { totalPoints: 40, acceptedTasks: 12, unpointedTasks: 0, startDate: "2026-12-14", targetDate: "2026-12-25", calendar: cal };

describe("computeFit", () => {
  it("fits when the needed working days are within the days left", () => {
    // 14–25 Dec: 10 working days. 40 points at 4/day = 10 days.
    const r = computeFit({ ...base, pace: pace(4) });
    expect(r).toMatchObject({ verdict: "fits", neededDays: 10, availableDays: 10 });
    expect(r.text).toMatch(/median pace of 4 points a working day \(last 60 working days\)/);
    expect(r.text).toMatch(/It fits\.$/);
  });

  it("is late with the finish date and the shortfall", () => {
    const r = computeFit({ ...base, pace: pace(2.5), holidays: [] } as never);
    expect(r).toMatchObject({ verdict: "late", neededDays: 16, availableDays: 10, shortBy: 6 });
    // 16th working day from Mon 14 Dec is Mon 4 Jan 2027.
    expect(r.text).toMatch(/finishes around 4 Jan 2027, 6 working days late/);
  });

  it("never guesses a pace", () => {
    expect(computeFit({ ...base, pace: { kind: "none", reason: NO_PACE_TEXT } })).toEqual({ verdict: "unknown", text: NO_PACE_TEXT });
    expect(computeFit({ ...base, pace: pace(0) }).text).toMatch(/median pace is 0 points/);
    expect(computeFit({ ...base, targetDate: null, pace: pace(4) }).text).toMatch(/No target date/);
    expect(computeFit({ ...base, totalPoints: 0, pace: pace(4) }).verdict).toBe("unknown");
  });

  it("warns that unpointed tasks make the total too low", () => {
    expect(computeFit({ ...base, unpointedTasks: 3, pace: pace(4) }).text).toMatch(/3 accepted tasks have no points/);
  });
});

describe("paceFromCompletions", () => {
  it("medians daily points over the window, zero days included", () => {
    // 20 working days of history; points on 8 days only -> median 0.
    const days = ["2026-12-11", "2026-12-10", "2026-12-09", "2026-12-08", "2026-12-07", "2026-12-04", "2026-12-03", "2026-12-02"];
    const sparse = paceFromCompletions([...days.map((d) => ({ date: d, points: 3 })), { date: "2026-11-16", points: 1 }], "2026-12-11", cal);
    expect(sparse).toMatchObject({ kind: "history", windowDays: 20, medianPointsPerDay: 0 });
    const dense = paceFromCompletions(
      Array.from({ length: 20 }, (_, i) => ({ date: ["2026-12-11", "2026-12-10", "2026-12-09", "2026-12-08", "2026-12-07"][i % 5], points: 1 })).concat({ date: "2026-11-16", points: 0 }),
      "2026-12-11",
      cal,
    );
    // 4 points on each of the last 5 days, 0 on the other 15 -> median 0; mean would have been 1.
    expect(dense).toMatchObject({ medianPointsPerDay: 0 });
  });

  it("weekend completions count on the Friday before", () => {
    const r = paceFromCompletions(
      [{ date: "2026-11-01", points: 0 }, ...Array.from({ length: 30 }, () => ({ date: "2026-12-06", points: 1 }))],
      "2026-12-11",
      cal,
    );
    if (r.kind !== "history") throw new Error("expected history");
    expect(r.windowDays).toBe(31); // 30 Oct (the Friday before 1 Nov) to 11 Dec
    expect(r.completedTasks).toBe(30);
  });

  it("needs ten working days of history", () => {
    expect(paceFromCompletions([{ date: "2026-12-07", points: 5 }], "2026-12-11", cal)).toEqual({ kind: "none", reason: NO_PACE_TEXT });
    expect(paceFromCompletions([], "2026-12-11", cal).kind).toBe("none");
  });

  it("median", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});
