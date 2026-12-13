import "server-only";
import { projectContribution, SPEC_VERSION, type ContributionInput, type ContributionPerson, type ContributionResult } from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { notFound } from "../result";
import { assertCanRead } from "./authz";
import { buildBoardInput, computeOrgBoard, hourOf, isActiveProject, loadCategories, resolveBoardPeriod, seesAllRows, standingOf } from "./boards";
import type { ContributionRowDTO, MyContributionDTO, ProjectContributionDTO, ProjectProgressDTO } from "./contribution-types";
import { getProjectMetrics } from "./forecast";
import { memoized } from "./measure-cache";
import { engineProjects, LEAD_ROLES, loadScoreData, localDate, personOfUser, type ScoreData } from "./score-input";
import type { Ctx } from "./types";

/**
 * Project contribution (MATH_SPEC 26.1) and a member's own view of it (26.7, E10).
 *
 * Access, enforced here: anyone who can read the project gets its overall progress, totals and the names of the people
 * on it; founders and the project's leads get every row; everyone else gets only their own row and their own delivered
 * tasks. The engine output (which has every row) never leaves this module.
 *
 * Input: the project plus every other active project of the workspace as `context_projects`, so each person's pace
 * matches the boards (26.1). Built from `loadScoreData`, the loader scores use; memoised by the full input hash.
 */

/** `reckon.contribution.v1` for one project (pure). As of the current hour (see boards.ts `hourOf`). */
export function buildContributionInput(data: ScoreData, projectId: string, now: Date): ContributionInput {
  const target = data.projects.find((p) => p.id === projectId);
  if (!target) throw notFound("Project");
  const at = hourOf(now);
  const { eventsByProject, taskInputs, unlinkedCode } = engineProjects(data);
  const personOf = personOfUser(data);
  const proj = (p: ScoreData["projects"][number]) => ({
    id: p.id,
    owner_id: personOf(p.ownerUserId),
    tasks: taskInputs.get(p.id) ?? [],
    events: eventsByProject.get(p.id) ?? [],
  });
  const unlinked = unlinkedCode.get(projectId);
  // People on the project with nothing assigned now still get a (zero) row: its leads and anyone ever assigned there.
  const onProject = new Set<string>();
  for (const u of (data.projectLeads ?? []).filter((l) => l.projectId === projectId).map((l) => l.userId)) {
    const pid = personOf(u);
    if (pid) onProject.add(pid);
  }
  for (const e of eventsByProject.get(projectId) ?? []) {
    if (e.type !== "assignee") continue;
    for (const v of [e.from, e.to]) if (typeof v === "string") onProject.add(v);
  }
  return {
    schema: "reckon.contribution.v1",
    project: { ...proj(target), ...(unlinked ? { code_unlinked: unlinked } : {}) },
    context_projects: data.projects.filter((p) => p.id !== projectId && isActiveProject(p)).map(proj),
    as_of: localDate(at, data.settings.timezone),
    as_of_at: at.toISOString(),
    calendar: { working_weekdays: data.settings.workingWeekdays, holidays: data.holidays },
    lead_roles: LEAD_ROLES,
    ...(onProject.size ? { people: [...onProject].sort() } : {}),
  };
}

export function computeContribution(input: ContributionInput): ContributionResult {
  return memoized("contribution", input, () => projectContribution(input)).value;
}

function rowDto(p: ContributionPerson, names: Map<string, { displayName: string; userId: string | null }>, userId: string): ContributionRowDTO {
  const who = names.get(p.person_id);
  return {
    personId: p.person_id,
    displayName: who?.displayName ?? "Unknown",
    isYou: who?.userId === userId,
    earnedCu: p.earned_cu,
    plannedCu: p.planned_cu,
    share: p.share,
    percent: p.percent,
    expectedShare: p.expected_share,
    expectedPercent: p.expected_percent,
    tasksDone: p.tasks_done,
    ratedCu: p.rated_cu,
    unlinkedCodeBonusCu: p.unlinked_code_bonus_cu,
    byDifficultyBand: p.by_difficulty_band,
    evidence: p.evidence,
    confidence: p.confidence,
    pace: p.pace,
  };
}

