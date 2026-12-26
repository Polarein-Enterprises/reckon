import { describe, expect, it } from "vitest";
import { buildReport } from "../src/index";
import type { SheetInput } from "../src/types";

const OPTS = [{ id: "a", name: "To do", group: "todo" as const }, { id: "b", name: "Doing", group: "in_progress" as const }, { id: "c", name: "Done", group: "complete" as const }];
type R = Record<string, string | null>;
const sheet = (rows: R[], cols: string[] = ["s", "from", "due", "end", "w"], over: Partial<SheetInput> = {}): SheetInput => ({
  id: "z", title: "Tasks",
  columns: [
    { id: "t", name: "Task", kind: "title" },
    { id: "s", name: "Status", kind: "status", options: OPTS },
    { id: "from", name: "Start date", kind: "date" },
    { id: "due", name: "Due date", kind: "date" },
    { id: "end", name: "Completed on", kind: "date" },
    { id: "w", name: "Assignee", kind: "person" },
  ].filter((x) => x.id === "t" || cols.includes(x.id)) as SheetInput["columns"],
  rows: rows.map((r, i) => ({ id: `r${i}`, values: { t: `Task ${i}`, w: ["u1"], ...r, ...(r.w === null ? { w: null } : {}) } })),
  people: [{ id: "u1", name: "Asha Rao" }], now: "2026-12-26T09:00:00Z", timeZone: "Asia/Kolkata", viewer: { role: "lead" }, ...over,
});
const OK: R = { s: "c", from: "2026-12-01", due: "2026-12-10", end: "2026-12-08" };
const OPEN: R = { s: "b", from: "2026-12-20", due: "2027-01-10", end: null };
const good = [...Array.from({ length: 6 }, () => OK), ...Array.from({ length: 4 }, () => OPEN)];
const gap = (s: SheetInput, rx: RegExp) => buildReport(s).gaps.find((g) => rx.test(g.text));

describe("what is missing in the sheet, what it may do, and how to fix it", () => {
  it("a sheet with everything filled has no serious message", () => {
    expect(buildReport(sheet(good)).gaps.filter((g) => g.tone !== "neutral")).toEqual([]);
  });
  it("every message has a problem, an effect and a fix; worst first", () => {
    const gaps = buildReport(sheet(good.map((r) => ({ ...r, end: null, due: null, w: null })))).gaps;
    expect(gaps.length).toBeGreaterThan(3);
    for (const g of gaps) for (const x of [g.text, g.effect, g.fix]) expect(x).toMatch(/^[A-Z0-9"].*\.$/);
    const rank = gaps.map((g) => ["bad", "warning", "neutral"].indexOf(g.tone ?? ""));
    expect(rank).toEqual([...rank].sort());
  });
  it("a missing column is named with what cannot be shown", () => {
    const s = (cols: string[]) => sheet(good, cols);
    expect(gap(s(["s", "from", "end", "w"]), /due dates/)).toMatchObject({ tone: "warning", field: "due" });
    expect(gap(s(["s", "from", "due", "end"]), /who does/)).toMatchObject({ field: "assignee" });
    expect(gap(s(["s", "from", "due", "w"]), /6 of 6 finished tasks have no finish date/)).toMatchObject({ field: "completed", rowCount: 6 });
  });
  it("a sheet without a status says so instead of drawing a report", () => {
    const r = buildReport(sheet(good, ["due", "from"]));
    expect(r.recognition.isTaskSheet).toBe(false);
    expect(r.gaps[0]).toMatchObject({ tone: "bad", field: "status" });
  });
  it("dates that contradict each other name their tasks", () => {
    const s = sheet([...good, { ...OPEN, from: "2027-02-01" }, { ...OK, from: "2026-12-09", end: "2026-12-08" }]);
    expect(gap(s, /^1 task starts after its due date/)).toMatchObject({ rows: [{ rowId: "r10", name: "Task 10" }], rowCount: 1 });
    expect(gap(s, /^1 task was finished before it started/)).toMatchObject({ rows: [{ rowId: "r11" }] });
  });
  it("empty and future cells are counted; at most five tasks are named", () => {
    const s = sheet([...good, ...Array.from({ length: 7 }, () => ({ ...OPEN, due: null, s: null })), ...good, { ...OK, end: "2027-12-08" }]);
    const due = gap(s, /7 of 15 open tasks have no due date/);
    expect(due).toMatchObject({ tone: "neutral", rowCount: 7 });
    expect(due?.rows).toHaveLength(5);
    expect(gap(s, /^7 tasks have no status/)?.effect).toContain("not started");
    expect(gap(s, /in the future/)).toBeTruthy();
  });
  it("a column with the right name but wrong values is named, not ignored in silence", () => {
    const s = sheet(good.map((r) => ({ ...r, end: r.end ? "2027-12-08" : null })));
    expect(gap(s, /^"Completed on" looks like the finish date but was not used/)).toMatchObject({ field: "completed", rowCount: 6, effect: expect.stringContaining("6 dates are in the future") });
    expect(gap(s, /finished tasks have no finish date/)?.fix).toContain('Correct "Completed on"');
  });
  it("text that is not a date is reported", () => {
    const s = sheet([...good, { ...OPEN, due: "next week" }]);
    s.columns = s.columns.map((x) => (x.id === "due" ? { ...x, kind: "text" as const } : x));
    expect(gap(s, /^1 date in "Due date" could not be read/)).toMatchObject({ rowCount: 1 });
  });
  it("a member never reads another person's name in a message", () => {
    const s = sheet([...good, { ...OPEN, t: "Call Asha Rao", due: null }], undefined, { viewer: { role: "member", personId: "u9" } });
    expect(JSON.stringify(buildReport(s).gaps)).not.toMatch(/Asha/);
  });
});
