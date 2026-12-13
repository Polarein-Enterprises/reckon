import "server-only";
import { eq } from "drizzle-orm";
import {
  medianHalfEven,
  orgLeaderboard,
  projectLeaderboard,
  replayTasks,
  SPEC_VERSION,
  type BoardInput,
  type BoardResult,
  type BoardRow,
  type EffortProjectInput,
} from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { taskCategories } from "../../db/schema";
import { invalid, notFound, ServiceError } from "../result";
import { assertCanRead, assertCanWorkspace } from "./authz";
import type { BoardDTO, StandingDTO, StandingRowDTO } from "./contribution-types";
import { memoized } from "./measure-cache";
import { periodInput, type PeriodInput } from "./score";
import { asOfFor, engineProjects, LEAD_ROLES, loadScoreData, localDate, monthOf, monthPeriod, personOfUser, type Period, type ScoreData } from "./score-input";
import type { Ctx } from "./types";

/**
 * Organisation and project boards (MATH_SPEC 26.4-26.6) and a person's own standing.
 *
 * Access (26.7, owner rule): the organisation board is for founders; a project board for founders and that project's
 * leads (project_leads); anyone else (not a guest) sees only their own row (`getMyOrgStanding`). The engine always
 * ranks everyone; the DTO of a non-founder is cut to the caller's own row here, in the service.
 *
 * Cache: the board takes ~1.3 s for 56 people (bootstrap intervals). It is memoised by the hash of its full input
 * (measure-cache), which contains every task, event, rating and GitHub stat it reads plus the spec version, so a task
 * change or new GitHub stats give a new key and an unchanged workspace a hit. `as_of_at` is the current hour.
 */

/* ------------------------------------------------------------------ shared helpers */

const HOUR_MS = 3_600_000;

/**
 * The instant boards and contribution are computed at: the start of the current hour, so the input (and its cache key)
 * stays equal within an hour.
 * ponytail: a task done 24 h ago starts earning up to an hour late; key on its exact earn time if that ever matters.
 */
export const hourOf = (now: Date) => new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);

/** Projects whose work informs pace and the boards: not archived, not cancelled. */
export const isActiveProject = (p: ScoreData["projects"][number]) => !p.archivedAt && p.status !== "cancelled";

/** Founders see everything; a project lead sees everything on the projects they lead. */
export function seesAllRows(data: ScoreData, ctx: Ctx, projectId: string): boolean {
  return ctx.role === "founder" || (data.projectLeads ?? []).some((l) => l.projectId === projectId && l.userId === ctx.userId);
}

export function resolveBoardPeriod(input: PeriodInput | undefined, now: Date, tz: string): Period {
  const parsed = periodInput.safeParse(input ?? {});
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "That period is not valid.");
  const v = parsed.data;
  if (v.start && v.end) return { start: v.start, end: v.end };
  return monthPeriod(v.month ?? monthOf(localDate(now, tz)));
}

/** Default category -> role family by category name (MATH_SPEC 26.4); research, review and other follow the person. */
const FAMILY_BY_NAME: Record<string, string> = {
  build: "engineering",
  fix: "engineering",
  design: "design",
  write: "writing",
  operate: "operations",
  support: "operations",
};

export function categoryFamilies(categories: { id: string; name: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of categories) {
    const fam = FAMILY_BY_NAME[c.name.trim().toLowerCase()];
    if (fam) out[c.id] = fam;
  }
  return out;
}

/* ------------------------------------------------------------------ input */

/**
 * `reckon.org_leaderboard.v1` for a period (pure). Past periods are replayed to their last day, as scores are. Every
 * person of the workspace is listed with their role family; `available_days` is left to the engine (working days in
 * the period up to as_of: Reckon records no leave).
 */
export function buildBoardInput(data: ScoreData, period: Period, now: Date, categories: { id: string; name: string }[]): BoardInput {
  const tz = data.settings.timezone;
  const at = hourOf(now);
  const { asOf, asOfAt } = asOfFor(period, at, tz);
  const replay = asOf < localDate(at, tz);
  const { eventsByProject, taskInputs } = engineProjects(data);
  const personOf = personOfUser(data);
  const projects: (EffortProjectInput & { id: string })[] = data.projects.filter(isActiveProject).map((p) => {
    const evs = eventsByProject.get(p.id) ?? [];
    const tasks = taskInputs.get(p.id) ?? [];
    return {
      id: p.id,
      owner_id: personOf(p.ownerUserId),
      tasks: replay ? replayTasks(tasks, evs, asOf) : tasks,
      events: replay ? evs.filter((e) => e.date <= asOf) : evs,
    };
  });
  return {
    schema: "reckon.org_leaderboard.v1",
    period: { start: period.start, end: period.end },
    as_of: asOf,
    as_of_at: asOfAt.toISOString(),
    calendar: { working_weekdays: data.settings.workingWeekdays, holidays: data.holidays },
    lead_roles: LEAD_ROLES,
    projects,
    people: data.people.map((p) => ({ id: p.id, role_family: p.roleFamily?.trim() || null })),
    category_families: categoryFamilies(categories),
  };
}

export async function loadCategories(tx: Tx, workspaceId: string) {
  return tx.select({ id: taskCategories.id, name: taskCategories.name }).from(taskCategories).where(eq(taskCategories.workspaceId, workspaceId));
}

