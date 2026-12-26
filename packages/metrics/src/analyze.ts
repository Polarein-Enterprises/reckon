/**
 * The full project report (`reckon.report.v1`, MATH_SPEC.md section 14), plus the "How is this calculated?" data and
 * the daily snapshot row.
 */
import { isoDate } from "./calendar";
import { cycleTimeDetail } from "./cycle-time";
import { EWMA_LABEL } from "./forecast/ewma";
import { computeForecast } from "./forecast/select";
import { computeHealth, computeStale } from "./health";
import { planCurve, type PlanCurve } from "./planned";
import { computeProgress } from "./progress";
import { Project, DEFAULT_SETTINGS } from "./project";
import { Rational, fmt2 } from "./rational";
import { computeSchedule } from "./schedule";
import { computeScope, computeThroughput, history, type History } from "./throughput";
import type {
  ForecastPrimary,
  HealthLevel,
  ProgressMethod,
  ProjectInput,
  ProjectReport,
  TaskInput,
} from "./types";

interface Pieces {
  pr: Project;
  pc: PlanCurve;
  h: History;
  ctTaskIds: string[];
  report: ProjectReport;
}

function analyze(input: ProjectInput): Pieces {
  const pr = new Project(input);
  const prog = computeProgress(pr);
  const pc = planCurve(pr);
  const sched = computeSchedule(pr, pc);
  const h = history(pr);
  const thr = computeThroughput(pr, h);
  const ct = cycleTimeDetail(pr, h);
  const scope = computeScope(pr, h);
  const stale = computeStale(pr);
  const fc = computeForecast(pr, h, sched, prog.remaining_c, prog.done_items);
  const health = computeHealth(pr, prog, sched, fc, stale);
  const report: ProjectReport = {
    schema: "reckon.report.v1",
    as_of: pr.asOfIso,
    progress: prog,
    schedule: sched,
    throughput: thr,
    cycle_time: ct.report,
    scope,
    forecast: fc,
    health,
    stale,
  };
  return { pr, pc, h, ctTaskIds: ct.taskIds, report };
}

/** The deterministic report for one project as of `input.as_of`. Matches the Python reference exactly. */
export function analyzeProject(input: ProjectInput): ProjectReport {
  return analyze(input).report;
}

// ------------------------------------------------------------------ explain

export interface ExplainTask {
  task_id: string;
  title?: string;
}

export interface ProjectExplain {
  as_of: string;
  as_of_note: string;
  inputs: {
    tasks: number;
    work_items: number;
    subtasks: number;
    events: number;
    status_updates: number;
    baseline_id: string | null;
    working_weekdays: number[];
    holidays: string[];
  };
  progress: {
    method: ProgressMethod;
    formula: string;
    work_item_ids: string[];
    done_ids: string[];
    /** In-progress items earning partial credit through subtasks. */
    partial_credit: { task_id: string; credit: string; subtasks_done: number; subtasks: number }[];
    unestimated_ids: string[];
    imputed_points_c: number | null;
    cancelled_ids: string[];
    milestone_unassigned_ids: string[];
    notes: string[];
  };
  schedule: {
    available: boolean;
    reason: string | null;
    baseline_id: string | null;
    plannable: { task_id: string; points_c: number; curve: string; planned_by_day: number }[];
    descoped_ids: string[];
    unplannable_ids: string[];
    scope_changed_since_baseline: boolean;
    notes: string[];
  };
  throughput: {
    window_start: string | null;
    window_end: string | null;
    window_days: number;
    completions: { task_id: string; counted_on: string; points_c: number }[];
    additions: { task_id: string; counted_on: string; points_c: number }[];
  };
  cycle_time: { task_ids: string[]; excluded_never_started: number };
  forecast: {
    primary: ForecastPrimary;
    sentence: string;
    monte_carlo: {
      seed: string | null;
      runs: number;
      window_days: number;
      calibration_factor: string;
      calibration_source: "default from backtest" | "project setting";
      scope_sampling: boolean;
    } | null;
  };
  health: {
    level: HealthLevel;
    sentence: string;
    thresholds: { spi_on_track: string; spi_at_risk: string; p85_overrun_at_risk: string; stale_days: number };
    /** Both signals, so the panel can show the one that did not decide too. */
    p85_overrun_days: number | null;
    /** The two days the rule for the trained date reads (9.2), minus the target; null under another rule. */
    p50_overrun_days: number | null;
    p70_overrun_days: number | null;
    spi_t: string | null;
    spi_t_display: string | null;
  };
}

function isoOrNull(d: number | undefined): string | null {
  return d === undefined ? null : isoDate(d);
}

