import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  SPEC_VERSION,
  UNCATEGORISED,
  analysePerson,
  analyseTeam,
  cumulativeFlow,
  littlesLaw,
  timeInStatus,
  waitTimes,
  type Measure,
  type PersonAnalysisInput,
  type ProjectInput,
  type TeamAnalysisInput,
  type WorkTasksInput,
} from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { people, projectLeads, projects, taskCategories, workspaces } from "../../db/schema";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import { can } from "../auth/permissions";
import { invalid, notFound, ServiceError } from "../result";
import {
  PERSON_MEASURE_ORDER,
  PROJECT_FLOW_ORDER,
  TEAM_MEASURE_ORDER,
  type AnalysisMeasureDTO,
  type AnalysisNamesDTO,
  type PersonAnalysisDTO,
  type PersonMeasureKey,
  type ProjectFlowDTO,
  type ProjectFlowMeasureKey,
  type TeamAnalysisDTO,
  type TeamMeasureKey,
} from "./analysis-types";
import { assertPhase2 } from "./assignments";
import { assertCanRead, assertCanWorkspace } from "./authz";
import { measureKey, memoized } from "./measure-cache";
import { buildProjectInput, type BuiltInput } from "./metrics-input";
import { HOW as SIGNAL_HOW } from "./person-signals";
import { frozenScorePoints, loadScoreSource, periodInput, scoreInputOf, type PeriodInput } from "./score";
import { asOfFor, localDate, monthOf, monthPeriod, type Period } from "./score-input";
import type { Ctx } from "./types";

export type * from "./analysis-types";

/**
 * Work analysis (MATH_SPEC 21-23) for the app: `analysePerson`, `analyseTeam` and a project's flow measures, on
 * engine inputs built from the database by the same code as the project page (`buildProjectInput`) and the score page
 * (`scoreInputOf`). The services only choose the inputs, check who may see what, name ids and add plain words; every
 * number is the engine's (`result` is its output unchanged).
 *
 * Who sees what (DECISIONS.md, "Work analysis access"):
 * - a person's analysis: their own always, every measure (24.4); someone else's only with `score.viewOthers`
 *   (founders) and Phase 2 on, like the founders' score view;
 * - team analysis: founders and admins for any projects; a project lead (project_leads, Phase 2) for the projects
 *   they lead; nobody else;
 * - project flow: anyone who can read the project.
 *
 * Cache: results are memoized in-process under `measureKey` of the input (engine and spec versions included); the
 * person and team keys use the projects' input hashes, so an equal key means an equal input.
 */

const ACTIVE_STATUSES = new Set(["planning", "active", "paused"]);
const WINDOW_DAYS = 90;

/* ------------------------------------------------------------------ copy */

const LABELS: Record<string, string> = {
  score: "Score",
  score_interval: "Score range",
  load: "Load",
  estimation_bias: "Estimates against actual time",
  flow_efficiency: "Flow efficiency",
  control_chart: "Score trend check",
  throughput_per_active_day: "Delivered per active day",
  effort_basis: "How effort is measured",
  time_in_status: "Time in status",
  bottleneck: "Where work waits",
  wait_times: "Pickup, blocked and review times",
  focus: "Focus",
  commitment: "Done when due",
  effort_mix: "Where effort went",
  collaboration: "Collaboration",
  workload_balance: "Workload balance",
  bus_factor: "Bus factor",
  data_quality: "Status data check",
  cumulative_flow: "Cumulative flow",
  littles_law: "Status data check",
};

