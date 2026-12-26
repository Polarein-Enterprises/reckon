/**
 * Serialisable DTOs of the project measures (MATH_SPEC 19-20) on the project page, built by project-measures.ts.
 * No server imports, so client components may import these types.
 */
import type { MeasureStatusDTO } from "./measure-types";

/* ------------------------------------------------------------------ per task (task list) */

/** 19.1, band first: the band is what the list shows; the percentage is for the explanation only. */
export interface TaskDueChanceDTO {
  specSection: "19.1";
  /** estimated | no_due_date | overdue | due_now | not_enough_history | older_than_history (only `estimated` has a band). */
  status: "estimated" | "no_due_date" | "overdue" | "due_now" | "not_enough_history" | "older_than_history";
  /** The engine's band: unlikely (< 3/10), toss_up (< 7/10), likely. */
  band: "unlikely" | "toss_up" | "likely" | null;
  /** "Unlikely", "Possible" or "Likely" (DECISIONS: shown as a band, not a percentage). */
  bandLabel: "Unlikely" | "Possible" | "Likely" | null;
  /** The list line, e.g. "Likely to finish by its due date", "Past its due date", "Due today". */
  text: string;
  /** Explanation only: "about 64%" (never the headline: above 60% the chance is over-confident). */
  chanceText: string | null;
  chanceExact: string | null;
  /** 95% interval of the estimate, whole percents. */
  interval: { lo: string; hi: string; loDisplay: number; hiDisplay: number } | null;
  dueDate: string | null;
  remainingDays: number | null;
  ageDays: number;
  sizeClass: string;
  /** Where the history came from: this project, or the workspace when the project has fewer than 10 finished tasks of the size. */
  source: "project" | "workspace" | "learned" | null;
  completedInSample: number | null;
  openInSample: number | null;
  longerThanAge: number | null;
  /** One or two sentences for "how is this calculated", with the numbers behind it. */
  explanation: string | null;
}

/** 19.2: age against P50 / P85 from the learned duration model (27.2), or the size class's finished tasks. */
export interface TaskAgeingDTO {
  specSection: "19.2";
  band: "below_p50" | "p50_to_p85" | "above_p85" | null;
  /** Flag: open longer than 85% of finished tasks of its size took. */
  ageing: boolean;
  ageDays: number;
  p50Days: number | null;
  p85Days: number | null;
  sizeClass: string;
  source: "project" | "workspace" | "learned" | null;
  /** e.g. "Open 9 working days; 85% of finished M tasks took 8 or fewer." Null without history. */
  text: string | null;
}

export interface TaskSignalsDTO {
  taskId: string;
  /** Null for a task with no due date (the list shows nothing). */
  dueChance: TaskDueChanceDTO | null;
  ageing: TaskAgeingDTO;
}

/* ------------------------------------------------------------------ per milestone */

export interface MilestoneForecastDTO {
  specSection: "19.3";
  /** No dates: "not_started" when nothing in it has started, else "no_forecast"; `reason` is the engine's (MATH_SPEC 28.2.3). */
  status: "forecast" | "no_open_work" | "not_started" | "no_forecast";
  reason: string | null;
  /** The trained model behind the dates; null: no dates, or the simulation of 19.3 with trained predictions off. */
  model: "release" | "any_stage" | "no_history" | null;
  /** Position in the due-date order the simulation works in (1 = first). */
  position: number;
  /** Working days from as-of and the date; null days/date = beyond the 8-year horizon. */
  p50: { days: number | null; date: string | null };
  p85: { days: number | null; date: string | null };
  p95: { days: number | null; date: string | null };
  /** P85 before the milestone factor (audit); null when a trained model gave the dates. */
  p85DaysRaw: number | null;
  unfinishedRuns: number | null;
  /** Working days to the milestone's due date; null without one. */
  targetDays: number | null;
  /** P85 later than the due date (beyond the horizon counts as later); null without a due date. */
  p85AfterDue: boolean | null;
  /** "The P85 date is after the milestone date" or null. No percentage chance is given (DECISIONS). */
  dueText: string | null;
  /** Open effort of this milestone and everything before it in the order, hundredths of a point. */
  remainingC: number;
  cumulativeC: number;
}

