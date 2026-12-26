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
  /** Variables an AI step read from the task's source, as known on the START day (27.2.5). Leave out what the source does
   * not say. A value the engine computes itself always wins; every value not used is listed with a reason. */
  ai_inputs?: AiInputs | null;
}

/**
 * 27.2.5: the 46 variables of the masked duration model, names and units as in ml/r7/ai_fill.py SCHEMA. All optional;
 * null or absent = not known. Values must be finite and inside the fitted range (masked.json lo / hi); counts, flags
 * and codes must be whole numbers; at most one type_* is 1.
 */
export interface AiInputs {
  /** ln(1 + story points) */
  log_points?: number | null;
  /** 1 if the team gave points, else 0 */
  has_points?: number | null;
  /** 1 lowest .. 5 blocker (Jira scale) */
  prio?: number | null;
  /** count of labels/tags */
  n_labels?: number | null;
  /** count of components/modules */
  n_components?: number | null;
  /** ln(1 + estimate hours) */
  log_est_h?: number | null;
  /** 1 if an hours estimate exists */
  has_est?: number | null;
  /** count of 'blocks'/'depends on' links */
  n_deps?: number | null;
  /** 1 if blocked at start */
  blocked?: number | null;
  /** issue type one-hot */
  type_bug?: number | null;
  /** issue type one-hot */
  type_story?: number | null;
  /** issue type one-hot */
  type_task?: number | null;
  /** issue type one-hot */
  type_improvement?: number | null;
  /** issue type one-hot */
  type_feature?: number | null;
  /** issue type one-hot */
  type_epic?: number | null;
  /** issue type one-hot */
  type_other?: number | null;
  /** title length in WORDS */
  title_len?: number | null;
  /** ln(1 + description characters) */
  log_desc_len?: number | null;
  /** 1 if acceptance criteria / UAT written before start */
  has_acceptance?: number | null;
  /** comments before the start day */
  n_comments_t0?: number | null;
  /** ln(1 + assignee's open tasks on the start day) */
  log_wip?: number | null;
  /** assignee's shrunk mean ln(days) minus team pace */
  person_pace?: number | null;
  /** ln(1 + assignee's finished tasks) */
  person_n?: number | null;
  /** project's shrunk mean ln(days) (prior ln 5) */
  team_pace?: number | null;
  /** 1 if the project's workflow uses a review status (the training definition) */
  has_reviewer?: number | null;
  /** 1 if the assignee wrote the task */
  assignee_is_reporter?: number | null;
  /** ln(1 + working days created -> start) */
  log_wait?: number | null;
  /** ln(1 + working days created -> first assignee) */
  log_assign_lag?: number | null;
  /** 1 if a due date was set before start */
  has_due?: number | null;
  /** working days start -> due (0 if none) */
  due_slack?: number | null;
  /** ln(project finishes last 10 wd / per-10-wd rate of the 30 before) */
  thr_regime?: number | null;
  /** ln(1 + tasks created per week, last 4 weeks) */
  scope_week?: number | null;
  /** ln(1 + project's open tasks) */
  log_open?: number | null;
  /** ln(1 + working days since the project's first task) */
  log_age?: number | null;
  /** start weekday, 0 = Monday */
  dow?: number | null;
  /** assignee's pace on this type minus team pace on it */
  person_type_pace?: number | null;
  /** team pace on this type minus team pace */
  team_type_pace?: number | null;
  /** team pace at this priority minus team pace */
  team_prio_pace?: number | null;
  /** assignee's last-60-days pace minus team pace */
  person_recent_pace?: number | null;
  /** ln(1 + working days since the assignee's first task here) */
  person_tenure?: number | null;
  /** ln(1 + working days since the assignee's last finish) */
  person_idle?: number | null;
  /** ln(1 + people seen in the project) */
  team_people?: number | null;
  /** ln(1 + project's tasks in progress) */
  ws_wip?: number | null;
  /** 1 if a release/version was set before start */
  has_fixversion?: number | null;
  /** sin(2 pi month / 12) of the start */
  month_sin?: number | null;
  /** cos(2 pi month / 12) of the start */
  month_cos?: number | null;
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
  /** 28 (2.0.0): "ml" (default) lets the trained models answer every prediction they were tested for; "classic" keeps
   * 1.9.0: trained models for ageing and the main finish forecast only. `correction: "factor"` implies "classic". */
  prediction?: "ml" | "classic";
  /** 27.2.5-6: what answers for a task whose `ai_inputs` fill a variable the engine lacks. "blend" (default with "ml"):
   * half the 18-input, half the 46-variable model; "masked": the 46-variable model alone; "standard" (default with
   * "classic"): neither, supplied values are ignored. */
  duration_model?: "standard" | "masked" | "blend";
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
  /** 28.2: the trained model behind the dates: "pace", or "counts" when most finished items have no known finish day (a rough
   * estimate). They say when as much work as is open now is finished, not when exactly these items are. The runs are then read off the model's own quantiles, not simulated. With prediction
   * "classic": "release" (27.1) or null. */
  model: "release" | "pace" | "counts" | null;
  /** Why the learned model did not apply (null when it did). */
  correction_note: string | null;
  /** The learned model's P50 / P85 / P95 in working days after as_of (null when it did not apply). */
  learned_days: number[] | null;
  /** 28.2.4: the project is larger or faster than any the model was fitted on; its inputs were held at that limit. */
  beyond_training: boolean;
  unfinished_runs: number;
  p50_days_raw: number | null;
  p50_days: number | null;
  p50_date: IsoDate | null;
  /** 28.2: 7 chances in 10, the day the health rule reads (9.2); null with prediction "classic". */
  p70_days: number | null;
  /** Model "counts": why most finishes give no pace: no finish date, or (some) added already finished (28.2.1). */
  undated: "no_finish_dates" | "added_finished" | null;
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
  signal: "no_tasks" | "all_done" | "p85_vs_target" | "chance_vs_target" | "spi_t" | "ewma_vs_target" | "not_enough_data";
  stale: boolean;
  /** "chance_vs_target": the even-chance day minus the target. */
  overrun_days?: number;
  /** "chance_vs_target": the 7-in-10 day minus the target. */
  overrun_days_70?: number;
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
