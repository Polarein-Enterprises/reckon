import { describe, expect, it } from "vitest";
import { buildMilestonesIcs } from "./ics";

describe("buildMilestonesIcs", () => {
  const now = new Date("2026-12-11T10:00:00Z");
  const ics = buildMilestonesIcs(
    { id: "p1", name: "Site, v2; launch" },
    [
      { id: "m1", name: "Design freeze", description: "Line one\nLine two", dueDate: "2026-12-31", status: "upcoming" },
      { id: "m2", name: "No date", description: null, dueDate: null, status: "upcoming" },
      { id: "m3", name: "Dropped", description: null, dueDate: "2027-01-15", status: "cancelled" },
    ],
    now,
  );

  it("uses CRLF and wraps the calendar", () => {
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("writes all-day events, skips milestones without a date, and the end date is exclusive", () => {
    expect(ics).toContain("DTSTART;VALUE=DATE:20261231");
    expect(ics).toContain("DTEND;VALUE=DATE:20270101");
    expect(ics).toContain("UID:milestone-m1@reckon");
    expect(ics).not.toContain("milestone-m2");
    expect(ics).toContain("STATUS:CANCELLED");
    expect(ics).toContain("DTSTAMP:20261211T100000Z");
  });

  it("escapes commas, semicolons and newlines", () => {
    expect(ics).toContain("SUMMARY:Design freeze (Site\\, v2\; launch)");
    expect(ics).toContain("DESCRIPTION:Line one\\nLine two");
  });

  it("folds long lines at 75 octets without splitting characters", () => {
    const long = buildMilestonesIcs({ id: "p", name: "P" }, [{ id: "x", name: "é".repeat(80), description: null, dueDate: "2026-12-01", status: "upcoming" }], now);
    for (const line of long.split("\r\n")) expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    expect(long.replace(/\r\n /g, "")).toContain("é".repeat(80));
  });
});