export interface MilestoneForecastSummaryDTO {
  specSection: "19.3";
  status: MeasureStatusDTO;
  runs: number | null;
  orderRule: "due_date";
  /** The milestone factor the engine applied ("19/10" by default) and where it came from. */
  factor: { value: string | null; source: "default" | "workspace"; label: string };
  scopeSampling: boolean | null;
  /** Open points in no milestone (simulated after every milestone). */
  unassignedRemainingC: number | null;
  seed: string | null;
  stragglerSeed: string | null;
  /** Why the last milestone can read later than the project forecast. */
  note: string;
  how: string;
}

/* ------------------------------------------------------------------ project level */

export interface PredictabilityDTO {
  specSection: "19.4";
  status: MeasureStatusDTO;
  label: "stable" | "variable" | "erratic" | null;
  /** Coefficient of variation of weekly completed points, two decimals. */
  cvDisplay: string | null;
  cvSquared: string | null;
  meanC: string | null;
  /** Weekly completed points (hundredths), oldest first. */
  weeks: number[];
  windowDays: number;
  weekDays: number;
  thresholds: { stableBelow: string; erraticFrom: string };
  /** e.g. "Weekly throughput is variable (CV 0.58)". Describes the weekly pattern only. */
  text: string | null;
  note: string;
  how: string;
}

export interface ChangePointsDTO {
  specSection: "19.5";
  status: MeasureStatusDTO;
  /** Working days in the throughput window. */
  days: number;
  minSegment: number;
  dispersion: string;
  penalty: number;
  changePoints: { index: number; date: string | null }[];
  segments: { start: number; end: number; startDate: string | null; endDate: string | null; meanItemsPerDay: string }[];
  lastShift: null | {
    index: number;
    date: string | null;
    direction: "drop" | "rise";
    beforeMean: string;
    afterMean: string;
    ratio: string | null;
  };
  /** "Throughput dropped around 2026-11-16", "Throughput rose around …", "No change in pace detected". */
  text: string | null;
  how: string;
}

export interface CriticalPathDTO {
  specSection: "20.3";
  status: MeasureStatusDTO;
  durationSource: "learned" | "size_class" | "project" | "mixed" | null;
  lengthDays: string | null;
  lengthDisplay: number | null;
  finishDate: string | null;
  chain: { taskId: string; title: string }[];
  criticalTaskIds: string[];
  tasks: { taskId: string; durationDays: string; durationSource: "learned" | "size_class" | "project"; earliestStart: string; earliestFinish: string; slackDays: string }[];
  edgesUsed: number;
  edgesIgnored: number;
  text: string | null;
  how: string;
}

export interface ConcentrationDTO {
  specSection: "20.2";
  status: MeasureStatusDTO;
  windowDays: number;
  completedItems: number;
  assignedCu: number;
  unassignedCu: number;
  people: { personId: string; displayName: string; unitsCu: number; share: string }[];
  hhi: string | null;
  hhiDisplay: string | null;
  effectivePeople: string | null;
  effectiveDisplay: string | null;
  busFactor: number | null;
  /** The engine's text, e.g. "Half of the finished work in the last 90 days was done by 2 people". */
  text: string | null;
  how: string;
}

export interface ProjectMeasuresDTO {
  specVersion: string;
  /** The measures cache was used ("cache") or the engine ran in this request ("computed"). */
  source: "cache" | "computed";
  milestoneForecast: MilestoneForecastSummaryDTO;
  ageing: { items: number; taskIds: string[] };
  /** Open started tasks with a due date, by band. */
  dueRisk: { unlikely: number; tossUp: number; likely: number; overdue: number };
  predictability: PredictabilityDTO;
  changePoints: ChangePointsDTO;
  criticalPath: CriticalPathDTO;
  concentration: ConcentrationDTO;
}
