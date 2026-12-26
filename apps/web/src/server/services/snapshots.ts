import "server-only";
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { addCalendarDays, computeProjectMetrics } from "@reckon/metrics";
import { getDb } from "../../db/client";
import { withWorkspace, type Tx } from "../../db/rls";
import { progressSnapshots, projects, workspaces } from "../../db/schema";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import { log } from "../log";
import { refreshWorkspaceCalibration } from "./calibration";
import { runRecurrences } from "./recurrences";
import { expireStartInputs } from "./start-inputs";
import { recomputeProjectInTx, snapshotRow, upsertSnapshots } from "./forecast";
import { buildFromRows, predictionOf, inputAsOf, inputHash, loadProjectRows, localDate, localHour, safeTimeZone, type BuiltInput } from "./metrics-input";

/**
 * Daily progress snapshots (MATH_SPEC 2.1 end-of-day convention, 14 row format).
 *
 * A snapshot for date D is the engine's output for the project state at the end of local day D,
 * rebuilt from the task event log (`inputAsOf`). Backfill replays every day from the project's
 * first day; the daily job fills any missing day and refreshes today's row. Both upsert on
 * (project_id, date), so running them twice writes the same rows.
 */

/** Calendar dates from `from` to `to` inclusive. */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addCalendarDays(d, 1)) out.push(d);
  return out;
}

/** Engine snapshot rows for the given dates (state replayed per day). */
export function replaySnapshotRows(built: BuiltInput, dates: readonly string[]) {
  const ws = built.rows.project.workspaceId;
  const projectId = built.rows.project.id;
  return dates.map((d) => {
    const input = d === built.asOf ? built.input : inputAsOf(built.history, d);
    const hash = d === built.asOf ? built.hash : inputHash(input);
    return snapshotRow(ws, projectId, computeProjectMetrics(input), hash, predictionOf(input));
  });
}

export interface BackfillResult {
  projectId: string;
  from: string | null;
  to: string | null;
  /** Rows written (one per calendar day). */
  rows: number;
}

/**
 * Replays history day by day from the project's first day (start date, else the earliest task)
 * to today (workspace-local), one snapshot per calendar day. Run after the seed and after
 * Notion/PRD imports. Idempotent. No health alerts are raised for history.
 */
export async function backfillSnapshots(
  tx: Tx,
  projectId: string,
  opts: { from?: string; to?: string; now?: Date } = {},
): Promise<BackfillResult> {
  const built = buildFromRows(await loadProjectRows(tx, projectId), { now: opts.now });
  const from = opts.from ?? built.history.firstDay;
  const to = opts.to ?? built.today;
  if (from > to) return { projectId, from: null, to: null, rows: 0 };
  const rows = replaySnapshotRows(built, datesBetween(from, to));
  await upsertSnapshots(tx, rows);
  return { projectId, from, to, rows: rows.length };
}

/** Days with no snapshot in the last `lookbackDays` (up to yesterday), replayed and written. */
export async function fillMissingSnapshots(tx: Tx, built: BuiltInput, lookbackDays = 60): Promise<number> {
  const ws = built.rows.project.workspaceId;
  const projectId = built.rows.project.id;
  const yesterday = addCalendarDays(built.today, -1);
  let from = addCalendarDays(built.today, -lookbackDays);
  if (built.history.firstDay > from) from = built.history.firstDay;
  if (from > yesterday) return 0;
  const have = await tx
    .select({ date: progressSnapshots.date })
    .from(progressSnapshots)
    .where(and(eq(progressSnapshots.workspaceId, ws), eq(progressSnapshots.projectId, projectId), gte(progressSnapshots.date, from)));
  const existing = new Set(have.map((h) => h.date));
  const missing = datesBetween(from, yesterday).filter((d) => !existing.has(d));
  if (missing.length === 0) return 0;
  return upsertSnapshots(tx, replaySnapshotRows(built, missing));
}

export interface DailySnapshotOptions {
  now?: Date;
  /** Run whatever the local time (cron route, tests). */
  force?: boolean;
  /** Only this workspace. */
  workspaceId?: string;
}

