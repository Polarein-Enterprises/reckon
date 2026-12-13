import { describe, expect, it } from "vitest";
import { parseTaskCsv } from "./csv";

describe("parseTaskCsv", () => {
  it("detects a header and maps columns by alias, in any order", () => {
    const r = parseTaskCsv("Due Date,Name,Story Points,Owner,Epic\n2026-12-24,Write copy,3,Asha;Ben,Launch");
    expect(r.hasHeader).toBe(true);
    expect(r.columns).toMatchObject({ due: 0, title: 1, points: 2, assignee: 3, milestone: 4 });
    expect(r.rows[0]).toMatchObject({ title: "Write copy", points: 3, assignees: ["Asha", "Ben"], dueDate: "2026-12-24", milestone: "Launch", errors: [] });
  });

  it("falls back to positional columns without a header", () => {
    const r = parseTaskCsv("Write copy,done,2,S,Asha,2026-12-24,Launch");
    expect(r.hasHeader).toBe(false);
    expect(r.rows[0]).toMatchObject({ title: "Write copy", status: "done", points: 2, size: "S", assignees: ["Asha"], milestone: "Launch" });
  });

  it("treats a one-column file as titles", () => {
    const r = parseTaskCsv("First\nSecond\n");
    expect(r.rows.map((x) => x.title)).toEqual(["First", "Second"]);
  });

  it("normalises status words", () => {
    const r = parseTaskCsv("title,status\na,In Progress\nb,To do\nc,Closed\nd,canceled\ne,review");
    expect(r.rows.map((x) => x.status)).toEqual(["in_progress", "todo", "done", "cancelled", "in_review"]);
  });

  it("reports row-level errors with the row number and keeps good rows", () => {
    const r = parseTaskCsv("title,status,points,size,due\nok,todo,1,M,2026-01-02\n,todo,,,\nbad,nope,-1,XXL,02/03/2026");
    expect(r.rows[0].errors).toEqual([]);
    expect(r.rows[1].errors[0]).toMatch(/Title is empty/);
    expect(r.rows[1].rowNumber).toBe(3);
    expect(r.rows[2].errors).toHaveLength(4);
  });

  it("accepts comma decimals and rejects more than two decimals", () => {
    const r = parseTaskCsv('title,points\na,"1,5"\nb,1.234');
    expect(r.rows[0].points).toBe(1.5);
    expect(r.rows[1].errors[0]).toMatch(/two decimals/);
  });

  it("rejects impossible dates", () => {
    const r = parseTaskCsv("title,due\na,2026-02-30");
    expect(r.rows[0].errors[0]).toMatch(/YYYY-MM-DD/);
  });

  it("handles quoted commas, newlines and a BOM", () => {
    const r = parseTaskCsv('\uFEFFtitle,assignee\n"Fix, then ship",Asha');
    expect(r.rows[0].title).toBe("Fix, then ship");
  });

  it("reports an empty file", () => {
    expect(parseTaskCsv("").fileErrors[0]).toMatch(/no rows/);
  });
});
