/**
 * Input and output shapes (MATH_SPEC.md sections 2.2, 11-14). Field names match the golden files exactly.
 * Exact rationals are serialised as `"num/den"` strings (type `Frac`).
 */
import type { CalendarInput, IsoDate } from "./calendar";

/** Exact rational in canonical `"num/den"` form, lowest terms, den > 0. */
export type Frac = string;
/** Rational setting: `"n/d"`, a decimal string, or an integer. */
export type RationalSetting = string | number;
/** ISO UTC instant, e.g. "2026-01-05T09:00:00Z". */
export type Instant = string;

export type TaskStatus = "todo" | "in_progress" | "blocked" | "in_review" | "done" | "cancelled";
export type ProgressMethod = "effort" | "milestone" | "count" | "manual";
export type Size = "XS" | "S" | "M" | "L" | "XL";

// ------------------------------------------------------------------ reckon.project.v1

export interface TaskInput {
  id: string;
  parent_id?: string | null;
  milestone_id?: string | null;
  status: TaskStatus | (string & {});
  points_c?: number | null;
  size?: Size | null;
  created_at?: Instant | null;
  created_date?: IsoDate | null;
  /** FIRST transition into in_progress. */
  started_at?: Instant | null;
  started_date?: IsoDate | null;
  /** LATEST transition into done; null unless status = done. */
  completed_at?: Instant | null;
  completed_date?: IsoDate | null;
  due_date?: IsoDate | null;
  assignees?: string[];
  /** Optional display title; used only in `explain` output. */
  title?: string;
  /** Workspace-defined kind of work (21.1): build, fix, design, write, research, review, operate, support, other. */
  category?: string | null;
  /** Estimate in hundredths of an hour (21.2); used only when no work item has points or a size. */
  estimate_hours_c?: number | null;
  /** Occurrences of one recurring task share this id (21.3); each occurrence is its own item. */
  recurrence_id?: string | null;
  /** Current blocked reason (21.4); history comes from `blocked` / `unblocked` events. */
  blocked_reason?: string | null;
  /** Rubric (25.2), each factor an integer 1-5. A lead-confirmed rating is the prior; any other is bounded (25.3). */
  difficulty?: Difficulty | null;
  /** Who set `difficulty`: only "lead" is unbounded (25.3). */
  difficulty_source?: "ai" | "rule" | "lead" | null;
  /** How much tooling or AI shortens the human effort (25.3); absent = "none". */
  ai_leverage?: "none" | "partial" | "heavy" | null;
  /** Optional entered count of revision rounds; it can only raise the observed count (25.7). */
  revisions?: number | null;
  /** GitHub evidence linked to the task, per person id (25.5). */
  code?: Record<string, CodeStats> | null;
}

export interface Difficulty {
  scope: number;
  novelty: number;
  skill: number;
  iteration: number;
  coordination: number;
  risk: number;
}

/** Per-person GitHub stats; `generated_lines` = added + deleted lines in generated paths, excluded (25.5). */
export interface CodeStats {
  additions?: number;
  deletions?: number;
  generated_lines?: number;
  files?: number;
  commits?: number;
  prs_merged?: number;
}

export type TaskEventType = "status" | "due_date" | "estimate" | "assignee" | "blocked" | "unblocked";

export interface TaskEvent {
  task_id: string;
  type: TaskEventType | (string & {});
  from?: unknown;
  to?: unknown;
  at: Instant;
  date: IsoDate;
  actor_id?: string | null;
  actor_role?: string | null;
}

export interface MilestoneInput {
  id: string;
  name?: string;
  due_date?: IsoDate | null;
  weight?: number;
  status?: string;
  order?: number;
}

export interface StatusUpdateInput {
  date: IsoDate;
  at?: Instant;
  progress_pct?: number | null;
  author_id?: string;
}

export interface BaselineInput {
  id?: string;
  created_date?: IsoDate | null;
  start_date?: IsoDate | null;
  target_date?: IsoDate | null;
  milestones?: { id: string; due_date?: IsoDate | null }[];
  tasks?: { task_id: string; points_c: number; due_date?: IsoDate | null; milestone_id?: string | null }[];
}

export interface McSettings {
  runs?: number;
  window_max?: number;
  horizon?: number;
  min_done_items?: number;
  min_history_days?: number;
  min_history_floor?: number;
  calibration_factor?: RationalSetting;
  scope_mode?: "none" | "recent";
  scope_recent_days?: number;
  /** 27.1 (1.6.0): "learned" (default) maps raw days onto the learned finish-date model when it applies, else the
   * factor; "factor" always uses calibration_factor (7.6) and keeps the size-class ageing sample (19.2). */
  correction?: "learned" | "factor";
  /** Conformal factor for milestone forecasts (section 19.3); default MILESTONE_FACTOR. Read only by milestoneForecast. */
  milestone_factor?: RationalSetting;
}

export interface HealthSettings {
  spi_on_track?: RationalSetting;
  spi_at_risk?: RationalSetting;
  p85_overrun_at_risk?: RationalSetting;
}

export interface ProjectSettings {
  mc?: McSettings;
  health?: HealthSettings;
  ewma_alpha?: RationalSetting;
  stale_days?: number;
}

