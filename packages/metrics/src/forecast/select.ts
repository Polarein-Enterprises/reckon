/**
 * Forecast method selection (MATH_SPEC.md 7.1), workspace conformal factor (7.6) and calibration display (13).
 */
import { dayNum, isoDate, isoWeek } from "../calendar";
import { Project } from "../project";
import { Rational, frac, roundHalfEven } from "../rational";
import type { History } from "../throughput";
import type { ForecastReport, ScheduleReport } from "../types";
import { forecastEvPace } from "./ev-pace";
import { forecastEwma } from "./ewma";
import { forecastMonteCarlo } from "./montecarlo";

/**
 * All three forecasts plus the primary one: the first available of Monte Carlo, earned-value pace and, with prediction
 * "classic" only, EWMA (28.2.3: a single date at the recent rate hides how often it is missed).
 * All items done -> "done"; no work items -> "none".
 */
export function computeForecast(
  pr: Project,
  h: History,
  sched: ScheduleReport,
  remainingC: number,
  doneItems: number,
): ForecastReport {
  if (pr.allDone()) {
    const last = pr.lastCompletion();
    return {
      primary: "done",
      finished: last === null ? null : isoDate(last),
      monte_carlo: { available: false, reason: "done" },
      ev_pace: { available: false, reason: "done" },
      ewma: { available: false, reason: "done" },
    };
  }
  if (pr.items.length === 0) {
    return {
      primary: "none",
      monte_carlo: { available: false, reason: "no_tasks" },
      ev_pace: { available: false, reason: "no_tasks" },
      ewma: { available: false, reason: "no_tasks" },
    };
  }
  const mc = forecastMonteCarlo(pr, h, remainingC, doneItems);
  const ev = forecastEvPace(pr, sched);
  const ew = forecastEwma(pr, h, remainingC);
  const primary = mc.available ? "monte_carlo" : ev.available ? "ev_pace" : ew.available && pr.settings.mc.prediction === "classic" ? "ewma" : "none";
  return { primary, monte_carlo: mc, ev_pace: ev, ewma: ew };
}

// ------------------------------------------------------------------ calibration (section 13)

export interface ForecastRecord {
  project_id: string;
  /** Snapshot date the forecast was made on. */
  made_on: string;
  p85_date: string | null;
  p85_days_raw?: number | null;
  actual_finish: string | null;
  /** Working days from made_on to actual finish (for the workspace factor). */
  actual_days?: number | null;
}

export interface CalibrationInput {
  schema?: "reckon.calibration.v1";
  forecasts: ForecastRecord[];
  min_forecasts?: number;
  min_projects?: number;
  factor_min_forecasts?: number;
  factor_min_projects?: number;
}

export interface CalibrationResult {
  schema: "reckon.calibration_result.v1";
  forecasts: number;
  hits: number;
  projects: number;
  rate: string | null;
  display: number | null;
  shown: boolean;
  text: string | null;
  workspace_factor: string | null;
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One forecast per project per ISO week (the earliest), finished projects only. */
export function sampleForecasts(forecasts: readonly ForecastRecord[]): ForecastRecord[] {
  const sorted = [...forecasts].sort((a, b) => cmpStr(a.project_id, b.project_id) || cmpStr(a.made_on, b.made_on));
  const seen = new Set<string>();
  const kept: ForecastRecord[] = [];
  for (const f of sorted) {
    if (f.actual_finish === null || f.actual_finish === undefined) continue;
    if (f.p85_date === null || f.p85_date === undefined) continue;
    const { year, week } = isoWeek(dayNum(f.made_on));
    const key = JSON.stringify([f.project_id, year, week]);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(f);
  }
  return kept;
}

/** "Our 85% forecasts were right x% of the time across N past forecasts." */
export function calibration(inp: CalibrationInput): CalibrationResult {
  const minN = Math.trunc(inp.min_forecasts ?? 20);
  const minProjects = Math.trunc(inp.min_projects ?? 3);
  const kept = sampleForecasts(inp.forecasts);
  const n = kept.length;
  let hits = 0;
  for (const f of kept) if ((f.actual_finish as string) <= (f.p85_date as string)) hits++;
  const projects = new Set(kept.map((f) => f.project_id)).size;
  const rate = n ? Rational.of(hits, n) : null;
  const shown = n >= minN && projects >= minProjects;
  const pct = rate === null ? null : roundHalfEven(rate.mul(100));
  return {
    schema: "reckon.calibration_result.v1",
    forecasts: n,
    hits,
    projects,
    rate: frac(rate),
    display: pct,
    shown,
    text: shown ? `Our 85% forecasts were right ${pct}% of the time across ${n} past forecasts.` : null,
    workspace_factor: workspaceFactor(kept, inp),
  };
}

/**
 * Split-conformal factor from the workspace's resolved Monte Carlo forecasts (7.6):
 * s_i = actual_days / p85_days_raw; f = s_(ceil((n+1) x 17/20)), clamped to [1/2, 3].
 * Needs >= 30 forecasts from >= 5 projects (configurable); otherwise null (keep the default 9/8).
 */
export function workspaceFactor(
  kept: readonly ForecastRecord[],
  opts: { factor_min_forecasts?: number; factor_min_projects?: number } = {},
): string | null {
  const sel = kept.filter((f) => !!f.p85_days_raw && f.actual_days !== null && f.actual_days !== undefined);
  if (
    sel.length < Math.trunc(opts.factor_min_forecasts ?? 30) ||
    new Set(sel.map((f) => f.project_id)).size < Math.trunc(opts.factor_min_projects ?? 5)
  ) {
    return null;
  }
  const s = sel
    .map((f) => Rational.of(Math.trunc(f.actual_days as number), Math.trunc(f.p85_days_raw as number)))
    .sort((a, b) => a.cmp(b));
  const n = s.length;
  const k = Math.ceil(((n + 1) * 17) / 20); // integer arithmetic, exact
  if (k > n) return null;
  let f = s[k - 1] as Rational;
  if (f.lt(Rational.of(1, 2))) f = Rational.of(1, 2);
  if (f.gt(3)) f = Rational.of(3);
  return f.toString();
}
