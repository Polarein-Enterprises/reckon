import "server-only";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { Calendar, MILESTONE_FACTOR, Rational, SPEC_VERSION, dayNum, sampleForecasts, workspaceFactor, type ForecastRecord, type MilestoneForecastResult, type ProjectInput } from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { milestoneForecasts } from "../../db/schema";
import type { BuiltInput } from "./metrics-input";

/**
 * Milestone forecasts and outcomes for the per-workspace milestone factor (MATH_SPEC 19.3, fitted as in 7.6).
 *
 * The recompute job stores each milestone's P85 (raw and corrected) once per workspace-local day, and fills in the actual
 * finish once every work item of the milestone is done (the latest completion). The nightly calibration samples one
 * forecast per milestone per ISO week (the earliest) and asks the engine for the factor from
 * `actual working days / raw P85 days`; below the engine's minimum (30 forecasts from 5 projects) the engine default holds.
 */

/** Upsert today's forecast row per milestone with open work. Returns the number of rows written. */
export async function recordMilestoneForecasts(tx: Tx, built: BuiltInput, r: MilestoneForecastResult): Promise<number> {
  if (!r.available || !r.calibration_factor || built.asOf !== built.today) return 0;
  const p = built.rows.project;
  const rows = r.milestones
    .filter((m) => m.status === "forecast")
    .map((m) => ({
      workspaceId: p.workspaceId,
      projectId: p.id,
      milestoneId: m.milestone_id,
      madeOn: built.asOf,
      dueDate: m.due_date,
      p85DaysRaw: m.p85_days_raw,
      p85Days: m.p85_days,
      p85Date: m.p85_date,
      factor: r.calibration_factor as string,
      inputHash: built.hash,
      specVersion: SPEC_VERSION,
    }));
  if (rows.length === 0) return 0;
  await tx
    .insert(milestoneForecasts)
    .values(rows)
    .onConflictDoUpdate({
      target: [milestoneForecasts.milestoneId, milestoneForecasts.madeOn],
      set: {
        dueDate: sql`excluded.due_date`,
        p85DaysRaw: sql`excluded.p85_days_raw`,
        p85Days: sql`excluded.p85_days`,
        p85Date: sql`excluded.p85_date`,
        factor: sql`excluded.factor`,
        inputHash: sql`excluded.input_hash`,
        specVersion: sql`excluded.spec_version`,
        updatedAt: sql`now()`,
      },
    });
  return rows.length;
}

/**
 * Per milestone of the input: the last completion date when it has at least one work item and all are done, else null
 * (open, empty or cancelled milestones).
 */
export function milestoneFinishes(input: ProjectInput, cancelled: ReadonlySet<string>): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const m of input.milestones ?? []) out.set(m.id, null);
  const open = new Set<string>();
  const last = new Map<string, string>();
  for (const t of input.tasks ?? []) {
    if ((t.parent_id ?? null) !== null || t.status === "cancelled") continue;
    const mid = t.milestone_id ?? null;
    if (mid === null || !out.has(mid)) continue;
    if (t.status !== "done" || !t.completed_date) open.add(mid);
    else if (!last.has(mid) || (last.get(mid) as string) < t.completed_date) last.set(mid, t.completed_date);
  }
  for (const id of out.keys()) if (!open.has(id) && !cancelled.has(id) && last.has(id)) out.set(id, last.get(id) as string);
  return out;
}

/**
 * Fill in (or clear, after a reopen) the actual finish of the project's stored milestone forecasts. Two queries; the
 * first returns only rows whose stored finish differs.
 */
export async function resolveMilestoneOutcomes(tx: Tx, built: BuiltInput): Promise<number> {
  const p = built.rows.project;
  const cancelled = new Set(built.rows.milestones.filter((m) => m.status === "cancelled").map((m) => m.id));
  const finishes = milestoneFinishes(built.input, cancelled);
  if (finishes.size === 0) return 0;
  const desired = JSON.stringify([...finishes].map(([mid, finish]) => ({ mid, finish })));
  const stale = await tx.execute<{ id: string; made_on: string; finish: string | null }>(sql`
    select mf.id, mf.made_on::text as made_on, d.finish
    from milestone_forecasts mf
    join jsonb_to_recordset(${desired}::jsonb) as d(mid uuid, finish text) on d.mid = mf.milestone_id
    where mf.workspace_id = ${p.workspaceId} and mf.project_id = ${p.id}
      and mf.actual_finish is distinct from d.finish::date`);
  const list = Array.from(stale);
  if (list.length === 0) return 0;
  const cal = new Calendar(built.input.calendar ?? {});
  const updates = list.map((r) => {
    const ok = r.finish !== null && r.finish >= r.made_on;
    return { id: r.id, finish: ok ? r.finish : null, days: ok ? cal.between(dayNum(r.made_on), dayNum(r.finish as string)) : null };
  });
  await tx.execute(sql`
    update milestone_forecasts mf
    set actual_finish = u.finish::date, actual_days = u.days, updated_at = now()
    from jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) as u(id uuid, finish text, days int)
    where mf.workspace_id = ${p.workspaceId} and mf.id = u.id`);
  return updates.length;
}

export interface MilestoneFit {
  /** The factor to use: the engine's fit, raised to 1 when lower (the engine requires at least 1); null = default. */
  factor: string | null;
  /** The engine's fit before raising to 1 (null below 30 forecasts / 5 projects). */
  fitted: string | null;
  /** Sampled forecasts with an outcome and a raw P85 (what the fit counts). */
  forecasts: number;
  projects: number;
}

/** Records with outcomes, one per milestone per ISO week (earliest), with the real project ids. One query. */
export async function loadMilestoneRecords(tx: Tx, workspaceId: string): Promise<ForecastRecord[]> {
  const rows = await tx
    .select({
      projectId: milestoneForecasts.projectId,
      milestoneId: milestoneForecasts.milestoneId,
      madeOn: milestoneForecasts.madeOn,
      p85Date: milestoneForecasts.p85Date,
      p85DaysRaw: milestoneForecasts.p85DaysRaw,
      actualFinish: milestoneForecasts.actualFinish,
      actualDays: milestoneForecasts.actualDays,
    })
    .from(milestoneForecasts)
    .where(and(eq(milestoneForecasts.workspaceId, workspaceId), isNotNull(milestoneForecasts.actualFinish)));
  const project = new Map(rows.map((r) => [r.milestoneId, r.projectId]));
  // Sample per milestone (the engine samples per "project_id"), then restore the project ids for the 5-project rule.
  const kept = sampleForecasts(
    rows.map((r) => ({
      project_id: r.milestoneId,
      made_on: r.madeOn,
      p85_date: r.p85Date,
      p85_days_raw: r.p85DaysRaw,
      actual_finish: r.actualFinish,
      actual_days: r.actualDays,
    })),
  );
  return kept.map((f) => ({ ...f, project_id: project.get(f.project_id) as string }));
}

export function fitMilestoneFactor(records: readonly ForecastRecord[]): MilestoneFit {
  const sel = records.filter((f) => !!f.p85_days_raw && f.actual_days !== null && f.actual_days !== undefined);
  const fitted = workspaceFactor(records);
  const factor = fitted === null ? null : Rational.from(fitted).lt(1) ? "1" : fitted;
  return { factor, fitted, forecasts: sel.length, projects: new Set(sel.map((f) => f.project_id)).size };
}

/** The engine's default milestone factor ("19/10" at spec 1.3.0), read from the engine. */
export const DEFAULT_MILESTONE_FACTOR = MILESTONE_FACTOR.toString();