export interface ProjectInput {
  schema?: "reckon.project.v1";
  as_of: IsoDate;
  project: {
    id: string;
    /** Optional (1.4.0): the project owner, who counts as a lead for scoring (11); read by analysePerson. */
    owner_id?: string | null;
    start_date?: IsoDate | null;
    target_date?: IsoDate | null;
    progress_method?: ProgressMethod;
  };
  calendar?: CalendarInput;
  settings?: ProjectSettings;
  milestones?: MilestoneInput[];
  tasks?: TaskInput[];
  events?: TaskEvent[];
  status_updates?: StatusUpdateInput[];
  baseline?: BaselineInput | null;
  /** Optional (section 20.3): `task_id` cannot finish before `depends_on_task_id` (the task_dependencies table). */
  dependencies?: { task_id: string; depends_on_task_id: string }[];
}

// ------------------------------------------------------------------ reckon.report.v1

export interface ProgressReport {
  method: ProgressMethod;
  value: Frac | null;
  bp: number | null;
  display: number | null;
  text: string;
  by_method: Record<ProgressMethod, Frac | null>;
  done_c: number;
  total_c: number;
  remaining_c: number;
  items: number;
  done_items: number;
  cancelled_items: number;
  unestimated_items: number;
  imputation: "median" | "unit";
  imputed_points_c: number | null;
  milestone_unassigned_items: number;
  milestone_fallback_to_effort: boolean;
  manual_set_date: IsoDate | null;
}

export type ScheduleUnavailableReason = "no_baseline" | "no_start_date" | "zero_planned_value";

export type ScheduleReport =
  | { available: false; reason: ScheduleUnavailableReason }
  | {
      available: true;
      baseline_start: IsoDate;
      bac_c: number;
      planned_duration_days: number;
      planned_finish: IsoDate;
      actual_days: number;
      pv_c: Frac;
      ev_c: Frac;
      planned_progress: Frac;
      planned_progress_display: { bp: number | null; display: number | null; text: string };
      spi: Frac | null;
      spi_display: string | null;
      es_days: Frac;
      spi_t: Frac | null;
      spi_t_display: string | null;
      days_ahead: Frac | null;
      days_ahead_display: number | null;
      days_ahead_text: string | null;
      descoped_baseline_items: number;
      unplannable_baseline_items: number;
    };

export interface ThroughputReport {
  history_days: number;
  window_days: number;
  window_start: IsoDate | null;
  window_end: IsoDate | null;
  done_c: number[];
  done_items: number[];
  added_c: number[];
  window_done_c: number;
  window_done_items: number;
  window_added_c: number;
  mean_daily_c: Frac | null;
  points_per_week_display: string | null;
  items_per_week_display: string | null;
}

export interface CycleTimeReport {
  items: number;
  excluded_never_started: number;
  p50_days: number | null;
  p85_days: number | null;
  values: number[];
}

export interface ScopeReport {
  current_total_c: number;
  baseline_total_c: number | null;
  growth: Frac | null;
  growth_display: number | null;
  added_last_5_days_c: number;
}

export interface Unavailable {
  available: false;
  reason: string | null;
}

export interface MonteCarloResult {
  available: true;
  runs: number;
  seed: string;
  window_days: number;
  scope_mode: "none" | "recent";
  scope_sampling: boolean;
  horizon_days: number;
  calibration_factor: Frac;
  /** 27.1: which correction produced the corrected days. */
  correction: "learned" | "factor";
  /** Why the learned model did not apply (null when it did). */
  correction_note: string | null;
  /** The learned model's P50 / P85 / P95 in working days after as_of (null when it did not apply). */
  learned_days: number[] | null;
  unfinished_runs: number;
  p50_days_raw: number | null;
  p50_days: number | null;
  p50_date: IsoDate | null;
  p85_days_raw: number | null;
  p85_days: number | null;
  p85_date: IsoDate | null;
  p95_days_raw: number | null;
  p95_days: number | null;
  p95_date: IsoDate | null;
  target_days: number | null;
  prob_by_target: { exact: Frac; display: number; text: string } | null;
  /** Sorted `[corrected days, runs]` pairs (finite durations only). */
  histogram: [number, number][];
}

export interface EvPaceResult {
  available: true;
  forecast_duration_days: Frac;
  /** null (with days and date) when the forecast is beyond the horizon (section 7.7). */
  finish_index: number | null;
  days: number | null;
  date: IsoDate | null;
  pace_display: string | null;
}

export interface EwmaResult {
  available: true;
  alpha: Frac;
  rate_c_per_day: Frac;
  /** null (with date) when the estimate is beyond the horizon (section 7.8). */
  days: number | null;
  date: IsoDate | null;
  label: string;
}

export type ForecastPrimary = "monte_carlo" | "ev_pace" | "ewma" | "none" | "done";

export interface ForecastReport {
  primary: ForecastPrimary;
  finished?: IsoDate | null;
  monte_carlo: MonteCarloResult | Unavailable;
  ev_pace: EvPaceResult | Unavailable;
  ewma: EwmaResult | Unavailable;
}

export type HealthLevel = "on_track" | "at_risk" | "off_track" | "done" | "unknown";

export interface HealthReport {
  level: HealthLevel;
  signal: "no_tasks" | "all_done" | "p85_vs_target" | "spi_t" | "ewma_vs_target" | "not_enough_data";
  stale: boolean;
  overrun_days?: number;
  planned_days?: number;
  target?: IsoDate | null;
  spi_t?: Frac;
}

export interface StaleReport {
  last_activity: IsoDate;
  idle_working_days: number;
  stale_after_days: number;
  stale: boolean;
}

export interface ProjectReport {
  schema: "reckon.report.v1";
  as_of: IsoDate;
  progress: ProgressReport;
  schedule: ScheduleReport;
  throughput: ThroughputReport;
  cycle_time: CycleTimeReport;
  scope: ScopeReport;
  forecast: ForecastReport;
  health: HealthReport;
  stale: StaleReport;
}
