import "server-only";
import { and, asc, count, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import { memberships, projectLeads, projectMembers, user, workspaceHolidays, workspaces } from "../../db/schema";
import { resolveWorkspaceSettings, type WorkspaceSettings } from "../../db/workspace-settings";
import { ROLES, can, type Role } from "../auth/permissions";
import { getEnv } from "../env";
import { conflict, invalid, notFound, ServiceError } from "../result";
import { logActivity } from "./activity";
import { assertCanWorkspace, forbidden } from "./authz";
import { isoDate } from "./schemas";
import type { Ctx } from "./types";

/* ------------------------------------------------------------------ Phase 2 gate */

/** Phase 2 is on only when the env flag AND the workspace setting are on. */
export function phase2Active(settings: Pick<WorkspaceSettings, "phase2Enabled">): boolean {
  return getEnv().FEATURE_PHASE2 && settings.phase2Enabled;
}

/** Reads the workspace settings (defaults filled in). */
export async function loadSettings(tx: Tx, workspaceId: string): Promise<{ name: string; settings: WorkspaceSettings }> {
  const [ws] = await tx.select({ name: workspaces.name, settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!ws) throw notFound("Workspace");
  return { name: ws.name, settings: resolveWorkspaceSettings(ws.settings) };
}

export async function isPhase2Active(tx: Tx, workspaceId: string): Promise<boolean> {
  if (!getEnv().FEATURE_PHASE2) return false;
  return phase2Active((await loadSettings(tx, workspaceId)).settings);
}

/* ------------------------------------------------------------------ settings view */

export interface HolidayDTO {
  date: string;
  name: string;
}

export interface MemberDTO {
  userId: string;
  name: string;
  email: string;
  role: Role;
  isYou: boolean;
}

export interface WorkspaceSettingsViewDTO {
  name: string;
  settings: WorkspaceSettings;
  holidays: HolidayDTO[];
  /** FEATURE_PHASE2 is set on this server. The Phase 2 toggle is shown only then. */
  phase2Available: boolean;
  phase2Active: boolean;
  canEdit: boolean;
  /** Only a founder may switch Phase 2 on or off. */
  canTogglePhase2: boolean;
  /** Founders and admins change roles; the list is visible to them only. */
  members: MemberDTO[] | null;
  role: Role;
}

export async function getWorkspaceSettingsView(tx: Tx, ctx: Ctx): Promise<WorkspaceSettingsViewDTO> {
  const { name, settings } = await loadSettings(tx, ctx.workspaceId);
  const canEdit = can(ctx.role, "workspace.settings");
  const holidays = await tx
    .select({ date: workspaceHolidays.date, name: workspaceHolidays.name })
    .from(workspaceHolidays)
    .where(eq(workspaceHolidays.workspaceId, ctx.workspaceId))
    .orderBy(asc(workspaceHolidays.date));
  const phase2Available = getEnv().FEATURE_PHASE2;
  return {
    name,
    settings,
    holidays,
    phase2Available,
    phase2Active: phase2Available && settings.phase2Enabled,
    canEdit,
    canTogglePhase2: ctx.role === "founder" && phase2Available,
    members: canEdit ? await listMembers(tx, ctx) : null,
    role: ctx.role,
  };
}

/* ------------------------------------------------------------------ updating settings */

const weekdays = z
  .array(z.number().int().min(1).max(7))
  .min(1, "Pick at least one working day.")
  .transform((d) => [...new Set(d)].sort((a, b) => a - b));

const weightField = z.number().int("Weights are whole numbers.").min(0, "A weight cannot be negative.").max(100, "A weight cannot be above 100.");

export const SCORE_WEIGHT_KEYS = ["delivery", "reliability", "estimateAccuracy", "quality", "collaboration"] as const;

/** The five weights, each 0-100 and summing to exactly 100. */
export const scoreWeightsInput = z
  .object({
    delivery: weightField,
    reliability: weightField,
    estimateAccuracy: weightField,
    quality: weightField,
    collaboration: weightField,
  })
  .refine((w) => SCORE_WEIGHT_KEYS.reduce((a, k) => a + w[k], 0) === 100, {
    message: "The weights must add up to 100.",
  });

const thresholds = z
  .object({
    onTrackSpi: z.number().min(0.5).max(1.5),
    atRiskSpi: z.number().min(0.1).max(1.5),
    atRiskOverrunPct: z.number().min(0).max(100),
  })
  .refine((t) => t.atRiskSpi < t.onTrackSpi, { message: "At risk must start below on track.", path: ["atRiskSpi"] });

export const settingsPatchInput = z
  .object({
    name: z.string().trim().min(1, "Give the workspace a name.").max(80, "Keep the name under 80 characters."),
    workingWeekdays: weekdays,
    healthThresholds: thresholds,
    staleDays: z.number().int("Use whole days.").min(1, "At least 1 day.").max(90, "At most 90 days."),
    scoreWeights: scoreWeightsInput,
    retentionMonths: z.number().int("Use whole months.").min(1, "At least 1 month.").max(120, "At most 120 months."),
    showOwnBreakdown: z.boolean(),
    phase2Enabled: z.boolean(),
    startDayAi: z.boolean(),
    mlPredictions: z.boolean(),
  })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to change.");
export type SettingsPatch = z.infer<typeof settingsPatchInput>;

/** Saves one or more settings (the others stay as they are). Founders and admins; Phase 2 is founder only. */
export async function updateWorkspaceSettings(tx: Tx, ctx: Ctx, patch: SettingsPatch): Promise<WorkspaceSettingsViewDTO> {
  assertCanWorkspace(ctx, "workspace.settings");
  const { name, ...rest } = patch;
  if (rest.phase2Enabled !== undefined) {
    if (ctx.role !== "founder") throw new ServiceError("forbidden", "Only a founder can turn Phase 2 on or off.");
    if (!getEnv().FEATURE_PHASE2) throw new ServiceError("forbidden", "Phase 2 is not available on this server.");
  }
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, ctx.workspaceId));
  if (!ws) throw notFound("Workspace");
  const next = { ...ws.settings, ...rest };
  await tx
    .update(workspaces)
    .set({ ...(name !== undefined ? { name } : {}), settings: next, updatedAt: new Date() })
    .where(eq(workspaces.id, ctx.workspaceId));
  await logActivity(tx, ctx, { projectId: null, action: "workspace.settings_changed", entityType: "workspace", entityId: ctx.workspaceId, details: { changed: Object.keys(patch) } });
  return getWorkspaceSettingsView(tx, ctx);
}

