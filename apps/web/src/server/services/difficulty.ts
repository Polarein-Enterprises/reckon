import "server-only";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { rateLimitHit, withWorkspace, type Tx } from "../../db/rls";
import { AI_LEVERAGE, DIFFICULTY_FACTORS, projectLeads, projects, taskCategories, tasks } from "../../db/schema";
import {
  suggestDifficulty,
  suggestDifficultyBatch,
  type BatchOptions,
  type DifficultyInput,
  type DifficultySuggestion,
  type SuggestOptions,
} from "../ai/difficulty";
import { notFound, ServiceError } from "../result";
import { assertCan, assertCanRead } from "./authz";
import type { DifficultySuggestionDTO, ProjectSuggestionsDTO, TaskDifficultyDTO } from "./contribution-types";
import type { Ctx } from "./types";

/**
 * Difficulty ratings (MATH_SPEC 25.2-25.3, ticket E5).
 *
 * - Suggest (anyone who may edit tasks on the project): the AI suggester (Claude, or its rule fallback) rates the task;
 *   the rating is stored with `difficulty_source` = the suggester's source ("ai" or "rule"), never "lead", and never
 *   over a lead-confirmed rating (guarded in the UPDATE itself, so a confirmation that lands between the read and the
 *   write wins). The model call runs outside any database transaction.
 * - Confirm (founders, admins, the project's lead, the project owner): stores the values with source "lead".
 * - Auto-suggest (`autoSuggestDifficulty`): for a job after tasks are created or imported; rates only unrated tasks.
 * Reasons (DR1) are stored with each suggestion in tasks.difficulty_reasons; a lead confirmation keeps the reasons of
 * the factors it leaves unchanged and drops the others (they explained a level that is no longer there).
 */

const level = z.number().int().min(1).max(5);
export const difficultyValues = z.strictObject({ scope: level, novelty: level, skill: level, iteration: level, coordination: level, risk: level });

export const suggestTaskInput = z.object({ taskId: z.uuid() });
export const suggestProjectInput = z.object({ projectId: z.uuid() });
export const confirmDifficultyInput = z.object({
  taskId: z.uuid(),
  difficulty: difficultyValues,
  /** Omit to keep the current value; null clears it (engine reads absent as "none"). */
  aiLeverage: z.enum(AI_LEVERAGE).nullable().optional(),
});

/** Suggestions one person may ask for per hour (each may call Claude; a project run spends up to its batch cap). */
export const SUGGEST_LIMIT = { limit: 30, windowSeconds: 3600 };
/** Automatic runs after a recompute that may call Claude, per workspace per day; past it they use the rule path. */
export const AUTO_AI_RUNS_PER_DAY = 24;

async function limitSuggestions(ctx: Ctx) {
  if (!(await rateLimitHit(`difficulty:${ctx.userId}`, SUGGEST_LIMIT.limit, SUGGEST_LIMIT.windowSeconds))) {
    throw new ServiceError("forbidden", "You have asked for many suggestions in the last hour. Wait a few minutes and try again.");
  }
}

export interface SuggestDeps {
  suggest?: (input: DifficultyInput, opts?: SuggestOptions) => Promise<DifficultySuggestion>;
  suggestBatch?: typeof suggestDifficultyBatch;
  batch?: BatchOptions;
  now?: () => Date;
}

interface Candidate {
  taskId: string;
  projectId: string;
  input: DifficultyInput;
  locked: boolean;
}

/** Tasks to rate with what the suggester reads. `onlyUnrated` skips any task that already has a rating. */
async function loadCandidates(tx: Tx, workspaceId: string, where: { taskId?: string; projectId?: string; onlyUnrated?: boolean }): Promise<Candidate[]> {
  const rows = await tx
    .select({
      id: tasks.id,
      projectId: tasks.projectId,
      title: tasks.title,
      description: tasks.description,
      category: taskCategories.name,
      estimateHours: tasks.estimateHours,
      points: tasks.estimatePoints,
      size: tasks.size,
      source: tasks.difficultySource,
      projectName: projects.name,
      subtasks: sql<number>`(select count(*)::int from tasks s where s.workspace_id = ${tasks.workspaceId} and s.parent_id = ${tasks.id} and s.deleted_at is null)`,
    })
    .from(tasks)
    .innerJoin(projects, and(eq(projects.workspaceId, tasks.workspaceId), eq(projects.id, tasks.projectId)))
    .leftJoin(taskCategories, and(eq(taskCategories.workspaceId, tasks.workspaceId), eq(taskCategories.id, tasks.categoryId)))
    .where(
      and(
        eq(tasks.workspaceId, workspaceId),
        isNull(tasks.deletedAt),
        where.taskId ? eq(tasks.id, where.taskId) : undefined,
        where.projectId ? and(eq(tasks.projectId, where.projectId), isNull(tasks.parentId), ne(tasks.status, "cancelled")) : undefined,
        where.onlyUnrated ? isNull(tasks.difficulty) : undefined,
      ),
    )
    .orderBy(tasks.createdAt, tasks.id);
  const num = (v: string | null) => (v == null ? null : Number(v));
  return rows.map((r) => ({
    taskId: r.id,
    projectId: r.projectId,
    locked: r.source === "lead",
    input: {
      title: r.title,
      description: r.description,
      category: r.category,
      estimateHours: num(r.estimateHours),
      points: num(r.points),
      size: r.size,
      subtaskCount: r.subtasks,
      projectContext: r.projectName,
    },
  }));
}