const HOW: Record<string, string> = {
  score:
    "The period score from 0 to 100, as on the score page: each task due in the period is scored on delivery, reliability, estimate accuracy, quality and collaboration, by your share of its effort, and the components are weighted as the workspace sets them.",
  score_interval: SIGNAL_HOW.interval,
  load: "Your open work in each active project divided by your finishing pace there over the last 30 working days, in working days; the largest project figure is shown.",
  estimation_bias: SIGNAL_HOW.bias,
  flow_efficiency: SIGNAL_HOW.flow,
  control_chart: SIGNAL_HOW.trend,
  throughput_per_active_day: SIGNAL_HOW.throughput,
  effort_basis:
    "Each project measures effort in points, sizes, hours or task counts, whichever its tasks carry most completely. Within a project, a category with at least 5 sized items gets its own scale, so one kind of work is not measured against another.",
  time_in_status:
    "For items finished in the last 90 days: the working days from when each became someone's work to when it was done, split into waiting to start, in progress, blocked, in review and other, then added up.",
  bottleneck:
    "Of the working days finished items spent not being worked on (waiting to start, blocked or in review), the place that holds the most. No bottleneck is named when there is no waiting or two places tie.",
  wait_times:
    "Working days from ready to first start (pickup), from blocked to unblocked, and from entering review to leaving it, for each wait that ended in the last 90 days. Half are within the first number, 85% within the second. Needs at least 5 of a kind; recurring tasks are left out of pickup.",
  focus:
    "How many of your tasks were in progress at once on a typical working day in the last 90 days, how many projects you worked on in a typical active week, and how spread your finished work was across projects and categories.",
  commitment:
    "For each of the last complete weeks: the work that was due that week (as the due dates stood when the week began) and how much of it was done by the week's end.",
  effort_mix:
    "Effort units of the work finished in the last 90 days, by project and by category, as shares that add up to 100%. Shared tasks count by each person's share.",
  collaboration:
    "Help between people in the last 90 days: reviews of someone else's task, blockers cleared on someone else's task, and tasks shared with others. It describes how work connects, not how much anyone did.",
  workload_balance:
    "How evenly open work is spread across the team, from each person's load (a Gini coefficient: 0 is perfectly even). Needs at least 3 people.",
  bus_factor:
    "The fewest people who delivered half of a project's finished work in the last 90 days; the lowest across the projects is shown. Needs at least 5 finished items in a project.",
  data_quality:
    "Little's law check per project: average work in progress against the finish rate times the average cycle time over the throughput window. Far apart means tasks are not moved on the board when the work moves.",
  cumulative_flow:
    "For each working day of the throughput window, how many items were to do, blocked, in progress, in review and done at the end of the day, with the weekly arrival and finish rates.",
  littles_law:
    "Average work in progress against the finish rate times the average cycle time over the throughput window. Between two thirds and one and a half is consistent; outside that, tasks are probably not moved on the board when the work moves. Needs 20 working days and 10 finished items.",
};

const REASONS: Record<string, string> = {
  no_tasks: "No tasks count toward a score in this period yet.",
  too_early: "Fewer than 5 tasks count so far this period, so the score is held back.",
  no_score: "There is no score for this period, so there is no range around it.",
  too_few_tasks: "The range needs at least 5 counted tasks.",
  not_enough_tasks: "Needs at least 5 tasks finished in the last 90 days.",
  no_pace: "Nothing was finished in the last 30 working days, so there is no pace to measure open work against.",
  no_active_days: "No days in this period with finished work.",
  no_projects: "No projects to read.",
  not_enough_items: "Needs at least 5 finished items in the last 90 days.",
  no_work_in_progress: "Nothing was in progress in the last 90 days.",
  no_delivered_work: "No work was finished in the last 90 days.",
  no_collaboration: "No reviews, cleared blockers or shared tasks with others in the last 90 days.",
  not_enough_people: "Needs more people in the team.",
  no_waiting: "Finished items did not wait anywhere.",
  tie: "Two places hold the same amount of waiting, so there is no single bottleneck.",
  not_enough_completions: "Needs more finished items in the last 90 days.",
  no_people: "No one is assigned to tasks in these projects.",
};

