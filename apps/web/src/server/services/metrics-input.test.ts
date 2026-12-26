import { computeProjectMetrics } from "@reckon/metrics";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import {
  buildFromRows,
  canonicalJson,
  decimalToHundredths,
  formatHundredths,
  hundredthsToNumeric,
  inputHash,
  inputAsOf,
  localDate,
  optHundredths,
  predictionOf,
  type ProjectRows,
  type TaskRowLite,
} from "./metrics-input";

describe("decimalToHundredths", () => {
  it("converts numeric(10,2) text exactly, without floats", () => {
    expect(decimalToHundredths("3.00")).toBe(300);
    expect(decimalToHundredths("2.5")).toBe(250);
    expect(decimalToHundredths("0.01")).toBe(1);
    expect(decimalToHundredths("0.10")).toBe(10);
    expect(decimalToHundredths("12345678.99")).toBe(1234567899);
    expect(decimalToHundredths("7")).toBe(700);
    expect(decimalToHundredths(".5")).toBe(50);
    expect(decimalToHundredths("-1.25")).toBe(-125);
    expect(decimalToHundredths("0.00")).toBe(0);
    expect(Object.is(decimalToHundredths("-0.00"), 0)).toBe(true);
  });

  it("rounds a third decimal half to even (MATH_SPEC 1)", () => {
    expect(decimalToHundredths("1.005")).toBe(100);
    expect(decimalToHundredths("1.015")).toBe(102);
    expect(decimalToHundredths("1.0051")).toBe(101);
    expect(decimalToHundredths("1.004999")).toBe(100);
    expect(decimalToHundredths("2.675")).toBe(268); // a float would give 2.67499999...
  });

  it("rejects text that is not a decimal", () => {
    expect(() => decimalToHundredths("")).toThrow();
    expect(() => decimalToHundredths("1e3")).toThrow();
    expect(() => decimalToHundredths("abc")).toThrow();
    expect(() => decimalToHundredths(".")).toThrow();
    expect(optHundredths("abc")).toBeNull();
    expect(optHundredths(null)).toBeNull();
    expect(optHundredths(2.5)).toBe(250);
  });

  it("formats hundredths back to exact text", () => {
    expect(formatHundredths(250)).toBe("2.5");
    expect(formatHundredths(300)).toBe("3");
    expect(formatHundredths(1)).toBe("0.01");
    expect(formatHundredths(-125)).toBe("-1.25");
    expect(hundredthsToNumeric(250)).toBe("2.50");
    expect(hundredthsToNumeric(5)).toBe("0.05");
  });
});

describe("localDate", () => {
  it("uses the workspace time zone", () => {
    const at = new Date("2026-01-05T23:30:00Z");
    expect(localDate(at, "UTC")).toBe("2026-01-05");
    expect(localDate(at, "Asia/Kolkata")).toBe("2026-01-06");
    expect(localDate(at, "America/Los_Angeles")).toBe("2026-01-05");
    expect(localDate(at, "Not/AZone")).toBe("2026-01-05");
  });
});

