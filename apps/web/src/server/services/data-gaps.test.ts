import { describe, expect, it } from "vitest";
import { dataGaps, type GapTask } from "./data-gaps";

const task = (i: number, over: Partial<GapTask> = {}): GapTask => ({ id: `t${i}`, title: `Task ${i}`, status: "todo", startDate: "2026-12-01", dueDate: "2026-12-20", startedOn: null, completedOn: null, addedOn: "2026-11-01", isSubtask: false, sized: true, assigned: true, ...over });
const done = (i: number, over: Partial<GapTask> = {}) => task(i, { status: "done", startedOn: "2026-12-01", completedOn: "2026-12-05", ...over });

describe("what is missing in a project", () => {
  it("is silent when everything is filled, and for cancelled tasks", () => {
    expect(dataGaps([task(1), done(2), task(3, { status: "cancelled", dueDate: null, assigned: false, sized: false })])).toEqual([]);
    expect(dataGaps([])).toEqual([]);
  });
  it("tells finished tasks added on one day from finished tasks without a date", () => {
    const added = (i: number, over: Partial<GapTask> = {}) => done(i, { startedOn: null, completedOn: "2026-12-05", addedOn: "2026-12-05", ...over });
    const gaps = dataGaps([added(1), added(2), added(3), done(4), task(5)]);
    expect(gaps.find((g) => g.id === "added_done")).toMatchObject({ tone: "warning", count: 3, text: "3 of 4 finished tasks were added already finished." });
    expect(gaps.some((g) => g.id === "completed")).toBe(false);
    // Two on one day, a known start, and sub-tasks are read as finished then.
    expect(dataGaps([added(1), added(2), added(3, { startedOn: "2026-12-04" })]).some((g) => g.id === "added_done")).toBe(false);
    expect(dataGaps([added(1), added(2), added(3, { isSubtask: true })]).some((g) => g.id === "added_done")).toBe(false);
  });
  it("puts what can make a number wrong first, and names at most five tasks", () => {
    const gaps = dataGaps([...Array.from({ length: 7 }, (_, i) => task(i, { assigned: false })), done(8, { completedOn: null }), task(9, { startDate: "2026-12-25" })]);
    expect(gaps.map((g) => [g.id, g.tone, g.count, g.tasks.length])).toEqual([["completed", "warning", 1, 1], ["crossed", "warning", 1, 1], ["assignee", "neutral", 7, 5]]);
    expect(gaps[0]?.text).toBe("1 of 1 finished task has no finish date.");
    expect(gaps[1]?.text).toBe("1 task starts after its due date.");
    expect(gaps[2]?.text).toBe("7 of 8 open tasks have no one assigned.");
  });
  it("missing due dates weigh more when most open tasks lack one", () => {
    expect(dataGaps([task(1, { dueDate: null }), task(2, { dueDate: null }), task(3)])[0]).toMatchObject({ id: "due", tone: "warning", count: 2 });
    expect(dataGaps([task(1, { dueDate: null }), task(2), task(3)])[0]).toMatchObject({ id: "due", tone: "neutral" });
  });
});