const REASON_BY_KEY: Record<string, Record<string, string>> = {
  control_chart: { not_enough_history: "Needs frozen scores for at least 6 months." },
  cumulative_flow: { not_enough_history: "Needs at least 5 working days of project history." },
  littles_law: {
    not_enough_history: "Needs at least 20 working days of project history.",
    not_enough_completions: "Needs at least 10 finished items in the throughput window.",
  },
  data_quality: { not_enough_history: "No project has enough history: each needs 20 working days and 10 finished items." },
  workload_balance: { not_enough_people: "Needs at least 3 people with open work or a pace." },
  bus_factor: { not_enough_completions: "No project has at least 5 finished items in the last 90 days." },
  commitment: { not_enough_items: "Needs at least 5 items due in the weeks read." },
};

export function reasonText(key: string, reason: string | null): string | null {
  if (reason === null) return null;
  return REASON_BY_KEY[key]?.[reason] ?? REASONS[reason] ?? "Not enough data yet.";
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Engine text with ids replaced by names (the engine names projects and categories by id). */
export function nameIds(text: string | null, names: AnalysisNamesDTO): string | null {
  if (text === null) return null;
  return text.replace(UUID, (id) => names.projects[id] ?? names.categories[id] ?? names.people[id] ?? id);
}

function measureDTO(key: string, m: Measure, names: AnalysisNamesDTO): AnalysisMeasureDTO {
  return {
    key,
    label: LABELS[key] ?? key,
    specSection: m.section,
    available: m.available,
    reason: m.reason,
    reasonText: reasonText(key, m.reason),
    text: nameIds(m.text, names),
    how: HOW[key] ?? "",
    result: m.result,
  };
}

/** The engine's measure rule (MATH_SPEC 23.3): a reason exactly when not available, text only when available. */
function measure<T>(section: string, result: T, available: boolean, reason: string | null | undefined, text: string | null | undefined): Measure<T> {
  return { section, available, reason: available ? null : (reason ?? null), text: available ? (text ?? null) : null, result };
}

/* ------------------------------------------------------------------ shared loading */

function resolvePeriod(input: PeriodInput | undefined, now: Date, tz: string): Period {
  const parsed = periodInput.safeParse(input ?? {});
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "That period is not valid.");
  const v = parsed.data;
  if (v.start && v.end) return { start: v.start, end: v.end };
  return monthPeriod(v.month ?? monthOf(localDate(now, tz)));
}

/** Project inputs at one as-of date, in project id order (the engine requires the same as-of everywhere). */
export async function loadProjectInputs(tx: Tx, projectIds: readonly string[], asOf: string, now: Date): Promise<BuiltInput[]> {
  const out: BuiltInput[] = [];
  for (const id of [...new Set(projectIds)].sort()) out.push(await buildProjectInput(tx, id, asOf, { now }));
  return out;
}

async function namesFor(tx: Tx, workspaceId: string, built: readonly BuiltInput[], personIds: Iterable<string>): Promise<AnalysisNamesDTO> {
  const ids = new Set(personIds);
  for (const b of built) {
    for (const t of b.input.tasks ?? []) for (const a of t.assignees ?? []) ids.add(a);
    for (const e of b.input.events ?? []) if (e.actor_id) ids.add(e.actor_id);
  }
  const [cats, ppl] = await Promise.all([
    tx.select({ id: taskCategories.id, name: taskCategories.name }).from(taskCategories).where(eq(taskCategories.workspaceId, workspaceId)),
    ids.size
      ? tx.select({ id: people.id, name: people.displayName }).from(people).where(and(eq(people.workspaceId, workspaceId), inArray(people.id, [...ids])))
      : Promise.resolve([] as { id: string; name: string }[]),
  ]);
  return {
    projects: Object.fromEntries(built.map((b) => [b.rows.project.id, b.rows.project.name])),
    categories: { ...Object.fromEntries(cats.map((c) => [c.id, c.name])), [UNCATEGORISED]: "Uncategorised" },
    people: Object.fromEntries(ppl.map((p) => [p.id, p.name])),
  };
}

const isLoadProject = (b: BuiltInput) => b.rows.project.archivedAt === null && ACTIVE_STATUSES.has(b.rows.project.status);

/* ------------------------------------------------------------------ person */

