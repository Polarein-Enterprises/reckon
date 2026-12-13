import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import { projects, workspaces } from "../../db/schema";
import { resolveWorkspaceSettings, type WorkspaceSettings } from "../../db/workspace-settings";
import { invalid, notFound } from "../result";
import { logActivity, touchProject } from "./activity";
import { assertCan } from "./authz";
import type { Ctx } from "./types";

/**
 * Project-level overrides of workspace settings, stored in `projects.settings` next to other
 * keys (e.g. `demo`), which are kept untouched. `null` in an update removes the override so the
 * workspace value applies again.
 */
const spi = z.number().min(0.1).max(2);
const overrun = z.number().min(0).max(200);

export const updateProjectSettingsInput = z.object({
  projectId: z.uuid(),
  healthThresholds: z
    .object({
      onTrackSpi: spi.nullable().optional(),
      atRiskSpi: spi.nullable().optional(),
      atRiskOverrunPct: overrun.nullable().optional(),
    })
    .optional(),
  staleDays: z.number().int().min(1).max(90).nullable().optional(),
});
export type UpdateProjectSettingsInput = z.infer<typeof updateProjectSettingsInput>;

type Thresholds = WorkspaceSettings["healthThresholds"];

export interface ProjectSettingsDTO {
  /** Only the values set on this project. */
  overrides: { healthThresholds: Partial<Thresholds>; staleDays: number | null };
  /** The workspace values the project falls back to. */
  workspace: { healthThresholds: Thresholds; staleDays: number; workingWeekdays: number[]; timezone: string };
  /** What applies to this project. */
  effective: { healthThresholds: Thresholds; staleDays: number; workingWeekdays: number[]; timezone: string };
}

const storedOverrides = z
  .object({
    healthThresholds: z
      .object({ onTrackSpi: spi.optional(), atRiskSpi: spi.optional(), atRiskOverrunPct: overrun.optional() })
      .partial()
      .optional()
      .catch(undefined),
    staleDays: z.number().int().min(1).max(90).optional().catch(undefined),
  })
  .catch({});

function build(projectSettings: unknown, ws: WorkspaceSettings): ProjectSettingsDTO {
  const o = storedOverrides.parse(projectSettings ?? {});
  const thresholds = o.healthThresholds ?? {};
  const workspace = {
    healthThresholds: ws.healthThresholds,
    staleDays: ws.staleDays,
    workingWeekdays: ws.workingWeekdays,
    timezone: ws.timezone,
  };
  return {
    overrides: { healthThresholds: thresholds, staleDays: o.staleDays ?? null },
    workspace,
    effective: {
      ...workspace,
      healthThresholds: { ...ws.healthThresholds, ...thresholds },
      staleDays: o.staleDays ?? ws.staleDays,
    },
  };
}

async function workspaceSettings(tx: Tx, ctx: Ctx): Promise<WorkspaceSettings> {
  const [w] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, ctx.workspaceId));
  return resolveWorkspaceSettings(w?.settings ?? {});
}

/** Workspace settings with defaults filled in (for pages that only need staleDays and the calendar). */
export async function getWorkspaceSettings(tx: Tx, ctx: Ctx): Promise<WorkspaceSettings> {
  return workspaceSettings(tx, ctx);
}

export async function getProjectSettings(tx: Tx, ctx: Ctx, projectId: string): Promise<ProjectSettingsDTO> {
  const [p] = await tx
    .select({ settings: projects.settings })
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
  if (!p) throw notFound("Project");
  return build(p.settings, await workspaceSettings(tx, ctx));
}

export async function updateProjectSettings(tx: Tx, ctx: Ctx, input: UpdateProjectSettingsInput): Promise<ProjectSettingsDTO> {
  await assertCan(tx, ctx, "project.edit", input.projectId);
  const [p] = await tx
    .select({ settings: projects.settings })
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, input.projectId)))
    .for("update");
  if (!p) throw notFound("Project");

  const current = (p.settings && typeof p.settings === "object" ? p.settings : {}) as Record<string, unknown>;
  const next: Record<string, unknown> = { ...current };
  const changed: string[] = [];

  if (input.healthThresholds) {
    const prev = storedOverrides.parse(current).healthThresholds ?? {};
    const merged: Record<string, number> = { ...prev };
    for (const key of ["onTrackSpi", "atRiskSpi", "atRiskOverrunPct"] as const) {
      const v = input.healthThresholds[key];
      if (v === undefined) continue;
      if (v === null) delete merged[key];
      else merged[key] = v;
      changed.push(`healthThresholds.${key}`);
    }
    if (Object.keys(merged).length) next.healthThresholds = merged;
    else delete next.healthThresholds;
  }
  if (input.staleDays !== undefined) {
    if (input.staleDays === null) delete next.staleDays;
    else next.staleDays = input.staleDays;
    changed.push("staleDays");
  }

  const ws = await workspaceSettings(tx, ctx);
  const result = build(next, ws);
  const t = result.effective.healthThresholds;
  if (t.atRiskSpi > t.onTrackSpi) {
    throw invalid("The at-risk pace must be at or below the on-track pace.", {
      "healthThresholds.atRiskSpi": `Use ${t.onTrackSpi} or lower`,
    });
  }
  if (changed.length === 0) return result;

  await tx
    .update(projects)
    .set({ settings: next })
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, input.projectId)));
  await logActivity(tx, ctx, {
    projectId: input.projectId,
    action: "project.settings_updated",
    entityType: "project",
    entityId: input.projectId,
    details: { changed },
  });
  await touchProject(tx, ctx, input.projectId);
  return result;
}
