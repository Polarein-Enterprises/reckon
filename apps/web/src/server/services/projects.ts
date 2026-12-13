import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Tx } from "../../db/rls";
import {
  milestones,
  projects,
  statusUpdates,
  taskEvents,
  tasks,
} from "../../db/schema";
import { invalid, notFound } from "../result";
import { logActivity } from "./activity";
import { assertCan, assertCanRead, assertCanWorkspace } from "./authz";
import { assertUsableCategory } from "./categories";
import { commitPlan, latestBaseline } from "./baselines";
import {
  toCheckinDTO,
  toMilestoneDTO,
  toProjectDTO,
  type BaselineDTO,
  type CheckinDTO,
  type MilestoneDTO,
  type ProjectDTO,
  type TaskDTO,
} from "./dto";
import type { createProjectInput, listProjectsInput, updateProjectInput } from "./schemas";
import { loadTaskDtos } from "./tasks";
import type { Ctx, ServiceOpts } from "./types";

type CreateInput = z.input<typeof createProjectInput>;
type UpdateInput = z.output<typeof updateProjectInput>;
type ListInput = z.output<typeof listProjectsInput>;

/* ------------------------------------------------------------------ create */

export interface CreateProjectResult {
  project: ProjectDTO;
  baseline: BaselineDTO | null;
  milestoneIds: string[];
  taskCount: number;
}

/**
 * Creates a project. Without a plan it is an empty project (no baseline yet; call
 * `commitPlan` when the plan is ready). With `milestones`/`tasks` (PRD import, template) the
 * plan is inserted and baseline version 1 is frozen in the same transaction.
 */
