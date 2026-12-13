import "server-only";
import { withWorkspace } from "../db/rls";
import * as analysis from "./services/analysis";
import * as categories from "./services/categories";
import { getTaskRecurrence } from "./services/recurrences";
import type { PeriodInput } from "./services/score";
import { requireWorkspace } from "./session";

/**
 * Read functions for the work analysis pages (MATH_SPEC 21-23) and the task category list. Uncached reads that derive
 * the workspace and role from the session; the services decide who may see what (see services/analysis.ts).
 * DTO types: services/analysis-types.ts (client-safe).
 */

/** The signed-in person's own analysis (every measure, MATH_SPEC 24.4). Default period: this month. */
export async function getMyAnalysis(period?: PeriodInput) {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => analysis.getPersonAnalysis(tx, ctx, { period }), { readOnly: true });
}

/** Someone else's analysis: founders with Phase 2 on (else not_found / forbidden). Own id works for everyone. */
export async function getPersonAnalysis(personId: string, period?: PeriodInput) {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => analysis.getPersonAnalysis(tx, ctx, { personId, period }), { readOnly: true });
}

/** Founders and admins: any projects; project leads: the projects they lead. */
export async function getTeamAnalysis(input: { period?: PeriodInput; filters?: analysis.TeamFilters } = {}) {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => analysis.getTeamAnalysis(tx, ctx, input), { readOnly: true });
}

/** Whether to show the team analysis in navigation. */
export async function canSeeTeamAnalysis() {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => analysis.canSeeTeamAnalysis(tx, ctx), { readOnly: true });
}

/** Time in status, bottleneck, cumulative flow, Little's law and wait times of one project (anyone who can read it). */
export async function getProjectFlow(projectId: string) {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => analysis.getProjectFlow(tx, ctx, projectId), { readOnly: true });
}

/** Task categories in display order (archived ones only when asked, e.g. for settings). */
export async function listTaskCategories(opts: { includeArchived?: boolean } = {}) {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => categories.listTaskCategories(tx, ctx, opts), { readOnly: true });
}

/** A recurring series (rule, next due date) for a task's `recurrenceId`. */
export async function getRecurrence(recurrenceId: string) {
  const ctx = await requireWorkspace();
  return withWorkspace(ctx, (tx) => getTaskRecurrence(tx, ctx, recurrenceId), { readOnly: true });
}
