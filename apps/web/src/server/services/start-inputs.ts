import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { ageingWip, SPEC_VERSION, type AgeingResult, type ProjectInput } from "@reckon/metrics";
import { rateLimitHit, withWorkspace, type Tx } from "../../db/rls";
import { taskStartInputs, tasks, workspaces, type StartForecast, type StartShadow } from "../../db/schema";
import { NOT_SENT, readIssueTypes, START_INPUTS_VERSION, startInputs, type ReadTypesOptions } from "../ai/start-inputs";
import { log } from "../log";
import { buildFromRows, loadProjectRows } from "./metrics-input";
import { loadPoolInputs, withStartInputs } from "./project-measures";

/**
 * Start-day inputs of the duration model (MATH_SPEC 27.2.5), end to end:
 * 1. The database trigger reckon_capture_task_start (migration 0020) writes a task_start_inputs row in the transaction
 *    that starts a task: its title, description and source fields as they were at that moment.
 * 2. `fillStartInputs` (end of `project.recompute`) claims the rows not read yet, reads the issue type (Claude when the
 *    workspace allowed it on the start day and still does, else rules for the log; outside any transaction), stores
 *    `inputs` once and erases the text. A row that only met a limit waits, with its text, for the next run, at most
 *    `START_TEXT_DAYS` days. `sent_at` is set before a text leaves, so no text leaves twice.
 * 3. `taskMeasures` puts the stored inputs on the task predictions (ageing P50/P85, chance of the due date). They take part
 *    through the blend of 27.2.6, for tasks where they fill a gap, unless the workspace has switched the trained
 *    predictions off (`mlPredictions`). The setting `startDayAi` controls only whether text is sent to Claude: the source
 *    fields (priority, dependencies, review status and so on) are stored and used without it.
 * With each fill it logs what the standard and the masked model said for the start day, so a later test on fresh data has
 * forecasts made before the outcome was known. That log is never read by the app.
 */

/** Tasks per workspace per day whose text may go to Claude; past it no type is read. */
export const START_AI_TASKS_PER_DAY = 200;
/** Worst-case spend of one run, reserved before each call. */
export const START_MAX_COST_USD = 0.25;
/** Days a captured text may wait for its reading. After that the row is stored without one and the text is erased. */
export const START_TEXT_DAYS = 7;
/** A claim older than this belongs to a run that died; the row is read again. */
const CLAIM_MINUTES = 10;

export interface FillDeps {
  read?: Omit<ReadTypesOptions, "enabled" | "sending">;
}

export interface FillResult {
  filled: number;
  /** Rows a limit held back; they wait for the next run. */
  waiting: number;
  ai: number;
  rule: number;
  costUsd: number;
}

interface Pending {
  taskId: string;
  startedOn: string;
  title: string | null;
  description: string | null;
  facts: typeof taskStartInputs.$inferSelect["facts"];
  gone: boolean;
  sent: boolean;
  old: boolean;
  capturedAt: string;
}

/** Takes the project's unread rows, so two recomputes at once do not both pay for them. */
async function claim(tx: Tx, workspaceId: string, projectId: string, oldOnly: boolean): Promise<Pending[]> {
  const rows = await tx
    .update(taskStartInputs)
    .set({ claimedAt: sql`now()` })
    .from(tasks)
    .where(
      and(
        eq(taskStartInputs.workspaceId, workspaceId),
        eq(taskStartInputs.projectId, projectId),
        isNull(taskStartInputs.inputs),
        sql`(${taskStartInputs.claimedAt} is null or ${taskStartInputs.claimedAt} < now() - make_interval(mins => ${CLAIM_MINUTES}))`,
        oldOnly ? sql`${taskStartInputs.capturedAt} < now() - make_interval(days => ${START_TEXT_DAYS})` : undefined,
        eq(tasks.workspaceId, taskStartInputs.workspaceId),
        eq(tasks.id, taskStartInputs.taskId),
      ),
    )
    .returning({
      taskId: taskStartInputs.taskId,
      startedOn: taskStartInputs.startedOn,
      title: taskStartInputs.title,
      description: taskStartInputs.description,
      facts: taskStartInputs.facts,
      gone: sql<boolean>`(${tasks.deletedAt} is not null or ${tasks.status} = 'cancelled')`,
      sent: sql<boolean>`${taskStartInputs.sentAt} is not null`,
      old: sql<boolean>`${taskStartInputs.capturedAt} < now() - make_interval(days => ${START_TEXT_DAYS})`,
      capturedAt: sql<string>`to_char(${taskStartInputs.capturedAt} at time zone 'UTC', 'YYYYMMDDHH24MISSUS')`,
    });
  // The longest waiting first, so a limit never holds the same task back again and again.
  return rows.sort((a, b) => (a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : a.taskId < b.taskId ? -1 : 1));
}

