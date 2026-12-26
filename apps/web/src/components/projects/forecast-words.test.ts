import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ForecastHeadline } from "@/server/services/forecast";
import { forecastWords } from "./forecast-words";

const NOW = new Date("2026-12-11T12:00:00Z");
const mc = { primary: "monte_carlo", p50Date: "2027-01-29", p85Date: "2027-02-11", label: "", date: "2027-02-11" } as unknown as ForecastHeadline;

describe("forecast words", () => {
  it("gives the P50 date as an even chance and the P85 date as 17 in 20", () => {
    expect(forecastWords(mc, NOW)).toMatchObject({ lead: "Even chance by", value: "29 Jan, 17 in 20 by 11 Feb", forecast: true });
  });

  it("calls a date from the counts alone a rough estimate, and keeps the even-chance date when the later one is over 8 years away", () => {
    expect(forecastWords({ ...mc, rough: true }, NOW).lead).toBe("Rough estimate: even chance by");
    expect(forecastWords({ ...mc, p85Date: null, date: null }, NOW)).toMatchObject({ lead: "Even chance by", value: "29 Jan, but it may take over 8 years" });
    expect(forecastWords({ ...mc, p50Date: null, p85Date: null, date: null }, NOW)).toMatchObject({ lead: "Not finishing within 8 years", value: null });
  });

  it("no text calls the P50 to P85 range likely (about 35% of outcomes fall inside it)", () => {
    const root = resolve(__dirname, "../../..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !e.name.includes(".test.") && !p.includes("design-lab") && !p.includes("contribution") && /Likely \{|Likely finish"|lead: "Likely"|likely between/i.test(readFileSync(p, "utf8"))) hits.push(p);
      }
    };
    walk(join(root, "src"));
    walk(resolve(root, "../../packages/metrics/src"));
    expect(hits).toEqual([]);
  });
});
