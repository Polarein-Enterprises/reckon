import "server-only";
import { and, eq } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { activityLog, projects } from "../../db/schema";
import type { Ctx } from "./types";

interface ActivityInput {
  projectId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  details?: Record<string, unknown>;
  at?: Date;
}

/** Append one audit row. `projectId: null` for entries that must outlive their project (delete). */
export async function logActivity(tx: Tx, ctx: Ctx, a: ActivityInput) {
  await tx.insert(activityLog).values({
    workspaceId: ctx.workspaceId,
    projectId: a.projectId,
    actorUserId: ctx.userId,
    action: a.action,
    entityType: a.entityType,
    entityId: a.entityId ?? null,
    details: a.details ?? {},
    ...(a.at ? { createdAt: a.at } : {}),
  });
}

/**
 * The project "version" is `projects.updated_at`: every change that can move a forecast
 * (status, scope, estimate, dates, milestones, check-ins) bumps it. The recompute job
 * hashes it into the forecast input hash, so a stale forecast is detectable.
 */
export async function touchProject(tx: Tx, ctx: Ctx, projectId: string, at?: Date) {
  await tx
    .update(projects)
    .set({ updatedAt: at ?? new Date() })
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
}