export async function createProject(tx: Tx, ctx: Ctx, input: CreateInput, opts: ServiceOpts = {}): Promise<CreateProjectResult> {
  assertCanWorkspace(ctx, "project.create");
  const at = opts.at ?? new Date();
  const id = randomUUID();
  const [row] = await tx
    .insert(projects)
    .values({
      workspaceId: ctx.workspaceId,
      id,
      name: input.name,
      description: input.description ?? null,
      ownerUserId: ctx.userId,
      createdByUserId: ctx.userId,
      status: "active",
      startDate: input.startDate ?? null,
      targetDate: input.targetDate ?? null,
      progressMethod: input.progressMethod ?? "weighted_effort",
      colour: input.colour ?? null,
      icon: input.icon ?? null,
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  await logActivity(tx, ctx, { projectId: id, action: "project.created", entityType: "project", entityId: id, details: { name: row.name }, at: opts.at });

  const milestoneIds: string[] = [];
  const hasPlan = (input.milestones?.length ?? 0) > 0 || (input.tasks?.length ?? 0) > 0;
  if (input.milestones?.length) {
    const rows = input.milestones.map((m, i) => ({
      workspaceId: ctx.workspaceId,
      id: randomUUID(),
      projectId: id,
      name: m.name,
      description: m.description ?? null,
      dueDate: m.dueDate ?? null,
      weight: String(m.weight ?? 1),
      position: i,
    }));
    await tx.insert(milestones).values(rows);
    milestoneIds.push(...rows.map((r) => r.id));
  }
  if (input.tasks?.length) {
    for (const c of new Set(input.tasks.flatMap((t) => (t.categoryId ? [t.categoryId] : [])))) await assertUsableCategory(tx, ctx, c);
    // Direct bulk insert (the project is brand new, so there is nothing to lock or diff).
    const ids = input.tasks.map(() => randomUUID());
    await tx.insert(tasks).values(
      input.tasks.map((t, i) => ({
        workspaceId: ctx.workspaceId,
        id: ids[i],
        projectId: id,
        milestoneId: t.milestoneIndex != null ? (milestoneIds[t.milestoneIndex] ?? null) : null,
        title: t.title,
        description: t.description ?? null,
        status: t.status ?? "todo",
        priority: t.priority ?? "none",
        size: t.size ?? null,
        estimatePoints: t.estimatePoints == null ? null : String(t.estimatePoints),
        estimateHours: t.estimateHours == null ? null : String(t.estimateHours),
        categoryId: t.categoryId ?? null,
        position: i,
        startDate: t.startDate ?? null,
        dueDate: t.dueDate ?? null,
        blockedReason: t.blockedReason ?? null,
        createdByUserId: ctx.userId,
        createdAt: at,
        updatedAt: at,
      })),
    );
    await tx.insert(taskEvents).values(
      input.tasks.map((t, i) => ({
        workspaceId: ctx.workspaceId,
        projectId: id,
        taskId: ids[i],
        kind: "created" as const,
        toValue: { title: t.title, status: t.status ?? "todo", estimatePoints: t.estimatePoints ?? null, size: t.size ?? null },
        actorUserId: ctx.userId,
        source: opts.source ?? ("manual" as const),
        occurredAt: at,
      })),
    );
  }
  const baseline = hasPlan ? await commitPlan(tx, ctx, id, opts) : null;
  return { project: toProjectDTO(row), baseline, milestoneIds, taskCount: input.tasks?.length ?? 0 };
}

/* ------------------------------------------------------------------ update */

export async function updateProject(tx: Tx, ctx: Ctx, input: UpdateInput, opts: ServiceOpts = {}): Promise<ProjectDTO> {
  await assertCan(tx, ctx, "project.edit", input.projectId);
  const [cur] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, input.projectId)))
    .for("update");
  if (!cur) throw notFound("Project");
  const set: Partial<typeof projects.$inferInsert> = {};
  const changed: string[] = [];
  const maybe = <K extends keyof typeof projects.$inferInsert>(key: K, next: (typeof projects.$inferInsert)[K] | undefined, prev: unknown) => {
    if (next !== undefined && next !== prev) {
      set[key] = next;
      changed.push(key);
    }
  };
  maybe("name", input.name, cur.name);
  maybe("description", input.description, cur.description);
  maybe("status", input.status, cur.status);
  maybe("startDate", input.startDate, cur.startDate);
  maybe("targetDate", input.targetDate, cur.targetDate);
  maybe("progressMethod", input.progressMethod, cur.progressMethod);
  maybe("colour", input.colour, cur.colour);
  maybe("icon", input.icon, cur.icon);
  const start = input.startDate !== undefined ? input.startDate : cur.startDate;
  const target = input.targetDate !== undefined ? input.targetDate : cur.targetDate;
  if (start && target && start > target) {
    throw invalid("The target date is before the start date.", { targetDate: "Pick a date after the start" });
  }
  if (changed.length === 0) return toProjectDTO(cur);
  const [row] = await tx
    .update(projects)
    .set({ ...set, updatedAt: opts.at ?? new Date() })
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, cur.id)))
    .returning();
  await logActivity(tx, ctx, { projectId: cur.id, action: "project.updated", entityType: "project", entityId: cur.id, details: { changed }, at: opts.at });
  return toProjectDTO(row);
}

async function setArchived(tx: Tx, ctx: Ctx, projectId: string, archived: boolean, opts: ServiceOpts): Promise<ProjectDTO> {
  await assertCan(tx, ctx, "project.edit", projectId);
  const at = opts.at ?? new Date();
  const [row] = await tx
    .update(projects)
    .set({ archivedAt: archived ? at : null, updatedAt: at })
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)))
    .returning();
  if (!row) throw notFound("Project");
  await logActivity(tx, ctx, { projectId, action: archived ? "project.archived" : "project.unarchived", entityType: "project", entityId: projectId, at: opts.at });
  return toProjectDTO(row);
}

export const archiveProject = (tx: Tx, ctx: Ctx, projectId: string, opts: ServiceOpts = {}) => setArchived(tx, ctx, projectId, true, opts);
export const unarchiveProject = (tx: Tx, ctx: Ctx, projectId: string, opts: ServiceOpts = {}) => setArchived(tx, ctx, projectId, false, opts);

/**
 * Hard delete (founder/admin). Child rows go with the project through composite
 * ON DELETE CASCADE foreign keys. Nullable references that point at the project's rows
 * from workspace-level tables are cleared first so nothing blocks the delete. The audit
 * entry is written without a project id so it survives.
 */
