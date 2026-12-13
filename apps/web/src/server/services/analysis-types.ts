/**
 * Serialisable DTOs of the work analysis (MATH_SPEC 21-23, `analysePerson`, `analyseTeam`, project flow). No server
 * imports, so client components may import these types.
 *
 * Every measure is self-describing: whether it has a value, why not (code and plain words), the engine's display text
 * with ids replaced by names, how it is calculated, the spec section, and the engine's result unchanged (`result`, for
 * charts and drill-downs; ids in it resolve through `names`).
 */

export interface AnalysisMeasureDTO<R = unknown> {
  /** Engine key, e.g. "time_in_status". */
  key: string;
  /** Short title, sentence case. */
  label: string;
  /** MATH_SPEC section that defines it, e.g. "22.1". */
  specSection: string;
  available: boolean;
  /** Engine reason code when not available (minimum-data rule); null when available. */
  reason: string | null;
  /** The reason in plain words; null when available. */
  reasonText: string | null;
  /** Display text with ids replaced by names; null when not available. */
  text: string | null;
  /** How the number is calculated, in plain words (MATH_SPEC 24.4: every measure can be opened). */
  how: string;
  /** Engine output, unchanged. */
  result: R;
}

/** Id -> display name for everything the results mention. */
export interface AnalysisNamesDTO {
  projects: Record<string, string>;
  /** Category id -> name; "uncategorised" -> "Uncategorised". */
  categories: Record<string, string>;
  people: Record<string, string>;
}

export interface AnalysisCacheDTO {
  /** sha256 of the engine input (spec and engine versions included). */
  key: string;
  /** Served from the in-process cache. */
  hit: boolean;
}

export type PersonMeasureKey =
  | "score"
  | "score_interval"
  | "load"
  | "estimation_bias"
  | "flow_efficiency"
  | "control_chart"
  | "throughput_per_active_day"
  | "effort_basis"
  | "time_in_status"
  | "wait_times"
  | "focus"
  | "commitment"
  | "effort_mix"
  | "collaboration";

export const PERSON_MEASURE_ORDER: readonly PersonMeasureKey[] = [
  "score",
  "score_interval",
  "control_chart",
  "load",
  "throughput_per_active_day",
  "estimation_bias",
  "flow_efficiency",
  "time_in_status",
  "wait_times",
  "focus",
  "commitment",
  "effort_mix",
  "effort_basis",
  "collaboration",
];

export interface PersonAnalysisDTO {
  person: { id: string; displayName: string; isSelf: boolean };
  /** The score period (MATH_SPEC 11); `asOf` is its last day when closed, else today. */
  period: { start: string; end: string };
  asOf: string;
  /** Window of sections 18.3-18.4 and 22-23, in calendar days, ending on `asOf`. */
  windowDays: number;
  /** Part of the contract (MATH_SPEC 23.3, 24): never show side by side with another person's. */
  comparableAcrossPeople: false;
  /** Measures in display order. */
  order: PersonMeasureKey[];
  measures: Record<PersonMeasureKey, AnalysisMeasureDTO>;
  /** Projects read (the person's work in them), and those whose open work counts toward load. */
  projectIds: string[];
  loadProjectIds: string[];
  names: AnalysisNamesDTO;
  specVersion: string;
  cache: AnalysisCacheDTO;
}

export type TeamMeasureKey =
  | "time_in_status"
  | "bottleneck"
  | "wait_times"
  | "commitment"
  | "effort_mix"
  | "collaboration"
  | "workload_balance"
  | "bus_factor"
  | "data_quality";

export const TEAM_MEASURE_ORDER: readonly TeamMeasureKey[] = [
  "bottleneck",
  "time_in_status",
  "wait_times",
  "commitment",
  "effort_mix",
  "workload_balance",
  "bus_factor",
  "collaboration",
  "data_quality",
];

export interface TeamAnalysisDTO {
  /** What the team is: every project the caller may analyse, or the projects one lead leads, or a chosen set. */
  scope: { kind: "workspace" | "lead" | "projects"; leadUserId: string | null; label: string };
  period: { start: string; end: string };
  asOf: string;
  windowDays: number;
  projectIds: string[];
  /** The team: everyone assigned to a task in those projects (or named in the filter). */
  personIds: string[];
  order: TeamMeasureKey[];
  /**
   * Team figures are totals for the team as a unit (MATH_SPEC 23.4); per-person rows inside results (load, help) are
   * inputs to those totals and are not for a per-person table of output (24.3).
   */
  measures: Record<TeamMeasureKey, AnalysisMeasureDTO>;
  names: AnalysisNamesDTO;
  specVersion: string;
  cache: AnalysisCacheDTO | null;
}

export type ProjectFlowMeasureKey = "time_in_status" | "bottleneck" | "cumulative_flow" | "littles_law" | "wait_times";

export const PROJECT_FLOW_ORDER: readonly ProjectFlowMeasureKey[] = ["bottleneck", "time_in_status", "cumulative_flow", "wait_times", "littles_law"];

export interface ProjectFlowDTO {
  projectId: string;
  projectName: string;
  asOf: string;
  windowDays: number;
  order: ProjectFlowMeasureKey[];
  measures: Record<ProjectFlowMeasureKey, AnalysisMeasureDTO>;
  names: AnalysisNamesDTO;
  specVersion: string;
  cache: AnalysisCacheDTO;
}
