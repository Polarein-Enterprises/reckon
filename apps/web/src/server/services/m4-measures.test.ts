import { MILESTONE_FACTOR, milestoneForecast, workloadBalance, workspaceFactor, type ForecastRecord, type TaskChanceRow } from "@reckon/metrics";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import { balanceInput, workloadBalanceDTO, type TeamPersonDTO } from "./assignments";
import { buildFromRows, type ProjectRows, type TaskRowLite } from "./metrics-input";
import { DEFAULT_MILESTONE_FACTOR, fitMilestoneFactor, milestoneFinishes } from "./milestone-outcomes";
import { dueChanceDTO } from "./project-measures";

/* Pure parts of M4-SVC; the database round trips are in test/integration/m4-measures.test.ts. */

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
    estimatePoints: "1.00",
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
function rows(over: Partial<ProjectRows> = {}): ProjectRows {
  return {
    project: {
      id: P,
      workspaceId: "00000000-0000-4000-8000-0000000000ff",
      name: "p",
      status: "active",
      startDate: "2026-01-05",
      targetDate: null,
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
    holidays: [],
    statusUpdates: [],
    ...over,
  };
}

describe("metrics input for 19.3 and 20.3", () => {
  it("passes task dependencies and the workspace milestone factor to the engine; default factor from the engine", () => {
    const base = rows({
      tasks: [task("a"), task("b")],
      dependencies: [{ taskId: "b", dependsOnTaskId: "a" }],
      milestones: [{ id: "m1", name: "One", dueDate: "2026-02-27", weight: "1", position: 0, status: "active" }],
    });
    const b = buildFromRows(base, { now: at("2026-01-22T18:00:00Z") });
    expect(b.input.dependencies).toEqual([{ task_id: "b", depends_on_task_id: "a" }]);
    expect(b.input.settings?.mc?.milestone_factor).toBeUndefined();
    expect(b.milestoneCalibration).toEqual({ factor: null, source: "default", forecasts: 0 });
    expect(DEFAULT_MILESTONE_FACTOR).toBe(MILESTONE_FACTOR.toString());

    const ws = { ...base.workspace, milestoneFactor: "7/4", milestoneForecasts: 33 };
    const w = buildFromRows({ ...base, workspace: ws }, { now: at("2026-01-22T18:00:00Z") });
    expect(w.input.settings?.mc?.milestone_factor).toBe("7/4");
    expect(w.milestoneCalibration).toEqual({ factor: "7/4", source: "workspace", forecasts: 33 });
    // A different factor is a different input: the cache key changes.
    expect(w.hash).not.toBe(b.hash);
    expect(() => milestoneForecast(w.input)).not.toThrow();
  });
});

describe("milestone outcomes", () => {
  it("a milestone finishes on its last completion once every work item is done; empty and cancelled ones never do", () => {
    const input = {
      schema: "reckon.project.v1" as const,
      as_of: "2026-03-02",
      project: { id: P },
      milestones: [{ id: "m1" }, { id: "m2" }, { id: "m3" }, { id: "m4" }],
      tasks: [
        { id: "a", status: "done", milestone_id: "m1", created_date: "2026-01-05", completed_date: "2026-02-10" },
        { id: "b", status: "done", milestone_id: "m1", created_date: "2026-01-05", completed_date: "2026-02-20" },
        // a subtask still open does not hold its milestone; a cancelled item does not count
        { id: "b1", parent_id: "b", status: "todo", milestone_id: "m1", created_date: "2026-01-05" },
        { id: "c", status: "cancelled", milestone_id: "m1", created_date: "2026-01-05" },
        { id: "d", status: "done", milestone_id: "m2", created_date: "2026-01-05", completed_date: "2026-02-11" },
        { id: "e", status: "in_progress", milestone_id: "m2", created_date: "2026-01-05", started_date: "2026-02-12" },
        { id: "f", status: "done", milestone_id: "m4", created_date: "2026-01-05", completed_date: "2026-02-12" },
      ],
    };
    const out = milestoneFinishes(input as never, new Set(["m4"]));
    expect(Object.fromEntries(out)).toEqual({ m1: "2026-02-20", m2: null, m3: null, m4: null });
  });

  it("fits the factor with the engine's 7.6 rule and raises a fit below 1 to 1 (the engine rejects less)", () => {
    const rec = (i: number, days: number): ForecastRecord => ({
      project_id: `p${i % 5}`,
      made_on: "2026-01-05",
      p85_date: "2026-02-02",
      p85_days_raw: 20,
      actual_finish: "2026-03-02",
      actual_days: days,
    });
    const few = Array.from({ length: 29 }, (_, i) => rec(i, 30));
    expect(fitMilestoneFactor(few)).toEqual({ factor: null, fitted: null, forecasts: 29, projects: 5 });

    const late = Array.from({ length: 30 }, (_, i) => rec(i, 20 + i));
    const fit = fitMilestoneFactor(late);
    expect(fit.fitted).toBe(workspaceFactor(late));
    expect(fit.factor).toBe(fit.fitted);
    expect(fit).toMatchObject({ forecasts: 30, projects: 5 });

    const early = Array.from({ length: 30 }, (_, i) => rec(i, 4));
    expect(fitMilestoneFactor(early)).toEqual({ factor: "1", fitted: "1/2", forecasts: 30, projects: 5 });
  });
});

describe("19.1 band first", () => {
  it("leads with the band; the percentage is only in the explanation", () => {
    const row: TaskChanceRow = {
      task_id: "t",
      size_class: "M",
      age_days: 4,
      due_date: "2026-03-06",
      remaining_days: 5,
      source: "workspace",
      completed_in_sample: 12,
      open_in_sample: 3,
      longer_than_age: 9,
      chance: { exact: "16/25", display: 64, text: "64%" } as never,
      band: "toss_up",
      interval: { lo: "2/5", hi: "22/25", lo_display: 40, hi_display: 88 },
      status: "estimated",
    };
    const d = dueChanceDTO(row);
    expect(d).toMatchObject({ band: "toss_up", bandLabel: "Possible", text: "Possible to finish by its due date", chanceText: "about 64%" });
    expect(d.text).not.toMatch(/%/);
    expect(d.explanation).toContain("across the workspace");
    expect(d.explanation).toContain("between 40% and 88%");
    expect(dueChanceDTO({ ...row, status: "overdue", band: null, chance: null, interval: null })).toMatchObject({ bandLabel: null, text: "Past its due date", explanation: null });
  });
});

describe("20.1 workload balance on /team", () => {
  const person = (id: string, days: string | null, role: TeamPersonDTO["role"], projects = 1): TeamPersonDTO =>
    ({
      personId: id,
      displayName: `Name ${id}`,
      userId: null,
      email: null,
      role,
      projects: Array.from({ length: projects }, () => ({})) as never,
      openItems: 0,
      load: { days, display: null, text: "", bindingProjectId: null, bindingProjectName: null, projectsWithOpenWork: 0, unpacedProjects: 0 },
    }) as TeamPersonDTO;

  it("the spec example: loads 13, 6, 0, 2 and one without pace give G = 43/84, concentrated", () => {
    const team = [
      person("u1", "13/1", null),
      person("u2", "6/1", "member"),
      person("u3", "0/1", "member", 0),
      person("u4", "2/1", null),
      person("u5", null, "member"),
      // neither a member nor on any active project: not active
      person("u6", "0/1", null, 0),
      person("g1", "0/1", "guest", 0),
    ];
    const inp = balanceInput(team);
    expect(inp.map((p) => p.person_id)).toEqual(["u1", "u2", "u3", "u4", "u5"]);
    const r = workloadBalance({ people: inp });
    expect(r.gini).toBe("43/84");
    const dto = workloadBalanceDTO(r, new Map(team.map((p) => [p.personId, p.displayName])));
    expect(dto).toMatchObject({
      peopleCounted: 4,
      giniDisplay: "0.51",
      label: "concentrated",
      mostLoaded: { personId: "u1", displayName: "Name u1" },
      peopleWithoutPace: [{ personId: "u5", displayName: "Name u5" }],
      text: "Work is concentrated across 4 people (Gini 0.51); Name u1 carries the most",
    });
    expect(dto.status).toMatchObject({ available: true, minimum: { met: true, need: 3, have: 4, unit: "people" } });
  });
});