export async function deleteProject(tx: Tx, ctx: Ctx, projectId: string): Promise<{ deleted: true }> {
  await assertCan(tx, ctx, "project.delete", projectId);
  const [p] = await tx
    .select({ name: projects.name })
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)))
    .for("update");
  if (!p) throw notFound("Project");
  // Subtask and milestone references live inside the project; null them so the cascading
  // delete never trips over NO ACTION foreign keys between tasks and milestones.
  await tx.update(tasks).set({ parentId: null, milestoneId: null }).where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.projectId, projectId)));
  await tx.delete(projects).where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
  await logActivity(tx, ctx, { projectId: null, action: "project.deleted", entityType: "project", entityId: projectId, details: { name: p.name } });
  return { deleted: true };
}

/* ----------------------------------------------------------- dashboard list */

export interface ProjectCardDTO extends ProjectDTO {
  taskCounts: {
    backlog: number;
    todo: number;
    in_progress: number;
    in_review: number;
    done: number;
    cancelled: number;
    /** Non-deleted tasks of any status. */
    total: number;
    /** Open (not done/cancelled) tasks with a blocked reason. */
    blocked: number;
    /** Open or done tasks without an estimate. */
    unestimated: number;
  };
  /** Exact decimal strings. Cancelled tasks are excluded from both. */
  points: { total: string; done: string };
  contributors: { personId: string; displayName: string; avatarUrl: string | null }[];
  latestSnapshot: {
    date: string;
    percentDone: string;
    plannedPercent: string | null;
    spi: string | null;
    forecastP50: string | null;
    forecastP85: string | null;
    forecastP95: string | null;
    health: "on_track" | "at_risk" | "off_track" | "unknown" | "done";
  } | null;
  /**
   * Latest cached engine result: the compact card summary (see forecast.ts `ForecastSummary`) and
   * the freshness key (as_of, project version, workspace settings key, MATH_SPEC version). The full
   * report stays in the database; `getProjectMetrics` reads it.
   */
  latestForecast: {
    computedAt: string;
    inputHash: string;
    asOf: string | null;
    projectVersion: string | null;
    settingsKey: string | null;
    specVersion: string | null;
    summary: unknown;
  } | null;
  lastActivityAt: string;
}

interface CardRow {
  [k: string]: unknown;
}

const ORDER: Record<ListInput["sort"], ReturnType<typeof sql>> = {
  name: sql`lower(p.name) asc, p.id`,
  target_date: sql`p.target_date asc nulls last, lower(p.name), p.id`,
  last_activity: sql`last_activity_at desc, p.id`,
  created: sql`p.created_at desc, p.id`,
};

/**
 * Everything a dashboard card shows, for every project, in ONE statement (no per-card
 * queries): task counts by status, points sums, active contributors (assigned to an open
 * task or finished one in the last 14 days), the latest snapshot and forecast, last activity.
 */
