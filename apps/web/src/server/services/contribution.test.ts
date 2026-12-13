import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { projectContribution, type CodeStats, type ContributionInput, type TaskInput } from "@reckon/metrics";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import { categoryFamilies, hourOf } from "./boards";
import { buildContributionInput } from "./contribution";
import type { ScoreData } from "./score-input";

/**
 * Golden pass-through (E5): each contribution golden of packages/metrics (MATH_SPEC 26.1) is turned into the rows
 * `loadScoreData` returns, run through `buildContributionInput` and the engine, and must give the golden output exactly.
 */

const GOLDEN = path.resolve(__dirname, "../../../../../packages/metrics/test/golden");
const USER = (person: string) => `user-${person}`;

function rowsFromGolden(inp: ContributionInput): ScoreData {
  const pj = inp.project;
  const tasks = pj.tasks as TaskInput[];
  // `people` of a golden are people on the project without work: here they are its leads.
  const leads = inp.people ?? [];
  const people = new Set<string>(leads);
  if (pj.owner_id) people.add(pj.owner_id);
  for (const t of tasks) for (const a of t.assignees ?? []) people.add(a);
  const code: NonNullable<ScoreData["code"]> = [];
  const full = (c: CodeStats) => ({ additions: 0, deletions: 0, generated_lines: 0, files: 0, commits: 0, prs_merged: 0, ...c });
  for (const t of tasks) for (const [personId, c] of Object.entries(t.code ?? {})) code.push({ projectId: pj.id, taskId: t.id, personId, stats: full(c) });
  for (const [personId, c] of Object.entries(pj.code_unlinked ?? {})) {
    people.add(personId);
    code.push({ projectId: pj.id, taskId: null, personId, stats: full(c) });
  }
  const optDate = (s: string | null | undefined) => (s ? new Date(s) : null);
  return {
    workspaceId: "ws",
    settings: resolveWorkspaceSettings({ timezone: "UTC", workingWeekdays: inp.calendar?.working_weekdays }),
    holidays: [...(inp.calendar?.holidays ?? [])],
    projects: [{ id: pj.id, name: "Golden", ownerUserId: pj.owner_id ? USER(pj.owner_id) : null, status: "active", archivedAt: null }],
    people: [...people].sort().map((id) => ({ id, userId: USER(id), displayName: id, roleFamily: null })),
    roleByUser: new Map([...people].map((id) => [USER(id), "member"])),
    tasks: tasks.map((t) => ({
      id: t.id,
      projectId: pj.id,
      parentId: t.parent_id ?? null,
      milestoneId: t.milestone_id ?? null,
      title: t.title ?? t.id,
      status: t.status,
      size: t.size ?? null,
      estimatePoints: t.points_c == null ? null : String(t.points_c / 100),
      createdAt: new Date(t.created_at as string),
      startedAt: optDate(t.started_at),
      completedAt: optDate(t.completed_at),
      dueDate: t.due_date ?? null,
      difficulty: t.difficulty ?? null,
      difficultySource: t.difficulty_source ?? null,
      aiLeverage: t.ai_leverage ?? null,
      revisions: t.revisions ?? null,
    })),
    assignees: new Map(tasks.map((t) => [t.id, [...(t.assignees ?? [])]])),
    events: [],
    checkins: [],
    code,
    projectLeads: leads.map((p) => ({ projectId: pj.id, userId: USER(p) })),
  };
}

const cases = readdirSync(GOLDEN)
  .filter((f) => f.startsWith("contrib_"))
  .map((f) => JSON.parse(readFileSync(path.join(GOLDEN, f), "utf8")) as { id: string; input: ContributionInput; expected: unknown })
  // The app computes all time (no period) as of now; event logs are covered by the integration tests.
  .filter((g) => !g.input.period && !(g.input.project.events ?? []).length && !g.input.context_projects?.length);

describe("contribution input builder: golden pass-through (MATH_SPEC 26.1)", () => {
  it("covers most contribution goldens", () => expect(cases.length).toBeGreaterThanOrEqual(9));
  for (const g of cases) {
    it(g.id, () => {
      const now = new Date(g.input.as_of_at);
      expect(hourOf(now).getTime()).toBe(now.getTime()); // goldens are read on the hour
      const built = buildContributionInput(rowsFromGolden(g.input), g.input.project.id, now);
      expect(built.as_of).toBe(g.input.as_of);
      expect(projectContribution(built)).toEqual(g.expected);
    });
  }
});

describe("default role families (MATH_SPEC 26.4)", () => {
  it("maps the default categories by name; research, review and other follow the person", () => {
    const cats = ["Build", "Fix", "Design", "Write", "Research", "Review", "Operate", "Support", "Other"].map((name, i) => ({ id: `c${i}`, name }));
    expect(categoryFamilies(cats)).toEqual({ c0: "engineering", c1: "engineering", c2: "design", c3: "writing", c6: "operations", c7: "operations" });
  });
});