/** The organisation board, memoised by its input. */
export function computeOrgBoard(input: BoardInput): BoardResult {
  return memoized("org_board", input, () => orgLeaderboard(input)).value;
}

/* ------------------------------------------------------------------ DTOs */

export function standingRow(r: BoardRow, visible: boolean): StandingRowDTO {
  const ranked = visible && r.eligible;
  return {
    rank: ranked ? r.rank : null,
    scoreDisplay: ranked ? r.score_display : null,
    interval: r.interval_80,
    components: r.components,
    componentValues: r.component_values,
    normalisedBy: r.normalised_by,
    roleFamily: r.role_family,
    roleFamilySource: r.role_family_source,
    eligible: r.eligible,
    reason: r.reason,
    tasksCounted: r.tasks_counted,
    availableDays: r.available_days,
    deliveredCu: r.delivered_cu,
    helpGiven: r.help_given,
    outputDisplay: r.output_display,
    efficiencyDisplay: r.efficiency_display,
  };
}

/** People with a shown score and their median (half to even, MATH_SPEC 3.2): the dashboard line, not the client's job. */
export function boardSummary(b: Pick<BoardResult, "visible" | "rows">): BoardDTO["summary"] {
  const scores = b.rows.flatMap((r) => (b.visible && r.eligible && r.score_display !== null ? [r.score_display] : []));
  return { ranked: scores.length, medianScore: scores.length ? medianHalfEven(scores) : null };
}

function boardDto(data: ScoreData, ctx: Ctx, b: BoardResult, projectId: string | null): BoardDTO {
  const names = new Map(data.people.map((p) => [p.id, p]));
  return {
    summary: boardSummary(b),
    period: b.period,
    asOf: b.as_of,
    specVersion: SPEC_VERSION,
    projectId,
    visible: b.visible,
    eligible: b.eligible,
    weights: b.weights,
    periodElapsed: b.period_elapsed,
    groups: b.groups.map((g) => ({ key: g.key, normalisedBy: g.normalised_by, roleFamily: g.role_family, size: g.people.length })),
    rows: b.rows.map((r) => ({
      ...standingRow(r, b.visible),
      personId: r.person_id,
      displayName: names.get(r.person_id)?.displayName ?? "Unknown",
      isYou: names.get(r.person_id)?.userId === ctx.userId,
      group: r.group,
    })),
  };
}

/** The caller's own standing on an already computed board. */
export function standingOf(data: ScoreData, ctx: Ctx, b: BoardResult): StandingDTO {
  const me = personOfUser(data)(ctx.userId);
  const r = me ? b.rows.find((x) => x.person_id === me) : undefined;
  return { period: b.period, asOf: b.as_of, visible: b.visible, eligible: b.eligible, row: r ? standingRow(r, b.visible) : null };
}

/* ------------------------------------------------------------------ services */

export interface BoardOpts {
  now?: Date;
  data?: ScoreData;
}

const noGuests = (ctx: Ctx) => {
  if (ctx.role === "guest") throw new ServiceError("forbidden", "Standings are for members of the workspace.");
};

/** Organisation board: founders only. */
export async function getOrgBoard(tx: Tx, ctx: Ctx, input: { period?: PeriodInput } = {}, opts: BoardOpts = {}): Promise<BoardDTO> {
  assertCanWorkspace(ctx, "score.viewOthers");
  const now = opts.now ?? new Date();
  const data = opts.data ?? (await loadScoreData(tx, ctx.workspaceId));
  const period = resolveBoardPeriod(input.period, now, data.settings.timezone);
  const b = computeOrgBoard(buildBoardInput(data, period, now, await loadCategories(tx, ctx.workspaceId)));
  return boardDto(data, ctx, b, null);
}

/** Project board (26.5): founders and the project's leads. */
export async function getProjectBoard(tx: Tx, ctx: Ctx, projectId: string, input: { period?: PeriodInput } = {}, opts: BoardOpts = {}): Promise<BoardDTO> {
  await assertCanRead(tx, ctx, projectId);
  const now = opts.now ?? new Date();
  const data = opts.data ?? (await loadScoreData(tx, ctx.workspaceId));
  if (!data.projects.some((p) => p.id === projectId)) throw notFound("Project");
  if (!seesAllRows(data, ctx, projectId)) throw new ServiceError("forbidden", "The project board is for founders and the project's lead.");
  const period = resolveBoardPeriod(input.period, now, data.settings.timezone);
  const base = buildBoardInput(data, period, now, await loadCategories(tx, ctx.workspaceId));
  const pin = { ...base, schema: "reckon.project_leaderboard.v1" as const, project_id: projectId };
  const b = memoized("project_board", pin, () => projectLeaderboard(pin)).value;
  return boardDto(data, ctx, b, projectId);
}

/** The caller's own row of the organisation board (any member; never anyone else's row). */
export async function getMyOrgStanding(tx: Tx, ctx: Ctx, input: { period?: PeriodInput } = {}, opts: BoardOpts = {}): Promise<StandingDTO> {
  noGuests(ctx);
  const now = opts.now ?? new Date();
  const data = opts.data ?? (await loadScoreData(tx, ctx.workspaceId));
  const period = resolveBoardPeriod(input.period, now, data.settings.timezone);
  const b = computeOrgBoard(buildBoardInput(data, period, now, await loadCategories(tx, ctx.workspaceId)));
  return standingOf(data, ctx, b);
}