export async function listProjectsForDashboard(tx: Tx, ctx: Ctx, input: ListInput): Promise<ProjectCardDTO[]> {
  const archivedFilter = input.includeArchived ? sql`true` : sql`p.archived_at is null`;
  // RF6: guests see only projects they are a member of; viewers and everyone else see all. (Postgres
  // enforces the same rule with the guest_project_scope policies; this keeps the service honest on its own.)
  const guestFilter =
    ctx.role === "guest"
      ? sql`exists (select 1 from project_members gm where gm.project_id = p.id and gm.user_id = ${ctx.userId}::uuid)`
      : sql`true`;
  const rows = await tx.execute<CardRow>(sql`
    with agg as (
      select t.project_id,
        count(*) filter (where t.status = 'backlog')::int     as backlog,
        count(*) filter (where t.status = 'todo')::int        as todo,
        count(*) filter (where t.status = 'in_progress')::int as in_progress,
        count(*) filter (where t.status = 'in_review')::int   as in_review,
        count(*) filter (where t.status = 'done')::int        as done,
        count(*) filter (where t.status = 'cancelled')::int   as cancelled,
        count(*)::int                                         as total,
        count(*) filter (where t.blocked_reason is not null and t.status not in ('done', 'cancelled'))::int as blocked,
        count(*) filter (where t.estimate_points is null and t.status <> 'cancelled')::int as unestimated,
        coalesce(sum(t.estimate_points) filter (where t.status <> 'cancelled'), 0)::text as points_total,
        coalesce(sum(t.estimate_points) filter (where t.status = 'done'), 0)::text       as points_done
      from tasks t
      where t.workspace_id = ${ctx.workspaceId} and t.deleted_at is null
      group by t.project_id
    )
    select
      p.id, p.name, p.description, p.status, p.source, p.progress_method, p.manual_percent::text as manual_percent,
      p.manual_percent_set_at, p.start_date::text as start_date, p.target_date::text as target_date,
      p.colour, p.icon, p.owner_user_id, (p.settings ->> 'demo') = 'true' as is_demo,
      p.archived_at, p.created_at, p.updated_at,
      coalesce(a.backlog, 0) as backlog, coalesce(a.todo, 0) as todo, coalesce(a.in_progress, 0) as in_progress,
      coalesce(a.in_review, 0) as in_review, coalesce(a.done, 0) as done, coalesce(a.cancelled, 0) as cancelled,
      coalesce(a.total, 0) as total, coalesce(a.blocked, 0) as blocked, coalesce(a.unestimated, 0) as unestimated,
      coalesce(a.points_total, '0') as points_total, coalesce(a.points_done, '0') as points_done,
      c.contributors,
      s.snapshot as latest_snapshot,
      f.forecast as latest_forecast,
      greatest(p.updated_at, ev.last_event, su.last_checkin) as last_activity_at
    from projects p
    left join agg a on a.project_id = p.id
    left join lateral (
      select coalesce(json_agg(x order by x.last_at desc), '[]'::json) as contributors
      from (
        select pe.id as "personId", pe.display_name as "displayName", pe.avatar_url as "avatarUrl",
               max(coalesce(tk.completed_at, tk.updated_at)) as last_at
        from tasks tk
        join task_assignees ta on ta.workspace_id = tk.workspace_id and ta.task_id = tk.id
        join people pe on pe.workspace_id = ta.workspace_id and pe.id = ta.person_id
        where tk.workspace_id = ${ctx.workspaceId} and tk.project_id = p.id and tk.deleted_at is null
          and (tk.status in ('todo', 'in_progress', 'in_review') or tk.completed_at > now() - interval '14 days')
        group by pe.id
        order by max(coalesce(tk.completed_at, tk.updated_at)) desc, pe.display_name
        limit 8
      ) x
    ) c on true
    left join lateral (
      select json_build_object(
        'date', ps.date::text, 'percentDone', ps.percent_done::text, 'plannedPercent', ps.planned_percent::text,
        'spi', ps.spi::text, 'forecastP50', ps.forecast_p50::text, 'forecastP85', ps.forecast_p85::text,
        'forecastP95', ps.forecast_p95::text, 'health', ps.health) as snapshot
      from progress_snapshots ps
      where ps.workspace_id = ${ctx.workspaceId} and ps.project_id = p.id
      order by ps.date desc limit 1
    ) s on true
    left join lateral (
      select json_build_object('computedAt', pf.computed_at, 'inputHash', pf.input_hash, 'asOf', pf.as_of::text,
        'projectVersion', pf.project_version, 'settingsKey', pf.settings_key, 'specVersion', pf.spec_version,
        'summary', pf.summary) as forecast
      from project_forecasts pf
      where pf.workspace_id = ${ctx.workspaceId} and pf.project_id = p.id
      order by pf.computed_at desc limit 1
    ) f on true
    left join lateral (
      select max(te.occurred_at) as last_event from task_events te
      where te.workspace_id = ${ctx.workspaceId} and te.project_id = p.id
    ) ev on true
    left join lateral (
      select max(u.created_at) as last_checkin from status_updates u
      where u.workspace_id = ${ctx.workspaceId} and u.project_id = p.id
    ) su on true
    where p.workspace_id = ${ctx.workspaceId} and ${archivedFilter} and ${guestFilter}
    order by ${ORDER[input.sort]}`);

  const asIso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
  return Array.from(rows).map((r): ProjectCardDTO => {
    const snap = r.latest_snapshot as ProjectCardDTO["latestSnapshot"];
    const fc = r.latest_forecast as {
      computedAt: string;
      inputHash: string;
      asOf: string | null;
      projectVersion: string | null;
      settingsKey: string | null;
      specVersion: string | null;
      summary: unknown;
    } | null;
    return {
      id: r.id as string,
      name: r.name as string,
      description: r.description as string | null,
      status: r.status as ProjectDTO["status"],
      source: r.source as ProjectDTO["source"],
      progressMethod: r.progress_method as ProjectDTO["progressMethod"],
      manualPercent: r.manual_percent as string | null,
      manualPercentSetAt: asIso(r.manual_percent_set_at),
      startDate: r.start_date as string | null,
      targetDate: r.target_date as string | null,
      colour: r.colour as string | null,
      icon: r.icon as string | null,
      ownerUserId: r.owner_user_id as string | null,
      isDemo: r.is_demo === true,
      archivedAt: asIso(r.archived_at),
      createdAt: asIso(r.created_at) as string,
      updatedAt: asIso(r.updated_at) as string,
      taskCounts: {
        backlog: Number(r.backlog),
        todo: Number(r.todo),
        in_progress: Number(r.in_progress),
        in_review: Number(r.in_review),
        done: Number(r.done),
        cancelled: Number(r.cancelled),
        total: Number(r.total),
        blocked: Number(r.blocked),
        unestimated: Number(r.unestimated),
      },
      points: { total: r.points_total as string, done: r.points_done as string },
      contributors: ((r.contributors ?? []) as { personId: string; displayName: string; avatarUrl: string | null; last_at?: unknown }[]).map(
        (c) => ({ personId: c.personId, displayName: c.displayName, avatarUrl: c.avatarUrl }),
      ),
      latestSnapshot: snap ?? null,
      latestForecast: fc
        ? {
            computedAt: asIso(fc.computedAt) as string,
            inputHash: fc.inputHash,
            asOf: fc.asOf,
            projectVersion: asIso(fc.projectVersion),
            settingsKey: fc.settingsKey,
            specVersion: fc.specVersion ?? null,
            summary: fc.summary,
          }
        : null,
      lastActivityAt: asIso(r.last_activity_at) as string,
    };
  });
}

