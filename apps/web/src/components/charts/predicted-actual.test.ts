import { describe, expect, it } from "vitest";
import { valueOn } from "./PredictedActualChart";

describe("reading a line on a day", () => {
  const line = [{ date: "2026-12-01", value: 10 }, { date: "2026-12-11", value: 30 }];
  it("is exact on a known day and straight between two", () => {
    expect(valueOn(line, "2026-12-11")).toBe(30);
    expect(valueOn(line, "2026-12-06")).toBe(20);
  });
  it("says nothing outside the line", () => {
    expect(valueOn(line, "2026-11-30")).toBeNull();
    expect(valueOn(line, "2026-12-12")).toBeNull();
  });
});