type Reasons = Partial<Record<(typeof DIFFICULTY_FACTORS)[number], string>>;

/** Reasons as the column accepts them (migration 0018): known factors only, 1-240 characters each; null when none. */
export function cleanReasons(r: Record<string, unknown> | null | undefined): Reasons | null {
  const out: Reasons = {};
  for (const f of DIFFICULTY_FACTORS) {
    const v = r?.[f];
    if (typeof v !== "string") continue;
    const t = v.replace(/\s+/g, " ").trim();
    if (t) out[f] = t.length > 240 ? `${t.slice(0, 239)}…` : t;
  }
  return Object.keys(out).length ? out : null;
}

/** Stores suggestions on tasks that are not lead-confirmed. Returns the ids actually written. */
async function storeSuggestions(tx: Tx, workspaceId: string, items: { taskId: string; s: DifficultySuggestion }[], at: Date): Promise<Set<string>> {
  if (!items.length) return new Set();
  // One set-based UPDATE (RF5: bulk paths use a fixed number of statements). Never overwrites a lead rating.
  const payload = JSON.stringify(items.map(({ taskId, s }) => ({ id: taskId, d: s.difficulty, l: s.ai_leverage, src: s.source, r: cleanReasons(s.reasons) })));
  const rows = await tx.execute<{ id: string }>(sql`
    update ${tasks} as t
       set difficulty = v.d, ai_leverage = v.l, difficulty_source = v.src, difficulty_reasons = v.r, difficulty_set_by = null, difficulty_set_at = ${at.toISOString()}::timestamptz
      from jsonb_to_recordset(${payload}::jsonb) as v(id uuid, d jsonb, l text, src text, r jsonb)
     where t.workspace_id = ${workspaceId} and t.id = v.id
       and (t.difficulty_source is null or t.difficulty_source <> 'lead')
    returning t.id`);
  return new Set(rows.map((r) => r.id));
}

const dto = (taskId: string, projectId: string, s: DifficultySuggestion, stored: boolean): DifficultySuggestionDTO => ({
  taskId,
  projectId,
  difficulty: s.difficulty,
  aiLeverage: s.ai_leverage,
  // The suggester only ever says "ai" or "rule"; pin it so nothing else can reach the column.
  source: s.source === "ai" ? "ai" : "rule",
  reasons: s.reasons,
  confidence: s.confidence,
  stored,
  fallbackReason: s.fallback_reason ?? null,
});

/** Suggest and store a rating for one task (kept as a suggestion when the task already has a lead rating). */
export async function suggestDifficultyForTask(ctx: Ctx, taskId: string, deps: SuggestDeps = {}): Promise<DifficultySuggestionDTO> {
  const [c] = await withWorkspace(ctx, async (tx) => {
    const found = await loadCandidates(tx, ctx.workspaceId, { taskId });
    if (!found[0]) throw notFound("Task");
    await assertCan(tx, ctx, "task.edit", found[0].projectId);
    return found;
  });
  await limitSuggestions(ctx);
  const s = await (deps.suggest ?? suggestDifficulty)(c.input);
  s.source = s.source === "ai" ? "ai" : "rule";
  if (c.locked) return dto(taskId, c.projectId, s, false);
  const written = await withWorkspace(ctx, (tx) => storeSuggestions(tx, ctx.workspaceId, [{ taskId, s }], deps.now?.() ?? new Date()));
  return dto(taskId, c.projectId, s, written.has(taskId));
}

async function suggestUnrated(
  ctx: { workspaceId: string; userId: string | null },
  projectId: string,
  deps: SuggestDeps,
  check?: (tx: Tx) => Promise<void>,
  batchOpts: () => Promise<BatchOptions | undefined> = async () => deps.batch,
): Promise<ProjectSuggestionsDTO> {
  const list = (
    await withWorkspace(ctx, async (tx) => {
      if (check) await check(tx);
      return loadCandidates(tx, ctx.workspaceId, { projectId, onlyUnrated: true });
    })
  ).filter((c) => c.input.title.trim() !== ""); // the suggester refuses a blank title; one must not block the rest
  if (!list.length) return { projectId, suggested: 0, ai: 0, rule: 0, skippedForCost: 0, results: [] };
  const batch = await (deps.suggestBatch ?? suggestDifficultyBatch)(
    list.map((c) => c.input),
    await batchOpts(),
  );
  const items = list.map((c, i) => {
    const s = batch.results[i] as DifficultySuggestion;
    s.source = s.source === "ai" ? "ai" : "rule";
    return { taskId: c.taskId, s };
  });
  const written = await withWorkspace(ctx, (tx) => storeSuggestions(tx, ctx.workspaceId, items, deps.now?.() ?? new Date()));
  return {
    projectId,
    suggested: written.size,
    ai: batch.aiCount,
    rule: batch.ruleCount,
    skippedForCost: batch.skippedForCost,
    results: items.map((x) => dto(x.taskId, projectId, x.s, written.has(x.taskId))),
  };
}

