import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BurnUpChart } from "./BurnUpChart";

const point = (date: string, done: number) => ({ date, done, total: 20, planned: null });
const chart = (p95: string | null, targetDate: string | null) =>
  renderToStaticMarkup(
    createElement(BurnUpChart, {
      burn: {
        unit: "points",
        points: [point("2026-11-02", 0), point("2026-11-20", 5), point("2026-12-11", 10)],
        baseline: [],
        cone: { from: { date: "2026-12-11", doneC: 1000 }, p50: { date: "2027-01-15", totalC: 2000 }, p85: { date: "2027-03-01", totalC: 2000 }, p95: p95 ? { date: p95, totalC: 2000 } : null },
      } as never,
      asOfDate: "2026-12-11",
      targetDate,
      showCone: true,
      summary: "Burn-up",
      asOfLabel: "11 Dec",
    }),
  );
/** Place of a label in the wide chart. */
const label = (html: string, text: string) => {
  const wide = html.slice(html.indexOf('viewBox="0 0 720'));
  const m = [...wide.matchAll(/<text x="([^"]+)" y="([^"]+)"[^>]*>([^<]*)/g)].find((x) => x[3]?.startsWith(text));
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
};

describe("burn-up chart", () => {
  it("trained dates: the range and the axis end at 85%", () => {
    const html = chart(null, null);
    expect(html).toContain("Forecast range, 50% to 85%");
    expect(html).not.toContain("95%");
    expect(label(html, "85%")?.x).toBe(720 - 26);
  });
  it("the classic method keeps its range to 95%", () => {
    const html = chart("2028-01-10", null);
    expect(html).toContain("Forecast range, 50% to 95%");
    expect(label(html, "95%")?.x).toBe(720 - 26);
  });
  it("Today and Target on separate lines when the two dates are close", () => {
    const near = chart(null, "2026-12-18");
    expect((label(near, "Today")?.y ?? 0) - (label(near, "Target")?.y ?? 0)).toBeGreaterThanOrEqual(12);
    const far = chart(null, "2027-02-26");
    expect(Math.abs((label(far, "Today")?.x ?? 0) - (label(far, "Target")?.x ?? 0))).toBeGreaterThan(130);
  });
});
