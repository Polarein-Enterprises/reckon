import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { withWorkspace } from "../../db/rls";
import { log } from "../log";
import { freezeLeaderboard, recordScorePeriod } from "../services/score";
import { addMonths, loadScoreData, localDate, monthOf } from "../services/score-input";
import { phase2Active } from "../services/workspace";

export interface MonthlyScoreOptions {
  now?: Date;
  /** Only this workspace (tests, manual runs). */
  workspaceId?: string;
  /** The closed month to record (YYYY-MM). Default: the month before today in each workspace's time zone. */
  month?: string;
}

export interface MonthlyScoreResult {
  workspaces: number;
  recorded: number;
  alreadyFrozen: number;
  notClosed: number;
  leaderboards: number;
  failures: number;
}

async function workspaceIds(only?: string): Promise<string[]> {
  if (only) return [only];
  const rows = await getDb().execute<{ id: string }>(sql`select t.id from app_list_workspace_ids() as t(id)`);
  return Array.from(rows).map((r) => r.id);
}

/**
 * `scores.monthly`: runs at 02:00 UTC on the 1st (and again on the 2nd, so workspaces west of UTC, whose
 * month ends later, are caught). For every workspace: freeze the closed month's scores
 * (`recordScorePeriod`), then, when Phase 2 is on, freeze the leaderboard (`freezeLeaderboard`).
 * Idempotent: a frozen month and an existing snapshot are left untouched, so a retry or the second run is a no-op.
 * Each workspace runs in its own transaction; one failing workspace does not stop the others.
 */
export async function runMonthlyScores(opts: MonthlyScoreOptions = {}): Promise<MonthlyScoreResult> {
  const now = opts.now ?? new Date();
  const out: MonthlyScoreResult = { workspaces: 0, recorded: 0, alreadyFrozen: 0, notClosed: 0, leaderboards: 0, failures: 0 };
  for (const workspaceId of await workspaceIds(opts.workspaceId)) {
    out.workspaces++;
    try {
      await withWorkspace({ workspaceId, userId: null }, async (tx) => {
        const data = await loadScoreData(tx, workspaceId);
        const month = opts.month ?? addMonths(monthOf(localDate(now, data.settings.timezone)), -1);
        const r = await recordScorePeriod(tx, workspaceId, month, { now });
        if (r.status === "recorded") out.recorded++;
        else if (r.status === "already_frozen") out.alreadyFrozen++;
        else out.notClosed++;
        if (r.status !== "not_closed" && phase2Active(data.settings)) {
          const lb = await freezeLeaderboard(tx, workspaceId, month, { now });
          if (lb.created) out.leaderboards++;
        }
      });
    } catch (err) {
      out.failures++;
      log.error("monthly score job failed", { workspaceId, err });
    }
  }
  return out;
}
