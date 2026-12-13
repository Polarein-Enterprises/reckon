import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import Papa from "papaparse";
import type { Tx } from "../../db/rls";
import { milestones, progressSnapshots, projectBaselines, projects, statusUpdates, taskEvents } from "../../db/schema";
import { notFound } from "../result";
import { assertCanRead } from "./authz";
import { listTaskCategories } from "./categories";
import { toCheckinDTO, toMilestoneDTO, toProjectDTO } from "./dto";
import { buildMilestonesIcs } from "./ics";
import { getProjectDetail } from "./projects";
import { loadTaskDtos } from "./tasks";
import type { Ctx } from "./types";

const EXPORT_COLUMNS = [
  "title",
  "status",
  "points",
  "size",
  "assignee",
  "due",
  "milestone",
  "category",
  "estimate_hours",
  "priority",
  "blocked_reason",
  "started_at",
  "completed_at",
  "reopen_count",
  "id",
] as const;

/**
 * CSV with the import columns first (so an export can be re-imported), then extras.
 * Cells that start with = + - @ are prefixed with an apostrophe so a spreadsheet does not
 * run them as formulas.
 */
export async function exportProjectCsv(tx: Tx, ctx: Ctx, projectId: string): Promise<{ filename: string; csv: string }> {
  const detail = await getProjectDetail(tx, ctx, projectId);
  const msName = new Map(detail.milestones.map((m) => [m.id, m.name]));
  const catName = new Map((await listTaskCategories(tx, ctx, { includeArchived: true })).map((c) => [c.id, c.name]));
  const data = detail.tasks.map((t) => [
    t.title,
    t.status,
    t.estimatePoints ?? "",
    t.size ?? "",
    t.assignees.map((a) => a.displayName).join("; "),
    t.dueDate ?? "",
    t.milestoneId ? (msName.get(t.milestoneId) ?? "") : "",
    t.categoryId ? (catName.get(t.categoryId) ?? "") : "",
    t.estimateHours ?? "",
    t.priority,
    t.blockedReason ?? "",
    t.startedAt ?? "",
    t.completedAt ?? "",
    String(t.reopenCount),
    t.id,
  ]);
  const csv = Papa.unparse({ fields: [...EXPORT_COLUMNS], data }, { escapeFormulae: true, newline: "\r\n" });
  return { filename: `${slug(detail.project.name)}-tasks.csv`, csv };
}

/** Everything a person owns about the project. No share-link tokens, no integration secrets. */
export async function exportProjectJson(tx: Tx, ctx: Ctx, projectId: string) {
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
    .orderBy(asc(milestones.position));
  const taskDtos = await loadTaskDtos(tx, ctx, { projectId, includeDeleted: true });
  const events = await tx
    .select()
    .from(taskEvents)
    .where(and(eq(taskEvents.workspaceId, ctx.workspaceId), eq(taskEvents.projectId, projectId)))
    .orderBy(asc(taskEvents.occurredAt), asc(taskEvents.id));
  const checkins = await tx
    .select()
    .from(statusUpdates)
    .where(and(eq(statusUpdates.workspaceId, ctx.workspaceId), eq(statusUpdates.projectId, projectId)))
    .orderBy(asc(statusUpdates.createdAt));
  const baselines = await tx
    .select()
    .from(projectBaselines)
    .where(and(eq(projectBaselines.workspaceId, ctx.workspaceId), eq(projectBaselines.projectId, projectId)))
    .orderBy(desc(projectBaselines.version));
  const snaps = await tx
    .select()
    .from(progressSnapshots)
    .where(and(eq(progressSnapshots.workspaceId, ctx.workspaceId), eq(progressSnapshots.projectId, projectId)))
    .orderBy(asc(progressSnapshots.date));
  return {
    filename: `${slug(p.name)}-export.json`,
    body: {
      format: "reckon.project.v1",
      exportedAt: new Date().toISOString(),
      project: toProjectDTO(p),
      milestones: ms.map(toMilestoneDTO),
      tasks: taskDtos,
      /** Names for tasks' categoryId (MATH_SPEC 21). */
      taskCategories: (await listTaskCategories(tx, ctx, { includeArchived: true }))
        .filter((c) => taskDtos.some((t) => t.categoryId === c.id))
        .map((c) => ({ id: c.id, name: c.name, archived: c.archived })),
      taskEvents: events.map((e) => ({
        id: e.id,
        taskId: e.taskId,
        kind: e.kind,
        from: e.fromValue,
        to: e.toValue,
        actorUserId: e.actorUserId,
        source: e.source,
        occurredAt: e.occurredAt.toISOString(),
      })),
      statusUpdates: checkins.map(toCheckinDTO),
      baselines: baselines.map((b) => ({
        id: b.id,
        version: b.version,
        reason: b.reason,
        plannedStart: b.plannedStart,
        plannedEnd: b.plannedEnd,
        totalPoints: b.totalPoints,
        taskCount: b.taskCount,
        scope: b.scope,
        createdAt: b.createdAt.toISOString(),
      })),
      progressSnapshots: snaps.map((s) => ({
        date: s.date,
        percentDone: s.percentDone,
        pointsDone: s.pointsDone,
        pointsTotal: s.pointsTotal,
        tasksDone: s.tasksDone,
        tasksTotal: s.tasksTotal,
        plannedPercent: s.plannedPercent,
        spi: s.spi,
        forecastP50: s.forecastP50,
        forecastP85: s.forecastP85,
        forecastP95: s.forecastP95,
        health: s.health,
      })),
    },
  };
}

export async function exportMilestonesIcs(tx: Tx, ctx: Ctx, projectId: string): Promise<{ filename: string; ics: string }> {
  await assertCanRead(tx, ctx, projectId);
  const [p] = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
  if (!p) throw notFound("Project");
  const ms = await tx
    .select()
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, projectId)))
    .orderBy(asc(milestones.position));
  return { filename: `${slug(p.name)}-milestones.ics`, ics: buildMilestonesIcs(p, ms) };
}

function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "project"
  );
}