function explainProject(p: Pieces): ProjectExplain {
  const { pr, pc, h, report } = p;
  const prog = report.progress;
  const sched = report.schedule;
  const fc = report.forecast;
  const items = pr.items;
  const ids = (ts: readonly TaskInput[]): string[] => ts.map((t) => t.id);

  const partial: ProjectExplain["progress"]["partial_credit"] = [];
  for (const t of items) {
    if (t.status === "done") continue;
    const kids = pr.children.get(t.id);
    if (!kids || kids.length === 0) continue;
    const done = kids.filter((k) => k.status === "done").length;
    partial.push({ task_id: t.id, credit: pr.credit(t).toString(), subtasks_done: done, subtasks: kids.length });
  }
  const weighted = new Set(pr.milestones.filter((m) => Math.trunc(m.weight ?? 1) > 0).map((m) => m.id));
  const formula: Record<ProgressMethod, string> = {
    effort: "Points of done tasks divided by points of all tasks. In-progress tasks earn credit only through finished subtasks.",
    milestone: "Each milestone's effort-weighted progress, weighted by the milestone's weight.",
    count: "Done tasks divided by all tasks. No partial credit.",
    manual: "The percentage set in the latest check-in.",
  };
  const progNotes: string[] = [];
  if (prog.unestimated_items > 0) {
    progNotes.push(
      prog.imputation === "unit"
        ? "No task has an estimate, so every task counts as 1 point."
        : `${prog.unestimated_items} ${prog.unestimated_items === 1 ? "task has" : "tasks have"} no estimate; each counts as the median, ${fmtPoints(pr.medianC)} points.`,
    );
  }
  if (pr.method === "milestone" && prog.milestone_fallback_to_effort) {
    progNotes.push("No milestone has a weight, so progress is weighted by effort.");
  }
  if (prog.cancelled_items > 0) progNotes.push(`${prog.cancelled_items} cancelled ${prog.cancelled_items === 1 ? "task is" : "tasks are"} left out.`);

  const scheduleNotes: string[] = [];
  const scopeChanged = report.scope.baseline_total_c !== null && report.scope.baseline_total_c !== report.scope.current_total_c;
  if (sched.available) {
    scheduleNotes.push("The planned tick is measured against the baseline scope; the arc is measured against current scope.");
    if (scopeChanged) scheduleNotes.push("Scope has changed since the baseline, so the two can differ.");
    if (sched.spi_display !== null) {
      scheduleNotes.push(`Classic SPI is ${sched.spi_display}. It drifts to 1.00 at the end of every project, so the pace shown uses earned schedule.`);
    }
  }

  const cal = pr.cal;
  const mcAvail = fc.monte_carlo.available ? fc.monte_carlo : null;
  const factorSetting = pr.input.settings?.mc?.calibration_factor;
  const defaultFactor = Rational.from(DEFAULT_SETTINGS.mc.calibration_factor);
  const factorSource =
    factorSetting === undefined || pr.settings.mc.calibration_factor.eq(defaultFactor) ? "default from backtest" : "project setting";

  const hs = pr.settings.health;
  const mcOverrun = report.health.signal === "p85_vs_target" ? (report.health.overrun_days ?? null) : null;

  return {
    as_of: pr.asOfIso,
    as_of_note: `Calculated as of the end of ${pr.asOfIso}.`,
    inputs: {
      tasks: pr.tasks.length,
      work_items: items.length,
      subtasks: pr.tasks.filter((t) => (t.parent_id ?? null) !== null).length,
      events: pr.events.length,
      status_updates: pr.statusUpdates.length,
      baseline_id: pr.baseline?.id ?? null,
      working_weekdays: [...cal.weekdays].sort((a, b) => a - b),
      holidays: [...cal.holidays].sort((a, b) => a - b).map(isoDate),
    },
    progress: {
      method: pr.method,
      formula: formula[pr.method],
      work_item_ids: ids(items),
      done_ids: ids(items.filter((t) => t.status === "done")),
      partial_credit: partial,
      unestimated_ids: ids(items.filter((t) => t.points_c === null || t.points_c === undefined)),
      imputed_points_c: prog.imputed_points_c,
      cancelled_ids: ids(pr.tasks.filter((t) => (t.parent_id ?? null) === null && t.status === "cancelled")),
      milestone_unassigned_ids:
        weighted.size === 0 ? [] : ids(items.filter((t) => !t.milestone_id || !weighted.has(t.milestone_id))),
      notes: progNotes,
    },
    schedule: {
      available: sched.available,
      reason: sched.available ? null : sched.reason,
      baseline_id: pr.baseline?.id ?? null,
      plannable: pc.parts.map((x) => ({ task_id: x.taskId, points_c: x.pointsC, curve: x.curve, planned_by_day: x.kb })),
      descoped_ids: [...pc.descopedIds],
      unplannable_ids: [...pc.unplannableIds],
      scope_changed_since_baseline: scopeChanged,
      notes: scheduleNotes,
    },
    throughput: {
      window_start: report.throughput.window_start,
      window_end: report.throughput.window_end,
      window_days: report.throughput.window_days,
      completions: h.completions.map((c) => ({
        task_id: c.taskId,
        counted_on: isoOrNull(h.days[c.day]) as string,
        points_c: c.pointsC,
      })),
      additions: h.additions.map((c) => ({
        task_id: c.taskId,
        counted_on: isoOrNull(h.days[c.day]) as string,
        points_c: c.pointsC,
      })),
    },
    cycle_time: { task_ids: [...p.ctTaskIds], excluded_never_started: report.cycle_time.excluded_never_started },
    forecast: {
      primary: fc.primary,
      sentence: forecastSentence(report),
      monte_carlo: mcAvail
        ? {
            seed: mcAvail.seed,
            runs: mcAvail.runs,
            window_days: mcAvail.window_days,
            calibration_factor: mcAvail.calibration_factor,
            calibration_source: factorSource,
            scope_sampling: mcAvail.scope_sampling,
          }
        : null,
    },
    health: {
      level: report.health.level,
      sentence: healthSentence(report),
      thresholds: {
        spi_on_track: fmt2(hs.spi_on_track),
        spi_at_risk: fmt2(hs.spi_at_risk),
        p85_overrun_at_risk: hs.p85_overrun_at_risk.toString(),
        stale_days: pr.settings.stale_days,
      },
      p85_overrun_days: mcOverrun,
      p50_overrun_days: report.health.signal === "chance_vs_target" ? (report.health.overrun_days ?? null) : null,
      p70_overrun_days: report.health.overrun_days_70 ?? null,
      spi_t: sched.available ? sched.spi_t : null,
      spi_t_display: sched.available ? sched.spi_t_display : null,
    },
  };
}