describe("canonicalJson", () => {
  it("is independent of key order", () => {
    expect(canonicalJson({ b: 1, a: [{ y: 2, x: null }] })).toBe(canonicalJson({ a: [{ x: null, y: 2 }], b: 1 }));
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});

/* ------------------------------------------------------------------ rows -> input */

const P = "00000000-0000-4000-8000-000000000001";
const at = (s: string) => new Date(s);
function task(id: string, over: Partial<TaskRowLite> = {}): TaskRowLite {
  return {
    id,
    parentId: null,
    milestoneId: null,
    title: `Task ${id}`,
    status: "todo",
    priority: "none",
    size: null,
    estimatePoints: null,
    startDate: null,
    dueDate: null,
    startedAt: null,
    completedAt: null,
    createdAt: at("2026-01-05T09:00:00Z"),
    deletedAt: null,
    blockedReason: null,
    prdSectionId: null,
    assignees: [],
    ...over,
  };
}
const ev = (id: string, taskId: string, kind: string, from: string | null, to: string | null, when: string, extra: Record<string, unknown> = {}) => ({
  id,
  taskId,
  kind,
  fromText: from,
  toText: to,
  fromPerson: null,
  toPerson: null,
  actorUserId: null,
  actorRole: null,
  occurredAt: at(when),
  ...extra,
});

function rows(over: Partial<ProjectRows> = {}): ProjectRows {
  return {
    project: {
      id: P,
      workspaceId: "00000000-0000-4000-8000-0000000000ff",
      name: "p",
      status: "active",
      startDate: "2026-01-05",
      targetDate: "2026-03-27",
      progressMethod: "weighted_effort",
      ownerUserId: null,
      settings: {},
      isDemo: false,
      archivedAt: null,
      createdAt: at("2026-01-05T09:00:00Z"),
      updatedAt: at("2026-01-05T09:00:00Z"),
    },
    workspace: { settings: resolveWorkspaceSettings({}), timezone: "UTC", calibrationFactor: null, calibrationForecasts: 0 },
    tasks: [],
    events: [],
    milestones: [],
    baselines: [],
    holidays: ["2026-01-26"],
    statusUpdates: [],
    ...over,
  };
}

const NOW = at("2026-01-22T18:00:00Z");

describe("trained predictions (MATH_SPEC 28)", () => {
  it("are asked for unless the workspace switched them off, under another input hash and settings key", () => {
    const of = (mlPredictions?: boolean) => {
      const r = rows();
      return { ...r, workspace: { ...r.workspace, settings: resolveWorkspaceSettings(mlPredictions === undefined ? {} : { mlPredictions }) } };
    };
    const [unset, on, off] = [buildFromRows(of()), buildFromRows(of(true)), buildFromRows(of(false))];
    expect([unset, on, off].map((b) => predictionOf(b.input))).toEqual(["ml", "ml", "classic"]);
    expect(inputHash(unset.input)).toBe(inputHash(on.input));
    expect(inputHash(off.input)).not.toBe(inputHash(on.input));
    expect(resolveWorkspaceSettings({ mlPredictions: "no" }).mlPredictions).toBe(true);
  });
});

describe("buildFromRows", () => {
  it("maps statuses, points, dates, methods and settings into reckon.project.v1", () => {
    const r = rows({
      project: { ...rows().project, progressMethod: "milestone_weighted", settings: { staleDays: 7, healthThresholds: { atRiskOverrunPct: 12.5 } } },
      workspace: { settings: resolveWorkspaceSettings({ healthThresholds: { onTrackSpi: 0.9, atRiskSpi: 0.8, atRiskOverrunPct: 10 } }), timezone: "UTC", calibrationFactor: "6/5", calibrationForecasts: 31 },
      tasks: [
        task("a", { status: "backlog", estimatePoints: "2.50", milestoneId: "m1" }),
        task("b", { status: "done", estimatePoints: "3.00", startedAt: at("2026-01-06T10:00:00Z"), completedAt: at("2026-01-08T10:00:00Z"), assignees: ["p2", "p1"] }),
        task("c", { status: "in_review", estimatePoints: null, dueDate: "2026-01-20" }),
      ],
      milestones: [
        { id: "m1", name: "One", dueDate: "2026-01-30", weight: "1.50", position: 0, status: "active" },
        { id: "m2", name: "Two", dueDate: null, weight: "2", position: 1, status: "cancelled" },
      ],
      statusUpdates: [{ id: "s1", authorUserId: null, progressPercent: "42.75", createdAt: at("2026-01-09T12:00:00Z") }],
    });
    const b = buildFromRows(r, { now: NOW });
    const inp = b.input;
    expect(inp.as_of).toBe("2026-01-22");
    expect(inp.project).toEqual({ id: P, start_date: "2026-01-05", target_date: "2026-03-27", progress_method: "milestone" });
    expect(inp.calendar).toEqual({ working_weekdays: [1, 2, 3, 4, 5], holidays: ["2026-01-26"] });
    expect(inp.settings).toEqual({
      health: { spi_on_track: "9/10", spi_at_risk: "4/5", p85_overrun_at_risk: "1/8" },
      stale_days: 7,
      mc: { prediction: "ml", calibration_factor: "6/5" },
    });
    expect(b.calibration).toEqual({ factor: "6/5", source: "workspace", forecasts: 31 });
    const byId = Object.fromEntries((inp.tasks ?? []).map((t) => [t.id, t]));
    expect(byId.a).toMatchObject({ status: "todo", points_c: 250, created_date: "2026-01-05", completed_date: null });
    expect(byId.b).toMatchObject({ status: "done", points_c: 300, started_date: "2026-01-06", completed_date: "2026-01-08", assignees: ["p2", "p1"] });
    expect(byId.c).toMatchObject({ status: "in_review", points_c: null, due_date: "2026-01-20" });
    expect(inp.milestones).toEqual([
      { id: "m1", name: "One", due_date: "2026-01-30", weight: 150, status: "active", order: 0 },
      { id: "m2", name: "Two", due_date: null, weight: 0, status: "cancelled", order: 1 },
    ]);
    expect(inp.status_updates).toEqual([{ date: "2026-01-09", at: "2026-01-09T12:00:00.000Z", progress_pct: 42 }]);
    expect(() => computeProjectMetrics(inp)).not.toThrow();
  });

  it("imputes unestimated baseline tasks with the baseline median and ignores subtasks for it", () => {
    const r = rows({
      tasks: [task("a"), task("b"), task("c"), task("d"), task("s", { parentId: "a" })],
      baselines: [
        {
          id: "b1",
          version: 1,
          reason: null,
          plannedStart: "2026-01-05",
          plannedEnd: "2026-03-27",
          createdAt: at("2026-01-05T09:45:00Z"),
          scope: {
            tasks: [
              { taskId: "a", points: "1.00", dueDate: "2026-01-09", milestoneId: null },
              { taskId: "b", points: "2.00", dueDate: null, milestoneId: null },
              { taskId: "c", points: null, dueDate: null, milestoneId: null },
              { taskId: "d", points: "5.00", dueDate: null, milestoneId: null },
              { taskId: "s", points: "40.00", dueDate: null, milestoneId: null },
            ],
            milestones: [],
          },
        },
      ],
    });
    const b = buildFromRows(r, { now: NOW });
    expect(b.input.baseline).toMatchObject({ id: "b1", created_date: "2026-01-05", start_date: "2026-01-05", target_date: "2026-03-27" });
    expect(b.input.baseline?.tasks?.map((t) => [t.task_id, t.points_c])).toEqual([
      ["a", 100],
      ["b", 200],
      ["c", 200], // median of 1, 2, 5 (the subtask's 40 is not a work item)
      ["d", 500],
      ["s", 4000],
    ]);
  });

  it("converts events (status, estimate, due date, assignee) and replays soft deletes by day", () => {
    const r = rows({
      tasks: [
        task("a", { status: "done", estimatePoints: "5.00", startedAt: at("2026-01-06T09:00:00Z"), completedAt: at("2026-01-12T09:00:00Z") }),
        task("gone", { estimatePoints: "8.00", deletedAt: at("2026-01-15T09:00:00Z") }),
        task("back", { estimatePoints: "1.00" }),
      ],
      events: [
        ev("e1", "a", "status_changed", null, "backlog", "2026-01-05T09:00:00Z"),
        ev("e2", "a", "status_changed", "backlog", "in_progress", "2026-01-06T09:00:00Z"),
        ev("e3", "a", "estimate_changed", "2.5", "5", "2026-01-08T09:00:00Z"),
        ev("e4", "a", "due_changed", null, "2026-01-20", "2026-01-08T10:00:00Z"),
        ev("e5", "a", "assignee_added", null, '{"personId":"p1"}', "2026-01-08T11:00:00Z", { toPerson: "p1" }),
        ev("e6", "a", "status_changed", "in_progress", "done", "2026-01-12T09:00:00Z"),
        ev("e7", "gone", "deleted", "todo", null, "2026-01-15T09:00:00Z"),
        ev("e8", "back", "deleted", "todo", null, "2026-01-07T09:00:00Z"),
        ev("e9", "back", "restored", null, "todo", "2026-01-09T09:00:00Z"),
      ],
    });
    const b = buildFromRows(r, { now: NOW });
    const evs = b.history.base.events ?? [];
    expect(evs.map((e) => [e.type, e.from, e.to, e.date])).toEqual([
      ["status", null, "todo", "2026-01-05"],
      ["status", "todo", "in_progress", "2026-01-06"],
      ["estimate", 250, 500, "2026-01-08"],
      ["due_date", null, "2026-01-20", "2026-01-08"],
      ["assignee", null, "p1", "2026-01-08"],
      ["status", "in_progress", "done", "2026-01-12"],
    ]);
    // Today: the deleted task is gone, the restored one is back.
    expect(b.input.tasks?.map((t) => t.id)).toEqual(["a", "back"]);
    // 7 Jan: "back" was deleted that day; "gone" still existed; "a" was in progress with 2.5 points.
    const d7 = inputAsOf(b.history, "2026-01-07");
    expect(d7.tasks?.map((t) => t.id)).toEqual(["a", "gone"]);
    expect(d7.tasks?.[0]).toMatchObject({ status: "in_progress", points_c: 250, due_date: null, completed_date: null, assignees: [] });
    expect(inputAsOf(b.history, "2026-01-09").tasks?.map((t) => t.id)).toEqual(["a", "gone", "back"]);
    // Hash: equal inputs hash equally; any change moves it.
    expect(buildFromRows(r, { now: NOW }).hash).toBe(b.hash);
    expect(buildFromRows(rows({ ...r, tasks: [...r.tasks.slice(0, 2), task("back", { estimatePoints: "1.01" })] }), { now: NOW }).hash).not.toBe(b.hash);
  });

  it("uses the workspace time zone for every date", () => {
    const r = rows({
      workspace: { settings: resolveWorkspaceSettings({ timezone: "Asia/Kolkata" }), timezone: "Asia/Kolkata", calibrationFactor: null, calibrationForecasts: 0 },
      tasks: [task("a", { status: "done", estimatePoints: "1", completedAt: at("2026-01-07T20:00:00Z"), createdAt: at("2026-01-04T20:00:00Z") })],
    });
    const b = buildFromRows(r, { now: at("2026-01-21T20:00:00Z") });
    expect(b.asOf).toBe("2026-01-22");
    expect(b.input.tasks?.[0]).toMatchObject({ created_date: "2026-01-05", completed_date: "2026-01-08" });
  });
});

describe("buildFromRows: MATH_SPEC 21.0 fields", () => {
  it("passes category, hours in hundredths, recurrence, blocked intervals, person actors and the owner", () => {
    const r = rows({
      project: { ...rows().project, ownerUserId: "u-owner", ownerPersonId: "p-owner" },
      tasks: [
        task("a", { categoryId: "c-build", estimateHours: "2.50", recurrenceId: "r1", status: "in_progress", startedAt: at("2026-01-06T09:00:00Z") }),
        task("b", { estimateHours: null, categoryId: null }),
      ],
      events: [
        ev("e1", "a", "blocked", null, "Waiting on API", "2026-01-07T09:00:00Z", { actorUserId: "u1", actorPersonId: "p1" }),
        ev("e2", "a", "unblocked", "Waiting on API", null, "2026-01-09T09:00:00Z", { actorUserId: "u-owner", actorPersonId: "p-owner" }),
        ev("e3", "a", "title_changed", "x", "y", "2026-01-09T10:00:00Z"),
      ],
    });
    const b = buildFromRows(r, { now: NOW });
    expect(b.input.project.owner_id).toBe("p-owner");
    const [a, bb] = b.input.tasks!;
    expect(a).toMatchObject({ category: "c-build", estimate_hours_c: 250, recurrence_id: "r1" });
    expect(bb).not.toHaveProperty("category");
    expect(bb).not.toHaveProperty("estimate_hours_c");
    expect(bb).not.toHaveProperty("recurrence_id");
    expect(b.input.events!.map(({ type, from, to, actor_id }) => ({ type, from, to, actor_id }))).toEqual([
      { type: "blocked", from: null, to: "Waiting on API", actor_id: "p1" },
      { type: "unblocked", from: "Waiting on API", to: null, actor_id: "p-owner" },
    ]);
    // Without the 21.0 fields the input (and its hash) is what it was before them.
    const plain = buildFromRows(rows({ tasks: [task("x")] }), { now: NOW });
    expect(plain.input.tasks![0]).not.toHaveProperty("category");
    expect(plain.input.project).not.toHaveProperty("owner_id");
  });
});