async function progressOf(tx: Tx, projectId: string, now: Date): Promise<ProjectProgressDTO | null> {
  const { summary } = await getProjectMetrics(tx, projectId, { persist: false, now });
  return summary.items > 0 ? { bp: summary.progress.bp, display: summary.progress.display, text: summary.progress.text } : null;
}

export interface ContributionOpts {
  now?: Date;
  data?: ScoreData;
}

interface Computed {
  data: ScoreData;
  result: ContributionResult;
  names: Map<string, { displayName: string; userId: string | null }>;
  me: string | null;
  projectName: string;
  progress: ProjectProgressDTO | null;
  asOf: string;
}

async function compute(tx: Tx, ctx: Ctx, projectId: string, opts: ContributionOpts): Promise<Computed> {
  await assertCanRead(tx, ctx, projectId);
  const now = opts.now ?? new Date();
  const data = opts.data ?? (await loadScoreData(tx, ctx.workspaceId));
  const input = buildContributionInput(data, projectId, now);
  const result = computeContribution(input);
  return {
    data,
    result,
    names: new Map(data.people.map((p) => [p.id, { displayName: p.displayName, userId: p.userId }])),
    me: personOfUser(data)(ctx.userId),
    projectName: data.projects.find((p) => p.id === projectId)?.name ?? "",
    progress: await progressOf(tx, projectId, now),
    asOf: input.as_of,
  };
}

/** 26.1 for one project. Founders and the project's leads: every row; anyone else: their own row only. */
export async function getProjectContribution(tx: Tx, ctx: Ctx, projectId: string, opts: ContributionOpts = {}): Promise<ProjectContributionDTO> {
  const c = await compute(tx, ctx, projectId, opts);
  const all = seesAllRows(c.data, ctx, projectId);
  const visible = all ? c.result.people : c.result.people.filter((p) => p.person_id === c.me);
  return {
    projectId,
    projectName: c.projectName,
    asOf: c.asOf,
    specVersion: SPEC_VERSION,
    access: all ? "all" : "own",
    progress: c.progress,
    available: c.result.available,
    reason: c.result.reason,
    totals: c.result.totals,
    members: c.result.people
      .map((p) => ({ personId: p.person_id, displayName: c.names.get(p.person_id)?.displayName ?? "Unknown", isYou: p.person_id === c.me }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.personId.localeCompare(b.personId)),
    rows: visible.map((p) => rowDto(p, c.names, ctx.userId)),
    waitingCount: c.result.waiting_24h.length,
  };
}

/** The caller's own view of a project: expected vs earned share, own delivered tasks, own score and efficiency. */
export async function getMyContribution(tx: Tx, ctx: Ctx, projectId: string, opts: ContributionOpts = {}): Promise<MyContributionDTO> {
  const now = opts.now ?? new Date();
  const c = await compute(tx, ctx, projectId, { ...opts, now });
  const mine = c.me ? c.result.people.find((p) => p.person_id === c.me) : undefined;
  const titles = new Map(c.data.tasks.map((t) => [t.id, t.title]));
  const tasks = c.me
    ? c.result.tasks
        .filter((t) => t.assignees.includes(c.me as string))
        .map((t) => ({
          taskId: t.task_id,
          title: titles.get(t.task_id) ?? "Untitled",
          shared: t.assignees.length > 1,
          effortCu: t.effort.effort_cu,
          band: t.effort.band,
          effort: t.effort,
          assessment: t.assessment,
        }))
    : [];
  let standing: MyContributionDTO["standing"] = null;
  if (ctx.role !== "guest") {
    const period = resolveBoardPeriod(undefined, now, c.data.settings.timezone);
    const board = computeOrgBoard(buildBoardInput(c.data, period, now, await loadCategories(tx, ctx.workspaceId)));
    standing = standingOf(c.data, ctx, board);
  }
  return {
    projectId,
    projectName: c.projectName,
    asOf: c.asOf,
    specVersion: SPEC_VERSION,
    progress: c.progress,
    totals: c.result.totals,
    row: mine ? rowDto(mine, c.names, ctx.userId) : null,
    tasks,
    standing,
  };
}