/** Projects with the person's work: assigned now, assigned or unassigned by an event, or acted in. RLS applies. */
async function personProjectIds(tx: Tx, workspaceId: string, personId: string, userId: string | null): Promise<string[]> {
  const rows = await tx.execute<{ project_id: string }>(sql`
    select t.project_id from task_assignees ta
      join tasks t on t.workspace_id = ta.workspace_id and t.id = ta.task_id
      where ta.workspace_id = ${workspaceId} and ta.person_id = ${personId}
    union
    select te.project_id from task_events te
      where te.workspace_id = ${workspaceId}
        and te.kind in ('assignee_added', 'assignee_removed')
        and (te.to_value ->> 'personId' = ${personId} or te.from_value ->> 'personId' = ${personId})
    union
    select te.project_id from task_events te
      where te.workspace_id = ${workspaceId} and ${userId}::uuid is not null and te.actor_user_id = ${userId}::uuid
    order by 1`);
  return Array.from(rows).map((r) => r.project_id);
}

export interface PersonAnalysisSource {
  input: PersonAnalysisInput;
  built: BuiltInput[];
  period: Period;
  /** Cache key: the input with each project replaced by its input hash. */
  key: string;
}

/**
 * The `reckon.person_analysis.v1` input for one person and period, from the database. Score settings (weights, lead
 * roles, collaboration, as-of instant) come from the score input of the same period, so the score measure matches
 * the score page; projects are the project page's inputs at the period's as-of date.
 */
export async function buildPersonAnalysisInput(
  tx: Tx,
  workspaceId: string,
  person: { id: string; userId: string | null },
  periodIn: PeriodInput | undefined,
  now: Date,
): Promise<PersonAnalysisSource> {
  const src = await loadScoreSource(tx, workspaceId, { now, personId: person.id });
  const tz = src.data.settings.timezone;
  const period = resolvePeriod(periodIn, now, tz);
  const { asOf } = asOfFor(period, now, tz);
  const { input: si } = scoreInputOf(src, person.id, period);
  const built = await loadProjectInputs(tx, await personProjectIds(tx, workspaceId, person.id, person.userId), asOf, now);
  const input: PersonAnalysisInput = {
    schema: "reckon.person_analysis.v1",
    person_id: person.id,
    as_of: si.as_of,
    as_of_at: si.as_of_at,
    calendar: si.calendar ?? built[0]?.input.calendar ?? {},
    period: si.period,
    window_days: WINDOW_DAYS,
    collaboration: si.collaboration ?? {},
    score_history: frozenScorePoints(src, person.id, monthOf(period.end)).map((p) => ({ period: p.month, value: p.value })),
    load_project_ids: built.filter(isLoadProject).map((b) => b.rows.project.id),
    projects: built.map((b) => b.input),
  };
  if (si.weights !== undefined) input.weights = si.weights;
  if (si.lead_roles !== undefined) input.lead_roles = si.lead_roles;
  const key = measureKey("person_analysis", { ...input, projects: built.map((b) => b.hash) });
  return { input, built, period, key };
}

async function personOf(tx: Tx, ctx: Ctx, personId: string | undefined) {
  const [me] = await tx
    .select({ id: people.id, userId: people.userId, displayName: people.displayName })
    .from(people)
    .where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.userId, ctx.userId)))
    .limit(1);
  if (personId === undefined || personId === me?.id) {
    if (!me) throw notFound("Your person in this workspace");
    return { person: me, isSelf: true };
  }
  return { person: null, isSelf: false, me };
}

/**
 * One person's work analysis (MATH_SPEC 23.3) for a period (default: this month). Self: always, every measure.
 * Someone else: founders (`score.viewOthers`) with Phase 2 on. Guests only ever see their own.
 */