/* ------------------------------------------------------------------ detail */

export interface ProjectDetailDTO {
  project: ProjectDTO;
  milestones: MilestoneDTO[];
  tasks: TaskDTO[];
  latestStatusUpdate: CheckinDTO | null;
  baseline: BaselineDTO | null;
  baselineCount: number;
}

/** Project, milestones, tasks (with assignees and dependency ids), latest check-in, latest baseline. */
export async function getProjectDetail(tx: Tx, ctx: Ctx, projectId: string): Promise<ProjectDetailDTO> {
  await assertCanRead(tx, ctx, projectId);
  const [p] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
  if (!p) throw notFound("Project");
  const ms = await tx
    .select()
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, projectId)))
    .orderBy(asc(milestones.position), asc(milestones.createdAt));
  const taskDtos = await loadTaskDtos(tx, ctx, { projectId });
  const [su] = await tx
    .select()
    .from(statusUpdates)
    .where(and(eq(statusUpdates.workspaceId, ctx.workspaceId), eq(statusUpdates.projectId, projectId)))
    .orderBy(desc(statusUpdates.createdAt), desc(statusUpdates.id))
    .limit(1);
  const baseline = await latestBaseline(tx, ctx, projectId);
  return {
    project: toProjectDTO(p),
    milestones: ms.map(toMilestoneDTO),
    tasks: taskDtos,
    latestStatusUpdate: su ? toCheckinDTO(su) : null,
    baseline,
    baselineCount: baseline?.version ?? 0,
  };
}