export interface DailySnapshotResult {
  workspaces: number;
  skipped: number;
  projects: number;
  rows: number;
  failures: number;
  /** Recurring-task occurrences created. */
  occurrences: number;
}

/** Projects the daily job keeps up to date: not archived, not done or cancelled. */
const ACTIVE_STATUSES = ["planning", "active", "paused"] as const;

async function workspaceIds(only?: string): Promise<string[]> {
  if (only) return [only];
  const rows = await getDb().execute<{ id: string }>(sql`select t.id from app_list_workspace_ids() as t(id)`);
  return Array.from(rows).map((r) => r.id);
}

/**
 * `snapshots.daily`. Scheduled hourly at :30 UTC (see SCHEDULES); a workspace is processed when
 * its local hour is 0, i.e. at 00:30 local time for whole-hour offsets (UTC when the workspace has
 * no time zone setting). For each active project, in its own transaction: replay any day missing
 * in the last 60 days (so a stopped worker leaves no gaps), then refresh today's row through the
 * recompute path (cache, health alerts). Then the workspace calibration is recomputed.
 * Before the projects, due recurring tasks get their next occurrence (`runRecurrences`).
 */
export async function runDailySnapshots(opts: DailySnapshotOptions = {}): Promise<DailySnapshotResult> {
  const now = opts.now ?? new Date();
  const out: DailySnapshotResult = { workspaces: 0, skipped: 0, projects: 0, rows: 0, failures: 0, occurrences: 0 };
  for (const workspaceId of await workspaceIds(opts.workspaceId)) {
    // Whatever is wrong with one workspace (unreadable settings, say) must not stop the ones after it.
    let due = true;
    try {
      due = await snapshotWorkspace(workspaceId, now, opts.force ?? false, out);
    } catch (err) {
      out.failures++;
      log.error("daily snapshots failed for the workspace", { workspaceId, err });
    }
    if (!due) continue;
    // Start-day text waits at most START_TEXT_DAYS for its reading, also in a project nothing recomputes any more.
    try {
      await expireStartInputs(workspaceId);
    } catch (err) {
      out.failures++;
      log.error("erasing old start-day text failed", { workspaceId, err });
    }
  }
  return out;
}

/** False: not this workspace's hour. */
async function snapshotWorkspace(workspaceId: string, now: Date, force: boolean, out: DailySnapshotResult): Promise<boolean> {
  const ids = await withWorkspace({ workspaceId, userId: null }, async (tx) => {
    const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const tz = safeTimeZone(resolveWorkspaceSettings(ws?.settings ?? {}).timezone);
    if (!force && localHour(now, tz) !== 0) return null;
    const rows = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt), inArray(projects.status, [...ACTIVE_STATUSES])));
    return rows.map((r) => r.id);
  });
  if (ids === null) {
    out.skipped++;
    return false;
  }
  out.workspaces++;
  try {
    // Recurring tasks first, so today's snapshots include the occurrences created today.
    out.occurrences += await withWorkspace({ workspaceId, userId: null }, (tx) => runRecurrences(tx, workspaceId, now));
  } catch (err) {
    out.failures++;
    log.error("recurring tasks failed", { workspaceId, err });
  }
  for (const projectId of ids) {
    try {
      const written = await withWorkspace({ workspaceId, userId: null }, async (tx) => {
        const built = buildFromRows(await loadProjectRows(tx, projectId), { now });
        const filled = await fillMissingSnapshots(tx, built);
        const r = await recomputeProjectInTx(tx, projectId, { built, now });
        return filled + (r.snapshotWritten ? 1 : 0);
      });
      out.projects++;
      out.rows += written;
    } catch (err) {
      out.failures++;
      log.error("daily snapshot failed", { workspaceId, projectId, err });
    }
  }
  await withWorkspace({ workspaceId, userId: null }, (tx) => refreshWorkspaceCalibration(tx, workspaceId));
  return true;
}

/** Local "today" for a workspace (exported for views and tests). */
export function workspaceToday(tz: string, now = new Date()): string {
  return localDate(now, tz);
}