export async function getPersonAnalysis(
  tx: Tx,
  ctx: Ctx,
  input: { personId?: string; period?: PeriodInput } = {},
  opts: { now?: Date } = {},
): Promise<PersonAnalysisDTO> {
  const now = opts.now ?? new Date();
  const who = await personOf(tx, ctx, input.personId);
  let person = who.person;
  if (!who.isSelf) {
    assertCanWorkspace(ctx, "score.viewOthers");
    await assertPhase2(tx, ctx);
    const [p] = await tx
      .select({ id: people.id, userId: people.userId, displayName: people.displayName })
      .from(people)
      .where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.id, input.personId as string)));
    if (!p) throw notFound("Person");
    person = p;
  }
  const subject = person as NonNullable<typeof person>;
  const src = await buildPersonAnalysisInput(tx, ctx.workspaceId, subject, input.period, now);
  const { value: res, key, hit } = memoized("person_analysis", null, () => analysePerson(src.input), src.key);
  const names = await namesFor(tx, ctx.workspaceId, src.built, [subject.id]);
  names.people[subject.id] = subject.displayName;
  const measures = Object.fromEntries(
    PERSON_MEASURE_ORDER.map((k) => [k, measureDTO(k, res.measures[k] as Measure, names)]),
  ) as Record<PersonMeasureKey, AnalysisMeasureDTO>;
  return {
    person: { id: subject.id, displayName: subject.displayName, isSelf: who.isSelf },
    period: src.period,
    asOf: res.as_of,
    windowDays: res.window_days,
    comparableAcrossPeople: false,
    order: [...PERSON_MEASURE_ORDER],
    measures,
    projectIds: src.built.map((b) => b.rows.project.id),
    loadProjectIds: src.input.load_project_ids ?? [],
    names,
    specVersion: SPEC_VERSION,
    cache: { key, hit },
  };
}

/* ------------------------------------------------------------------ team */

export interface TeamFilters {
  /** Projects to analyse; default every project in scope that is not archived. */
  projectIds?: string[];
  /** The team led by this user (project_leads): their projects. */
  leadUserId?: string;
  /** The people of the team; default everyone assigned to a task in the projects. */
  personIds?: string[];
}

const noTeamAccess = () => new ServiceError("forbidden", "The team analysis is for founders, admins and project leads.");

async function ledProjectIds(tx: Tx, workspaceId: string, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: projectLeads.projectId })
    .from(projectLeads)
    .innerJoin(projects, and(eq(projects.workspaceId, projectLeads.workspaceId), eq(projects.id, projectLeads.projectId)))
    .where(and(eq(projectLeads.workspaceId, workspaceId), eq(projectLeads.userId, userId), isNull(projects.archivedAt)));
  return rows.map((r) => r.id).sort();
}

/**
 * Which projects the caller may analyse as a team, and what the scope is called. Founders and admins: any projects
 * (default all not archived). Anyone else (not a guest): only projects they lead, with Phase 2 on.
 */
async function teamScope(tx: Tx, ctx: Ctx, f: TeamFilters): Promise<{ projectIds: string[]; scope: TeamAnalysisDTO["scope"] }> {
  const manager = ctx.role === "founder" || ctx.role === "admin";
  let allowed: string[] | null = null;
  if (!manager) {
    if (ctx.role === "guest") throw noTeamAccess();
    await assertPhase2(tx, ctx);
    allowed = await ledProjectIds(tx, ctx.workspaceId, ctx.userId);
    if (allowed.length === 0) throw noTeamAccess();
    if (f.leadUserId && f.leadUserId !== ctx.userId) throw noTeamAccess();
  }
  let ids: string[];
  let scope: TeamAnalysisDTO["scope"];
  if (f.leadUserId) {
    ids = await ledProjectIds(tx, ctx.workspaceId, f.leadUserId);
    scope = { kind: "lead", leadUserId: f.leadUserId, label: "Projects this lead leads" };
  } else if (allowed) {
    ids = allowed;
    scope = { kind: "lead", leadUserId: ctx.userId, label: "Projects you lead" };
  } else {
    const rows = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.workspaceId, ctx.workspaceId), isNull(projects.archivedAt)));
    ids = rows.map((r) => r.id).sort();
    scope = { kind: "workspace", leadUserId: null, label: "All projects" };
  }
  if (f.projectIds?.length) {
    for (const id of f.projectIds) {
      if (allowed && !allowed.includes(id)) throw notFound("Project");
      await assertCanRead(tx, ctx, id);
    }
    ids = f.projectIds.filter((id) => f.leadUserId === undefined || ids.includes(id));
    scope = { ...scope, kind: f.leadUserId ? "lead" : "projects", label: f.leadUserId ? scope.label : "Chosen projects" };
  }
  return { projectIds: [...new Set(ids)].sort(), scope };
}

