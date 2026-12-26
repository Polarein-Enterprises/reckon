import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import { Calendar, calibration, dayNum, type ForecastRecord } from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { workspaceCalibration, workspaceHolidays, workspaces } from "../../db/schema";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import { DEFAULT_CALIBRATION_FACTOR } from "./metrics-input";
import { DEFAULT_MILESTONE_FACTOR, fitMilestoneFactor, loadMilestoneRecords } from "./milestone-outcomes";

/**
 * Measured calibration of the 85% forecasts (MATH_SPEC 13) and the workspace conformal factor
 * (MATH_SPEC 7.6), from the workspace's own snapshots.
 *
 * A forecast record is a daily snapshot whose primary forecast was Monte Carlo, of a project that
 * has since finished (its latest snapshot says "done"; the finish date is the last completion).
 * Only snapshots made the way the workspace predicts now count (`details.prediction`; rows from before 2.0.0 have none and
 * are "classic"), so records of the trained models and of the previous forecasts are never mixed.
 * The engine keeps one per project per ISO week, counts hits (finish <= P85 date) and fits the
 * factor from `actual working days / raw P85 days`.
 */

export const CALIBRATION_MIN_FORECASTS = 20;
export const CALIBRATION_MIN_PROJECTS = 3;
/** Held-out backtest figure on synthetic data (math-ref/BACKTEST.md), shown until there is enough history. */
export const NOT_ENOUGH_HISTORY_TEXT =
  "Not enough finished projects yet. In testing on synthetic data our 85% forecasts covered 86% of outcomes.";
/** The same with trained predictions on: the later date held in 0.868 [0.849, 0.887] on 2021 (MATH_SPEC 28.2). */
export const NOT_ENOUGH_HISTORY_TEXT_ML =
  "Not enough finished projects yet to check these dates on your own work. On 2,011 releases in public projects the later date held in 87 of 100 forecasts.";

export interface CalibrationDTO {
  /** True when N >= 20 forecasts from at least 3 projects (MATH_SPEC 13). */
  shown: boolean;
  /** "Our 85% forecasts were right 83% of the time across 41 past forecasts." or the not-enough-history text; trained dates have their own sentence. */
  text: string;
  state: "measured" | "not_enough_history";
  forecasts: number;
  hits: number;
  projects: number;
  /** Exact hit rate "n/d", null when there are no forecasts. */
  rate: string | null;
  /** Whole percent, half to even. */
  display: number | null;
  /** The conformal factor applied to Monte Carlo durations, and where it comes from. */
  factor: {
    value: string;
    source: "default" | "workspace";
    /** "default from backtest" or "from 34 of your forecasts". */
    label: string;
    /** Workspace factor fitted from the data, even when not in use yet (null below 30 forecasts / 5 projects). */
    fitted: string | null;
  };
  thresholds: { minForecasts: number; minProjects: number };
  /**
   * The milestone factor (MATH_SPEC 19.3) the per-milestone forecasts use: the engine default until the workspace has
   * 30 milestone forecasts with outcomes from 5 projects (as in 7.6), then fitted nightly from them.
   */
  milestoneFactor: {
    value: string;
    source: "default" | "workspace";
    /** "default from testing on synthetic data" or "from 34 of your milestone forecasts". */
    label: string;
    /** Sampled milestone forecasts with an outcome (one per milestone per week) and their projects, at the last refresh. */
    forecasts: number;
    projects: number;
  };
}

export const DEFAULT_MILESTONE_LABEL = "default from testing on synthetic data";

/** The records the engine needs, in two queries (calendar, snapshots). */
export async function loadForecastRecords(tx: Tx, workspaceId: string): Promise<ForecastRecord[]> {
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const settings = resolveWorkspaceSettings(ws?.settings ?? {});
  const hol = await tx
    .select({ date: workspaceHolidays.date })
    .from(workspaceHolidays)
    .where(eq(workspaceHolidays.workspaceId, workspaceId))
    .orderBy(asc(workspaceHolidays.date));
  const cal = new Calendar({ working_weekdays: settings.workingWeekdays, holidays: hol.map((h) => h.date) });

  const ml = settings.mlPredictions;
  // Trained dates say when as much work as was open is finished or taken off the list (MATH_SPEC 28.2). That is certain at the
  // first later snapshot with as many tasks done as were on the list, or with none left open (the rest was cancelled or
  // removed). Work taken off while other tasks stay open is not seen before that, so the day can be read late:
  // a kept date may then count as missed. The last finish alone is not enough: the rest may have been cancelled long after it.
  // Dates of the 2.0.0 and 2.1.0 models answered another question and are left out.
  const finish = ml
    ? sql`(select min(q.date) from progress_snapshots q where q.workspace_id = s.workspace_id and q.project_id = s.project_id and q.date > s.date and (q.tasks_done >= s.tasks_total or q.forecast_primary = 'done'))::text`
    : sql`l.finished`;
  const inTime = ml ? sql`true` : sql`s.date <= l.finished::date`;
  const made = ml ? sql`s.details ->> 'prediction' = 'ml' and s.details ->> 'finishModel' in ('pace', 'counts')` : sql`coalesce(s.details ->> 'prediction', 'classic') = 'classic'`;
  const rows = await tx.execute<{ project_id: string; made_on: string; p85_date: string; p85_days_raw: number | null; finished: string }>(sql`
    with latest as (
      select distinct on (ps.project_id) ps.project_id, ps.forecast_primary, ps.details ->> 'finished' as finished
      from progress_snapshots ps
      where ps.workspace_id = ${workspaceId}
      order by ps.project_id, ps.date desc
    )
    select s.project_id, s.date::text as made_on, s.forecast_p85::text as p85_date, s.p85_days_raw, ${finish} as finished
    from progress_snapshots s
    join latest l on l.project_id = s.project_id and l.forecast_primary = 'done' and l.finished is not null
    where s.workspace_id = ${workspaceId} and s.forecast_primary = 'monte_carlo' and s.forecast_p85 is not null
      and ${made}
      and ${inTime}
    order by s.project_id, s.date`);
  return Array.from(rows).map((r) => ({
    project_id: r.project_id,
    made_on: r.made_on,
    p85_date: r.p85_date,
    p85_days_raw: r.p85_days_raw,
    actual_finish: r.finished,
    actual_days: cal.between(dayNum(r.made_on), dayNum(r.finished)),
  }));
}

