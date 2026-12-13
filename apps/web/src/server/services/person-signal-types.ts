/**
 * Serialisable DTOs of the person-level measures (MATH_SPEC 18), built by person-signals.ts. No server imports, so
 * client components may import these types.
 */
import type { XmrResult } from "@reckon/metrics";
import type { MeasureStatusDTO } from "./measure-types";

export interface ScoreIntervalDTO {
  specSection: "18.1";
  status: MeasureStatusDTO;
  /** Show the range: the headline score is shown (MATH_SPEC 11.1) and the engine produced one. */
  shown: boolean;
  /** "4/5": an 80% range. */
  level: string;
  /** Exact bounds "n/d" and their displays; null unless shown (a withheld score must not leak through its range). */
  lo: string | null;
  hi: string | null;
  loDisplay: number | null;
  hiDisplay: number | null;
  /** The calculated score the range is about (before manual adjustments). */
  scoreDisplay: number | null;
  /** The engine's text, e.g. "69 (likely 61–76)"; null unless shown. */
  text: string | null;
  tasksCounted: number;
  draws: number;
  degenerateDraws: number;
  seed: string | null;
  /** The month's score was changed by hand: the range is about the calculated score, not the adjusted one. */
  adjusted: boolean;
  /** "frozen": recorded when the month was frozen; "live": computed now. */
  source: "live" | "frozen";
  how: string;
}

export interface EstimationBiasDTO {
  specSection: "18.3";
  status: MeasureStatusDTO;
  windowDays: number;
  /** Finished tasks with a typical time for their size, in the window. */
  tasks: number;
  excludedNoTypical: number;
  /** Typical cycle time per size class, exact working days "n/d". */
  typicalCycleDays: Record<string, string>;
  /** factor^2 exactly; the factor is the geometric mean of the two middle ratios (or the middle one). */
  factorSquared: string | null;
  ratioLow: string | null;
  ratioHigh: string | null;
  /** "1.5". */
  factorDisplay: string | null;
  direction: "slower" | "faster" | "typical" | null;
  /** The engine's text, e.g. "Your tasks usually take 1.5× the typical time for their size". */
  text: string | null;
  how: string;
}

export interface FlowEfficiencyDTO {
  specSection: "18.4";
  status: MeasureStatusDTO;
  windowDays: number;
  /** Finished tasks with a status history, in the window. */
  tasks: number;
  excludedNoEvents: number;
  totals: { cycleDays: number; activeDays: number; blockedDays: number; reviewDays: number; otherDays: number };
  efficiency: string | null;
  /** Whole percent. */
  efficiencyDisplay: number | null;
  blockedShare: string | null;
  reviewShare: string | null;
  otherShare: string | null;
  /** The engine's text, e.g. "Worked on 61% of the days tasks were open". */
  text: string | null;
  how: string;
  /** How Reckon's data shapes this measure. */
  caveat: string;
}

export interface ScoreTrendCheckDTO {
  specSection: "18.5";
  status: MeasureStatusDTO;
  /** Frozen months fed to the chart, oldest first (null: no frozen score that month). */
  points: { month: string; value: number | null }[];
  months: number;
  skippedMonths: number;
  verdict: XmrResult["verdict"];
  direction: XmrResult["direction"];
  latestMonth: string | null;
  latest: string | null;
  centre: string | null;
  meanMovingRange: string | null;
  upperLimit: string | null;
  lowerLimit: string | null;
  /** Usual range, clamped to 0..100 and rounded. */
  limitsDisplay: [number, number] | null;
  rule1: boolean;
  rule4: boolean;
  /** The engine's text, e.g. "Within normal variation: the usual range is 52–70". */
  text: string;
  how: string;
}

export interface ThroughputPointDTO {
  period: { start: string; end: string };
  /** Month key for trend points, null for a custom period. */
  month: string | null;
  deliveredUnits: number;
  activeDays: number;
  unitsPerActiveDay: string | null;
  /** One decimal, e.g. "1.9". */
  display: string | null;
  confidence: "low" | "normal";
  /** The engine's text, e.g. "1.9 units per active day". */
  text: string | null;
}

export interface PersonThroughputDTO {
  specSection: "18.6";
  status: MeasureStatusDTO;
  /** Always false: units differ between projects and active days depend on habits (MATH_SPEC 18.6). */
  comparableAcrossPeople: false;
  current: ThroughputPointDTO;
  /** The person's own line, the score trend's months, oldest first. */
  trend: ThroughputPointDTO[];
  how: string;
}

export interface PersonSignalsDTO {
  specVersion: string;
  interval: ScoreIntervalDTO;
  trend: ScoreTrendCheckDTO;
  /** Null when the workspace hides the breakdown from this viewer (these describe the work, not the number). */
  bias: EstimationBiasDTO | null;
  flow: FlowEfficiencyDTO | null;
  throughput: PersonThroughputDTO | null;
}