/* ------------------------------------------------------------------ holidays */

export const addHolidayInput = z.object({ date: isoDate, name: z.string().trim().min(1, "Name the holiday.").max(80) });
export const removeHolidayInput = z.object({ date: isoDate });

export async function addHoliday(tx: Tx, ctx: Ctx, input: z.infer<typeof addHolidayInput>): Promise<HolidayDTO> {
  assertCanWorkspace(ctx, "workspace.settings");
  const rows = await tx
    .insert(workspaceHolidays)
    .values({ workspaceId: ctx.workspaceId, date: input.date, name: input.name })
    .onConflictDoNothing()
    .returning({ date: workspaceHolidays.date });
  if (rows.length === 0) throw conflict("That date is already in the holiday list.");
  return { date: input.date, name: input.name };
}

export async function removeHoliday(tx: Tx, ctx: Ctx, date: string): Promise<{ date: string }> {
  assertCanWorkspace(ctx, "workspace.settings");
  await tx.delete(workspaceHolidays).where(and(eq(workspaceHolidays.workspaceId, ctx.workspaceId), eq(workspaceHolidays.date, date)));
  return { date };
}

/* ------------------------------------------------------------------ members and roles */

export async function listMembers(tx: Tx, ctx: Ctx): Promise<MemberDTO[]> {
  const rows = await tx
    .select({ userId: memberships.userId, role: memberships.role, name: user.name, email: user.email })
    .from(memberships)
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(eq(memberships.workspaceId, ctx.workspaceId))
    .orderBy(asc(user.name), asc(user.email));
  return rows.map((r) => ({ userId: r.userId, name: r.name, email: r.email, role: r.role, isYou: r.userId === ctx.userId }));
}