/** Is the caller allowed to open the team analysis at all (for navigation)? No queries for founders and admins. */
export async function canSeeTeamAnalysis(tx: Tx, ctx: Ctx): Promise<boolean> {
  if (ctx.role === "founder" || ctx.role === "admin") return true;
  if (ctx.role === "guest") return false;
  try {
    await assertPhase2(tx, ctx);
  } catch {
    return false;
  }
  return (await ledProjectIds(tx, ctx.workspaceId, ctx.userId)).length > 0;
}

/** Everyone assigned to a task (top-level or not) in the inputs, sorted. */
export function teamPeople(built: readonly { input: ProjectInput }[]): string[] {
  const s = new Set<string>();
  for (const b of built) for (const t of b.input.tasks ?? []) for (const a of t.assignees ?? []) s.add(a);
  return [...s].sort();
}

export interface TeamAnalysisSource {
  input: TeamAnalysisInput;
  built: BuiltInput[];
  period: Period;
  key: string;
}

/** The `reckon.team_analysis.v1` input for projects at a period's as-of date. */
export async function buildTeamAnalysisInput(
  tx: Tx,
  workspaceId: string,
  projectIds: readonly string[],
  periodIn: PeriodInput | undefined,
  now: Date,
  personIds?: readonly string[],
): Promise<TeamAnalysisSource> {
  const tz = await loadTimezone(tx, workspaceId);
  const period = resolvePeriod(periodIn, now, tz);
  const { asOf } = asOfFor(period, now, tz);
  const built = await loadProjectInputs(tx, projectIds, asOf, now);
  const input: TeamAnalysisInput = {
    schema: "reckon.team_analysis.v1",
    people: personIds?.length ? [...new Set(personIds)].sort() : teamPeople(built),
    as_of: asOf,
    calendar: built[0]?.input.calendar ?? {},
    window_days: WINDOW_DAYS,
    projects: built.map((b) => b.input),
  };
  return { input, built, period, key: measureKey("team_analysis", { ...input, projects: built.map((b) => b.hash) }) };
}

async function loadTimezone(tx: Tx, workspaceId: string): Promise<string> {
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return resolveWorkspaceSettings(ws?.settings ?? {}).timezone;
}

const TEAM_SECTIONS: Record<TeamMeasureKey, string> = {
  time_in_status: "22.1",
  bottleneck: "22.1",
  wait_times: "22.4",
  commitment: "22.6",
  effort_mix: "23.1",
  collaboration: "23.2",
  workload_balance: "20.1",
  bus_factor: "20.2",
  data_quality: "22.3",
};

/**
 * Team analysis (MATH_SPEC 23.4) of a set of projects as of a period's end (default: this month, as of today).
 * Founders and admins: any projects; project leads: the projects they lead.
 */
export async function getTeamAnalysis(
  tx: Tx,
  ctx: Ctx,
  input: { period?: PeriodInput; filters?: TeamFilters } = {},
  opts: { now?: Date } = {},
): Promise<TeamAnalysisDTO> {
  const now = opts.now ?? new Date();
  const { projectIds, scope } = await teamScope(tx, ctx, input.filters ?? {});
  const src = await buildTeamAnalysisInput(tx, ctx.workspaceId, projectIds, input.period, now, input.filters?.personIds);
  const names = await namesFor(tx, ctx.workspaceId, src.built, src.input.people);
  const base = {
    scope,
    period: src.period,
    asOf: src.input.as_of,
    windowDays: WINDOW_DAYS,
    projectIds: src.built.map((b) => b.rows.project.id),
    personIds: src.input.people,
    order: [...TEAM_MEASURE_ORDER],
    names,
    specVersion: SPEC_VERSION,
  };
  if (src.input.people.length === 0) {
    // analyseTeam needs at least one person: every measure says why.
    const measures = Object.fromEntries(
      TEAM_MEASURE_ORDER.map((k) => [k, measureDTO(k, measure(TEAM_SECTIONS[k], null, false, "no_people", null), names)]),
    ) as Record<TeamMeasureKey, AnalysisMeasureDTO>;
    return { ...base, measures, cache: null };
  }
  const { value: res, key, hit } = memoized("team_analysis", null, () => analyseTeam(src.input), src.key);
  const measures = Object.fromEntries(TEAM_MEASURE_ORDER.map((k) => [k, measureDTO(k, res.measures[k] as Measure, names)])) as Record<
    TeamMeasureKey,
    AnalysisMeasureDTO
  >;
  return { ...base, windowDays: res.window_days, measures, cache: { key, hit } };
}

