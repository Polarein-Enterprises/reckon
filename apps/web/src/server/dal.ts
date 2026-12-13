import "server-only";
import { withWorkspace } from "../db/rls";
import * as projects from "./services/projects";
import type { z } from "zod";
import type { listProjectsInput } from "./services/schemas";
import { requireWorkspace } from "./session";

/**
 * Read functions for pages (uncached). They derive the workspace and role from the session
 * themselves, so a caller cannot pass someone else's. A page that wants `'use cache'` wraps
 * an unexported cached function around `withWorkspace` with `workspaceId`/`role` arguments
 * (see ARCHITECTURE section 4); tags are `project:{id}` and `projects:{workspaceId}`.
 */
export async function listProjects(opts: z.input<typeof listProjectsInput> = {}) {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => projects.listProjectsForDashboard(tx, ctx, { includeArchived: opts?.includeArchived ?? false, sort: opts?.sort ?? "last_activity" }), { readOnly: true });
}

export async function getProject(projectId: string) {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => projects.getProjectDetail(tx, ctx, projectId), { readOnly: true });
}