export const changeRoleInput = z.object({ userId: z.uuid(), role: z.enum(ROLES) });
export const removeMemberInput = z.object({ userId: z.uuid() });

async function founderCount(tx: Tx, workspaceId: string): Promise<number> {
  const [{ n }] = await tx
    .select({ n: count() })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, "founder")));
  return Number(n);
}

/**
 * Founders and admins change roles. Only a founder can make someone a founder or change a founder's
 * role (an admin cannot promote themselves). The last founder cannot be demoted.
 */
export async function changeMemberRole(tx: Tx, ctx: Ctx, input: z.infer<typeof changeRoleInput>): Promise<MemberDTO> {
  assertCanWorkspace(ctx, "workspace.settings");
  // Lock the founder rows so two demotions cannot race past the last-founder check.
  await tx.execute(sql`select 1 from memberships where workspace_id = ${ctx.workspaceId} and role = 'founder' for update`);
  const [m] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, ctx.workspaceId), eq(memberships.userId, input.userId)));
  if (!m) throw notFound("Member");
  if (m.role === input.role) throw invalid("That person already has this role.");
  if ((m.role === "founder" || input.role === "founder") && ctx.role !== "founder") {
    throw new ServiceError("forbidden", "Only a founder can give or change the founder role.");
  }
  if (m.role === "founder" && (await founderCount(tx, ctx.workspaceId)) <= 1) {
    throw conflict("A workspace needs at least one founder. Make someone else a founder first.");
  }
  await tx
    .update(memberships)
    .set({ role: input.role })
    .where(and(eq(memberships.workspaceId, ctx.workspaceId), eq(memberships.userId, input.userId)));
  await logActivity(tx, ctx, { projectId: null, action: "member.role_changed", entityType: "membership", entityId: input.userId, details: { from: m.role, to: input.role } });
  const row = (await listMembers(tx, ctx)).find((x) => x.userId === input.userId);
  if (!row) throw notFound("Member");
  return row;
}

/** Removes someone from the workspace (their person record and history stay). The last founder cannot be removed. */
export async function removeMember(tx: Tx, ctx: Ctx, input: z.infer<typeof removeMemberInput>): Promise<{ userId: string }> {
  assertCanWorkspace(ctx, "workspace.settings");
  await tx.execute(sql`select 1 from memberships where workspace_id = ${ctx.workspaceId} and role = 'founder' for update`);
  const [m] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, ctx.workspaceId), eq(memberships.userId, input.userId)));
  if (!m) throw notFound("Member");
  if (m.role === "founder") {
    if (ctx.role !== "founder") throw forbidden("workspace.settings");
    if ((await founderCount(tx, ctx.workspaceId)) <= 1) throw conflict("A workspace needs at least one founder. Make someone else a founder first.");
  }
  await tx.delete(projectMembers).where(and(eq(projectMembers.workspaceId, ctx.workspaceId), eq(projectMembers.userId, input.userId)));
  await tx.delete(projectLeads).where(and(eq(projectLeads.workspaceId, ctx.workspaceId), eq(projectLeads.userId, input.userId)));
  await tx.delete(memberships).where(and(eq(memberships.workspaceId, ctx.workspaceId), eq(memberships.userId, input.userId)));
  await logActivity(tx, ctx, { projectId: null, action: "member.removed", entityType: "membership", entityId: input.userId, details: { role: m.role } });
  return { userId: input.userId };
}