/* ------------------------------------------------------------------ project flow */

/** The project-subject `reckon.person_tasks.v1` input of 22.1 and 22.4. */
export function projectTasksInput(input: ProjectInput, windowDays = WINDOW_DAYS): WorkTasksInput {
  return {
    schema: "reckon.person_tasks.v1",
    as_of: input.as_of,
    calendar: input.calendar ?? {},
    subject: { project_id: input.project.id },
    window_days: windowDays,
    projects: [{ id: input.project.id, tasks: input.tasks ?? [], events: input.events ?? [] }],
  };
}

/** Pure: the flow measures of one project input (22.1-22.4), each in the engine's measure shape. */
export function projectFlowMeasures(input: ProjectInput): Record<ProjectFlowMeasureKey, Measure> {
  const pt = projectTasksInput(input);
  const tis = timeInStatus(pt);
  const wt = waitTimes(pt);
  const cfd = cumulativeFlow(input);
  const ll = littlesLaw(input);
  const waitText = (["pickup", "review", "blocked"] as const).map((k) => wt[k]).find((q) => q.available)?.text ?? null;
  return {
    time_in_status: measure("22.1", tis, tis.available, tis.reason, tis.text),
    bottleneck: measure(
      "22.1",
      { bottleneck: tis.bottleneck, share_of_waiting: tis.bottleneck_share_of_waiting },
      tis.available && tis.bottleneck !== null,
      !tis.available ? tis.reason : tis.bottleneck_reason,
      tis.text,
    ),
    cumulative_flow: measure("22.2", cfd, cfd.available, cfd.reason, cfd.text),
    littles_law: measure("22.3", ll, ll.available, ll.reason, ll.text),
    wait_times: measure("22.4", wt, wt.available, "not_enough_items", waitText),
  };
}

/** A project's flow (MATH_SPEC 22): time in status and the bottleneck, cumulative flow, Little's law, wait times. */
export async function getProjectFlow(tx: Tx, ctx: Ctx, projectId: string, opts: { now?: Date } = {}): Promise<ProjectFlowDTO> {
  await assertCanRead(tx, ctx, projectId);
  const built = await buildProjectInput(tx, projectId, undefined, { now: opts.now });
  const { value, key, hit } = memoized("project_flow", null, () => projectFlowMeasures(built.input), measureKey("project_flow", built.hash));
  const names = await namesFor(tx, ctx.workspaceId, [built], []);
  const measures = Object.fromEntries(PROJECT_FLOW_ORDER.map((k) => [k, measureDTO(k, value[k], names)])) as Record<
    ProjectFlowMeasureKey,
    AnalysisMeasureDTO
  >;
  return {
    projectId,
    projectName: built.rows.project.name,
    asOf: built.asOf,
    windowDays: WINDOW_DAYS,
    order: [...PROJECT_FLOW_ORDER],
    measures,
    names,
    specVersion: SPEC_VERSION,
    cache: { key, hit },
  };
}

/** Whether a role may see someone else's analysis at all (Phase 2 is checked separately). */
export const canViewOthersAnalysis = (ctx: Ctx) => can(ctx.role, "score.viewOthers");