/**
 * "Our 85% forecasts were right x% of the time across N past forecasts", or the honest
 * not-enough-history state when N < 20 or fewer than 3 projects.
 */
export async function getCalibration(tx: Tx, workspaceId: string): Promise<CalibrationDTO> {
  const records = await loadForecastRecords(tx, workspaceId);
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const ml = resolveWorkspaceSettings(ws?.settings ?? {}).mlPredictions;
  const r = calibration({ forecasts: records, min_forecasts: CALIBRATION_MIN_FORECASTS, min_projects: CALIBRATION_MIN_PROJECTS });
  const [stored] = await tx
    .select({
      factor: workspaceCalibration.factor,
      forecasts: workspaceCalibration.forecasts,
      msFactor: workspaceCalibration.milestoneFactor,
      msForecasts: workspaceCalibration.milestoneForecasts,
      msProjects: workspaceCalibration.milestoneProjects,
    })
    .from(workspaceCalibration)
    .where(eq(workspaceCalibration.workspaceId, workspaceId))
    .limit(1);
  const inUse = stored?.factor ?? null;
  return {
    shown: r.shown,
    text: r.shown && r.text ? (ml ? `On your own finished projects the later date held in ${r.display}% of ${r.forecasts} past forecasts.` : r.text) : ml ? NOT_ENOUGH_HISTORY_TEXT_ML : NOT_ENOUGH_HISTORY_TEXT,
    state: r.shown ? "measured" : "not_enough_history",
    forecasts: r.forecasts,
    hits: r.hits,
    projects: r.projects,
    rate: r.rate,
    display: r.display,
    factor: inUse
      ? { value: inUse, source: "workspace", label: `from ${stored?.forecasts ?? r.forecasts} of your forecasts`, fitted: r.workspace_factor }
      : { value: DEFAULT_CALIBRATION_FACTOR, source: "default", label: "default from backtest", fitted: r.workspace_factor },
    thresholds: { minForecasts: CALIBRATION_MIN_FORECASTS, minProjects: CALIBRATION_MIN_PROJECTS },
    milestoneFactor: stored?.msFactor
      ? { value: stored.msFactor, source: "workspace", label: `from ${stored.msForecasts} of your milestone forecasts`, forecasts: stored.msForecasts, projects: stored.msProjects }
      : { value: DEFAULT_MILESTONE_FACTOR, source: "default", label: DEFAULT_MILESTONE_LABEL, forecasts: stored?.msForecasts ?? 0, projects: stored?.msProjects ?? 0 },
  };
}

/**
 * Recomputes and stores the workspace's calibration (nightly, after the snapshots). The stored
 * factors are what `buildProjectInput` passes to the engine; null keeps the engine defaults
 * (conformal 7.6, milestone 19.3).
 */
export async function refreshWorkspaceCalibration(tx: Tx, workspaceId: string): Promise<CalibrationDTO> {
  const records = await loadForecastRecords(tx, workspaceId);
  const r = calibration({ forecasts: records, min_forecasts: CALIBRATION_MIN_FORECASTS, min_projects: CALIBRATION_MIN_PROJECTS });
  const ms = fitMilestoneFactor(await loadMilestoneRecords(tx, workspaceId));
  const values = {
    forecasts: r.forecasts,
    hits: r.hits,
    projects: r.projects,
    rate: r.rate,
    factor: r.workspace_factor,
    milestoneFactor: ms.factor,
    milestoneForecasts: ms.forecasts,
    milestoneProjects: ms.projects,
    computedAt: new Date(),
  };
  await tx
    .insert(workspaceCalibration)
    .values({ workspaceId, ...values })
    .onConflictDoUpdate({ target: workspaceCalibration.workspaceId, set: values });
  return getCalibration(tx, workspaceId);
}