/** Hundredths of a point as text, exactly: 250 -> "2.5", 300 -> "3". */
function fmtPoints(c: number): string {
  const sign = c < 0 ? "-" : "";
  const a = Math.abs(c);
  const whole = Math.floor(a / 100);
  const part = a % 100;
  if (part === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(part).padStart(2, "0").replace(/0$/, "")}`;
}

/** 10000 -> "10,000". */
function groupThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Why no finish date is shown (28.2.3). */
export const NO_DATE: Record<string, string> = {
  too_few_tasks: "A finish date needs at least 3 tasks.",
  nothing_started: "No task is finished yet, so there is no pace to go by.",
  nothing_finished: "No task is finished yet, so there is no pace to go by.",
  no_recent_finish: "Nothing was finished in the last 60 working days, so there is no pace to go by.",
  no_finish_dates: "Most finished tasks have no finish date, so there is no pace to go by.",
  added_finished: "Most finished tasks have no finish date or were added already finished, so there is no pace to go by.",
};

function forecastSentence(r: ProjectReport): string {
  const fc = r.forecast;
  switch (fc.primary) {
    case "done":
      return `All tasks are done; the last one finished on ${fc.finished ?? "an unknown date"}.`;
    case "none":
      if (r.progress.items === 0) return "No tasks yet, so there is nothing to forecast.";
      return NO_DATE[(fc.monte_carlo.available ? null : fc.monte_carlo.reason) ?? ""] ?? "Not enough history to forecast yet.";
    case "monte_carlo": {
      const mc = fc.monte_carlo;
      if (!mc.available) return "";
      if (mc.model === "pace" || mc.model === "counts") {
        const rough = mc.model === "counts" ? `Rough estimate, because most finished tasks have no finish date${mc.undated === "added_finished" ? " or were added already finished" : ""}. ` : "";
        const by = [mc.p50_date === null ? "" : `${mc.p50_date} (even chance)`, mc.p85_date === null ? "" : `${mc.p85_date} (17 chances in 20)`].filter((x) => x !== "");
        const when = by.length === 0 ? "takes more than 8 years" : `is finished by ${by.join(" or ")}`;
        return `${rough}At this pace, as much work as is open now ${when}. The last few tasks often take longer.`;
      }
      if (mc.p85_date === null) return "At the current pace the remaining work does not finish within 8 years.";
      if (mc.model === "release")
        return `Simulated ${groupThousands(mc.runs)} times from daily throughput over the last ${mc.window_days} working days, then set to the dates of a model trained on finished releases; 17 chances in 20 of finishing by ${mc.p85_date}.`;
      return `Simulated ${groupThousands(mc.runs)} times from daily throughput over the last ${mc.window_days} working days; 85% of runs finish by ${mc.p85_date}.`;
    }
    case "ev_pace": {
      const ev = fc.ev_pace;
      if (!ev.available) return "";
      if (ev.date === null) return `At ${ev.pace_display ?? "the current"}x the planned pace the remaining work does not finish within 8 years.`;
      return `At ${ev.pace_display ?? "the current"}x the planned pace, done by ${ev.date}.`;
    }
    case "ewma": {
      const ew = fc.ewma;
      if (!ew.available) return "";
      if (ew.days === null) return `${capitalise(EWMA_LABEL)}: at the recent rate the remaining work does not finish within 8 years.`;
      return `${capitalise(EWMA_LABEL)}: about ${ew.days} working days at the recent rate, around ${ew.date}.`;
    }
  }
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function healthSentence(r: ProjectReport): string {
  const h = r.health;
  switch (h.signal) {
    case "no_tasks":
      return "No tasks yet.";
    case "all_done":
      return "All tasks are done.";
    case "p85_vs_target": {
      const o = h.overrun_days ?? 0;
      if (o <= 0) return `The 85% forecast is ${-o} working ${Math.abs(o) === 1 ? "day" : "days"} before the target (${h.target}).`;
      return `The 85% forecast is ${o} working ${o === 1 ? "day" : "days"} past the target (${h.target}).`;
    }
    case "chance_vs_target":
      if (h.target && h.target < r.as_of) return `The target (${h.target}) has passed and work is still open.`;
      if (h.level === "on_track") return `At this pace there are at least 7 chances in 10 that the open work is finished by the target (${h.target}).`;
      if (h.level === "at_risk") return `At this pace there is an even chance or a little better that the open work is finished by the target (${h.target}).`;
      return `At this pace the open work is more likely to be finished after the target (${h.target}) than before it.`;
    case "spi_t": {
      const d = r.schedule.available ? r.schedule.spi_t_display : null;
      return `Moving at ${d ?? "?"}x the planned pace.`;
    }
    case "ewma_vs_target": {
      const o = h.overrun_days ?? 0;
      if (o <= 0) return `The rough estimate is ${-o} working ${Math.abs(o) === 1 ? "day" : "days"} before the target (${h.target}).`;
      return `The rough estimate is ${o} working ${o === 1 ? "day" : "days"} past the target (${h.target}).`;
    }
    case "not_enough_data":
      return "Not enough data to judge health yet.";
  }
}

// ------------------------------------------------------------------ snapshot row (section 14)

export interface SnapshotRow {
  as_of: string;
  progress_bp: number | null;
  done_c: number;
  total_c: number;
  planned_bp: number | null;
  p50_days: number | null;
  p50_date: string | null;
  p85_days: number | null;
  p85_date: string | null;
  p85_days_raw: number | null;
  health_level: HealthLevel;
  forecast_primary: ForecastPrimary;
  calibration_factor: string | null;
}

/** The `progress_snapshots` row for a report. */
export function toSnapshot(r: ProjectReport): SnapshotRow {
  const mc = r.forecast.monte_carlo.available ? r.forecast.monte_carlo : null;
  return {
    as_of: r.as_of,
    progress_bp: r.progress.bp,
    done_c: r.progress.done_c,
    total_c: r.progress.total_c,
    planned_bp: r.schedule.available ? r.schedule.planned_progress_display.bp : null,
    p50_days: mc?.p50_days ?? null,
    p50_date: mc?.p50_date ?? null,
    p85_days: mc?.p85_days ?? null,
    p85_date: mc?.p85_date ?? null,
    p85_days_raw: mc?.p85_days_raw ?? null,
    health_level: r.health.level,
    forecast_primary: r.forecast.primary,
    calibration_factor: mc?.calibration_factor ?? null,
  };
}

// ------------------------------------------------------------------ everything a project page needs

export type ProjectMetrics = ProjectReport & { explain: ProjectExplain; snapshot: SnapshotRow };

/**
 * Everything a project page needs: the `reckon.report.v1` sections, the "How is this calculated?" data (inputs used,
 * which tasks, as of when) and the daily snapshot row.
 */
export function computeProjectMetrics(input: ProjectInput): ProjectMetrics {
  const pieces = analyze(input);
  return { ...pieces.report, explain: explainProject(pieces), snapshot: toSnapshot(pieces.report) };
}