/** Suggest and store ratings for every unrated work item of a project (task editors). */
export async function suggestDifficultyForProject(ctx: Ctx, projectId: string, deps: SuggestDeps = {}): Promise<ProjectSuggestionsDTO> {
  return suggestUnrated(ctx, projectId, deps, async (tx) => {
    await assertCan(tx, ctx, "task.edit", projectId);
    await limitSuggestions(ctx);
  });
}

/**
 * For a job after tasks are created or imported (no user: the system acts). Rates only unrated work items of the
 * project, so running it twice changes nothing. Never touches a lead rating.
 */
export async function autoSuggestDifficulty(workspaceId: string, projectId: string, deps: SuggestDeps = {}): Promise<ProjectSuggestionsDTO> {
  // Every recompute ends here. Each run with unrated work spends at most the batch cap (BatchOptions.maxCostUsd); the
  // daily count bounds a workspace that keeps adding tasks to AUTO_AI_RUNS_PER_DAY x the cap. Runs with nothing to rate
  // return before this and are not counted.
  return suggestUnrated({ workspaceId, userId: null }, projectId, deps, undefined, async () =>
    (await rateLimitHit(`difficulty-auto:${workspaceId}`, AUTO_AI_RUNS_PER_DAY, 86_400)) ? deps.batch : { ...deps.batch, apiKey: null },
  );
}

/** Founders, admins, the project's lead (project_leads) and the project owner confirm ratings. */
async function assertCanConfirm(tx: Tx, ctx: Ctx, projectId: string) {
  await assertCanRead(tx, ctx, projectId);
  if (ctx.role === "founder" || ctx.role === "admin") return;
  const [row] = await tx
    .select({ owner: projects.ownerUserId, lead: projectLeads.userId })
    .from(projects)
    .leftJoin(projectLeads, and(eq(projectLeads.workspaceId, projects.workspaceId), eq(projectLeads.projectId, projects.id), eq(projectLeads.userId, ctx.userId)))
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
  if (row && ctx.role !== "guest" && (row.owner === ctx.userId || row.lead === ctx.userId)) return;
  throw new ServiceError("forbidden", "Only a lead of this project can confirm a difficulty rating.");
}

/** Whether the caller may confirm ratings on the project (for showing the control; confirmDifficulty checks again). */
export async function canConfirmDifficulty(tx: Tx, ctx: Ctx, projectId: string): Promise<boolean> {
  try {
    await assertCanConfirm(tx, ctx, projectId);
    return true;
  } catch (err) {
    if (err instanceof ServiceError && (err.code === "forbidden" || err.code === "not_found")) return false;
    throw err;
  }
}

/** A lead confirms (or changes) a task's rating: stored with source "lead". */
export async function confirmDifficulty(tx: Tx, ctx: Ctx, input: z.output<typeof confirmDifficultyInput>, opts: { at?: Date } = {}): Promise<TaskDifficultyDTO> {
  const [t] = await tx
    .select({ projectId: tasks.projectId, difficulty: tasks.difficulty, reasons: tasks.difficultyReasons })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, input.taskId), isNull(tasks.deletedAt)));
  if (!t) throw notFound("Task");
  await assertCanConfirm(tx, ctx, t.projectId);
  // Keep the reason of each factor the lead left at the suggested level; a changed level has no reason any more.
  const kept = cleanReasons(Object.fromEntries(DIFFICULTY_FACTORS.filter((f) => t.difficulty?.[f] === input.difficulty[f]).map((f) => [f, t.reasons?.[f]])));
  const [row] = await tx
    .update(tasks)
    .set({
      difficulty: input.difficulty,
      ...(input.aiLeverage !== undefined ? { aiLeverage: input.aiLeverage } : {}),
      difficultySource: "lead",
      difficultyReasons: kept,
      difficultySetBy: ctx.userId,
      difficultySetAt: opts.at ?? new Date(),
    })
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, input.taskId)))
    .returning({
      difficulty: tasks.difficulty,
      aiLeverage: tasks.aiLeverage,
      source: tasks.difficultySource,
      reasons: tasks.difficultyReasons,
      setBy: tasks.difficultySetBy,
      setAt: tasks.difficultySetAt,
    });
  return {
    taskId: input.taskId,
    projectId: t.projectId,
    difficulty: row.difficulty,
    aiLeverage: row.aiLeverage,
    source: row.source,
    reasons: row.reasons ?? null,
    setByUserId: row.setBy,
    setAt: row.setAt ? row.setAt.toISOString() : null,
  };
}