/** Marks a row as sent, in its own transaction, before the call. False when it was marked before. */
async function markSent(workspaceId: string, taskId: string): Promise<boolean> {
  const rows = await withWorkspace({ workspaceId, userId: null }, (tx) =>
    tx
      .update(taskStartInputs)
      .set({ sentAt: sql`now()` })
      .where(and(eq(taskStartInputs.workspaceId, workspaceId), eq(taskStartInputs.taskId, taskId), isNull(taskStartInputs.sentAt), isNull(taskStartInputs.inputs)))
      .returning({ id: taskStartInputs.taskId }),
  );
  return rows.length === 1;
}

/** Why a row's text may not leave, whatever the switch says. */
function keepReason(p: Pending): string | null {
  if (p.gone) return NOT_SENT.gone;
  if (p.sent) return NOT_SENT.sentBefore;
  return p.old ? NOT_SENT.tooOld : null;
}

function forecastOf(r: AgeingResult["tasks"][number]): StartForecast {
  const n = r.inputs;
  return {
    source: r.source,
    p50_days: r.p50_days,
    p85_days: r.p85_days,
    model: n?.model ?? null,
    known: n?.known ?? null,
    of: n?.of ?? null,
    used: n?.ai_used ?? [],
    refused: n?.ai_ignored ?? [],
  };
}

/**
 * Pure: the ageing rows of `taskIds` under the standard and the masked duration model. The setting exists only on the
 * copies made here.
 */
export function shadowForecasts(projectId: string, asOf: string, projects: ProjectInput[], taskIds: ReadonlySet<string>): Map<string, StartShadow> {
  const run = (list: ProjectInput[]) => new Map(ageingWip({ schema: "reckon.task_risk.v1", project_id: projectId, projects: list }).tasks.map((t) => [t.task_id, t]));
  /** Both named, so the log keeps its meaning whatever the engine's own default becomes. */
  const as = (duration_model: "standard" | "masked") => run(projects.map((p) => ({ ...p, settings: { ...p.settings, mc: { ...p.settings?.mc, duration_model } } })));
  const [standard, masked] = [as("standard"), as("masked")];
  const out = new Map<string, StartShadow>();
  for (const id of taskIds) {
    const s = standard.get(id);
    const m = masked.get(id);
    if (s && m) out.set(id, { spec_version: SPEC_VERSION, as_of: asOf, standard: forecastOf(s), masked: forecastOf(m) });
  }
  return out;
}

/** Shadow forecasts for freshly read tasks, each on the input replayed to its own start day. */
async function shadows(tx: Tx, workspaceId: string, projectId: string, fresh: { taskId: string; startedOn: string; title: string | null; inputs: Record<string, number> }[]): Promise<Map<string, StartShadow>> {
  const out = new Map<string, StartShadow>();
  const rows = await loadProjectRows(tx, projectId);
  for (const day of new Set(fresh.map((f) => f.startedOn))) {
    const built = buildFromRows(rows, { asOf: day });
    const stored = await withStartInputs(tx, workspaceId, [built.input, ...(await loadPoolInputs(tx, built))]);
    const mine = new Map(fresh.filter((f) => f.startedOn === day).map((f) => [f.taskId, f]));
    // Points, dates and assignees are replayed from the event log; the title is not, so the captured one goes in.
    const projects = stored.map((p) => ({
      ...p,
      tasks: (p.tasks ?? []).map((t) => {
        const f = mine.get(t.id);
        return f ? { ...t, title: f.title ?? t.title, ai_inputs: f.inputs } : t;
      }),
    }));
    for (const [id, s] of shadowForecasts(projectId, day, projects, new Set(mine.keys()))) out.set(id, s);
  }
  return out;
}

/**
 * The workspace's own switch (Settings, Privacy), read fresh from the database. On only when the stored value is exactly
 * `true`: missing, malformed or no workspace row all mean off.
 */
async function startDayAiOn(workspaceId: string): Promise<boolean> {
  const rows = await withWorkspace(
    { workspaceId, userId: null },
    (tx) => tx.select({ on: sql<boolean>`coalesce(${workspaces.settings} -> 'startDayAi' = 'true'::jsonb, false)` }).from(workspaces).where(eq(workspaces.id, workspaceId)),
    { readOnly: true },
  );
  return rows.some((r) => r.on);
}

/**
 * Reads every captured, unread start of the project, and closes rows of the workspace's other projects whose text is
 * older than `START_TEXT_DAYS`. Runs as the system, after a recompute; with nothing captured it is two indexed
 * statements. Running it twice changes nothing: a filled row is frozen.
 */
export async function fillStartInputs(workspaceId: string, projectId: string, deps: FillDeps = {}): Promise<FillResult> {
  const own = await fillProject(workspaceId, projectId, deps);
  await expireStartInputs(workspaceId, projectId);
  return own;
}

/** Closes the rows whose text has waited too long. Nothing is sent. */
export async function expireStartInputs(workspaceId: string, except?: string): Promise<void> {
  const late = await withWorkspace({ workspaceId, userId: null }, (tx) =>
    tx
      .selectDistinct({ id: taskStartInputs.projectId })
      .from(taskStartInputs)
      .where(and(eq(taskStartInputs.workspaceId, workspaceId), isNull(taskStartInputs.inputs), sql`${taskStartInputs.capturedAt} < now() - make_interval(days => ${START_TEXT_DAYS})`)),
    { readOnly: true },
  );
  for (const p of late) if (p.id !== except) await fillProject(workspaceId, p.id, { read: { apiKey: null } }, true);
}

async function fillProject(workspaceId: string, projectId: string, deps: FillDeps, oldOnly = false): Promise<FillResult> {
  const ctx = { workspaceId, userId: null };
  const pending = await withWorkspace(ctx, (tx) => claim(tx, workspaceId, projectId, oldOnly));
  if (!pending.length) return { filled: 0, waiting: 0, ai: 0, rule: 0, costUsd: 0 };

  const read = await readIssueTypes(
    pending.map((p) => ({ title: p.title ?? "", description: p.description, category: p.facts.category, keep: keepReason(p), offAtStart: p.facts.ai_allowed !== true })),
    {
      maxCostUsd: START_MAX_COST_USD,
      allow: () => rateLimitHit(`start-inputs:${workspaceId}`, START_AI_TASKS_PER_DAY, 86_400),
      ...deps.read,
      // Last, so no caller can replace them.
      enabled: () => startDayAiOn(workspaceId),
      sending: (i) => markSent(workspaceId, pending[i].taskId),
    },
  );
  const later = pending.filter((_, i) => read.results[i].later).map((p) => p.taskId);
  if (later.length > 0) await withWorkspace(ctx, (tx) => tx.update(taskStartInputs).set({ claimedAt: null }).where(and(eq(taskStartInputs.workspaceId, workspaceId), inArray(taskStartInputs.taskId, later), isNull(taskStartInputs.inputs))));
  const fresh = pending.flatMap((p, i) =>
    read.results[i].later ? [] : [{ taskId: p.taskId, startedOn: p.startedOn, title: p.title, inputs: startInputs(p.facts, p.description, read.results[i].type) as Record<string, number>, reading: read.results[i] }],
  );
  if (!fresh.length) return { filled: 0, waiting: later.length, ai: 0, rule: 0, costUsd: read.costUsd };

  let shadow = new Map<string, StartShadow>();
  try {
    shadow = await withWorkspace(ctx, (tx) => shadows(tx, workspaceId, projectId, fresh), { readOnly: true });
  } catch (err) {
    log.warn("start-day shadow forecast failed", { projectId, workspaceId, err }); // the inputs still count
  }

  const payload = JSON.stringify(
    fresh.map((f) => ({
      id: f.taskId,
      inputs: f.inputs,
      ai_type: f.reading.aiType,
      rule_type: f.reading.ruleType,
      source: f.reading.source,
      model: f.reading.model,
      reason: f.reading.fallbackReason,
      shadow: shadow.get(f.taskId) ?? null,
    })),
  );
  const written = await withWorkspace(ctx, (tx) =>
    tx.execute<{ task_id: string }>(sql`
      update ${taskStartInputs} as s
         set inputs = v.inputs, ai_type = v.ai_type, rule_type = v.rule_type, source = v.source, version = ${START_INPUTS_VERSION},
             model = v.model, fallback_reason = v.reason, shadow = v.shadow, filled_at = now(), title = null, description = null
        from jsonb_to_recordset(${payload}::jsonb) as v(id uuid, inputs jsonb, ai_type text, rule_type text, source text, model text, reason text, shadow jsonb)
       where s.workspace_id = ${workspaceId} and s.task_id = v.id and s.inputs is null
      returning s.task_id`),
  );
  const filled = Array.from(written).length;
  // Counts and cost only: no title, no description.
  log.info("start inputs stored", { projectId, workspaceId, filled, waiting: later.length, ai: read.aiCount, costUsd: read.costUsd });
  return { filled, waiting: later.length, ai: read.aiCount, rule: fresh.length - read.aiCount, costUsd: read.costUsd };
}
