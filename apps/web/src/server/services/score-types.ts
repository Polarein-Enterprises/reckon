/** Serialisable score shapes. No server imports, so client components may import these types. */
import type { ScoreIntervalResult } from "@reckon/metrics";

export type ComponentKey = "delivery" | "reliability" | "estimate_accuracy" | "quality" | "collaboration";

export const COMPONENT_LABELS: Record<ComponentKey, string> = {
  delivery: "Delivery",
  reliability: "Reliability",
  estimate_accuracy: "Estimate accuracy",
  quality: "Quality",
  collaboration: "Collaboration",
};

export interface ComponentDTO {
  key: ComponentKey;
  label: string;
  /** 0-100, or null when nothing in the period feeds it. */
  value: number | null;
  /** Percent weight from workspace settings. */
  weight: number;
  /** Points this component adds to the score (weights renormalised over the components that have a value). */
  contribution: number | null;
}

export type TaskOutcome = "on_time" | "delivered" | "finished_after_due" | "not_finished_by_due" | "waiting_24h" | "open";

export interface ScoreTaskDTO {
  taskId: string;
  title: string;
  projectId: string;
  projectName: string;
  /** Effort units (this person's share). */
  units: number;
  delivered: boolean;
  due: string | null;
  completed: string | null;
  outcome: TaskOutcome;
  /** Plain-words reason for late tasks. */
  lateReason: string | null;
  reopened: boolean;
  dueMovedByLead: { from: string | null; to: string | null } | null;
}

export interface ProjectBreakdownDTO {
  projectId: string;
  projectName: string;
  tasks: number;
  units: number;
  deliveredUnits: number;
  lateTasks: number;
}

export interface AdjustmentDTO {
  id: string;
  delta: number;
  reason: string;
  createdAt: string;
}

export interface ScoreCore {
  schema: "reckon.score_core.v1";
  period: { start: string; end: string };
  asOf: string;
  asOfAt: string;
  /** Final score after manual adjustments, rounded half-even; null when there are no counted tasks. */
  score: number | null;
  /** The engine's score before adjustments, rounded half-even. */
  scoreBeforeAdjustments: number | null;
  components: ComponentDTO[];
  tasksCounted: number;
  confidence: "low" | "normal";
  /** Effort units (centiunits / 100). */
  units: { assigned: number; delivered: number; due: number; onTime: number };
  tasks: ScoreTaskDTO[];
  lateTasks: ScoreTaskDTO[];
  waitingTasks: ScoreTaskDTO[];
  byProject: ProjectBreakdownDTO[];
  collaboration: { reviews: number; blockersCleared: number; checkinsExpected: number; checkinsOnTime: number };
  reopenedDelivered: number;
  deliveredTasks: number;
  dueTasks: number;
  adjustments: AdjustmentDTO[];
  /**
   * The engine's 80% interval (MATH_SPEC 18.1), recorded when a month is frozen so the frozen score keeps its own
   * range. Absent on entries frozen before 1.3.0 and on live cores (the live range is computed on read).
   */
  interval?: ScoreIntervalResult;
}

export interface TrendPoint {
  month: string;
  score: number | null;
  tasksCounted: number;
  confidence: "low" | "normal";
  unitsDelivered: number;
  unitsAssigned: number;
  frozen: boolean;
}

export interface Mover {
  component: ComponentKey;
  label: string;
  delta: number;
  direction: "up" | "down";
  /** One plain line, e.g. "Reliability fell 12 points: 2 of 5 tasks due were finished late or not finished." */
  text: string;
}

export interface MyScoreDTO extends ScoreCore {
  person: { id: string; displayName: string } | null;
  confidenceNote: string | null;
  frozen: boolean;
  /** Workspace setting "people see their own breakdown" is off for this viewer. */
  breakdownHidden: boolean;
  trend: TrendPoint[];
  movers: Mover[];
  previousPeriod: { start: string; end: string; score: number | null };
  currentMonth: string;
  timezone: string;
  retentionMonths: number;
}

export interface WorkspaceScoreRow {
  personId: string;
  displayName: string;
  score: number | null;
  components: ComponentDTO[];
  tasksCounted: number;
  confidence: "low" | "normal";
}

export interface LeaderboardEntry {
  personId: string;
  score: number;
  percentile: number;
  rank: number;
  band: "top_10" | "top_25" | "top_50" | "bottom_50";
}

export interface LeaderboardMethodDTO {
  /** MATH_SPEC version the board was frozen under; null = before 1.3.0 (no shrinkage), shown as stored. */
  specVersion: string | null;
  /** Per rate component (MATH_SPEC 12.1): the engine's shrinkage summary; null for boards frozen before 1.3.0. */
  shrinkage:
    | {
        component: "delivery" | "reliability" | "quality";
        label: string;
        applied: boolean;
        /** "disabled" | "no_values" | "rates_missing" when not applied. */
        reason: string | null;
        /** Pooled team rate "n/d" (0..1). */
        teamRate: string | null;
        /** Prior strength in effort units "n/d". */
        priorUnits: string | null;
        rule: string | null;
        people: number;
      }[]
    | null;
  /** One plain sentence for "how is this calculated". */
  text: string;
}

export interface LeaderboardDTO {
  month: string;
  available: boolean;
  visible: boolean;
  frozenAt: string | null;
  eligible: number;
  rows: (LeaderboardEntry & { displayName: string; isYou: boolean })[];
  you: { ranked: boolean; message: string | null };
  /** How the stored board was ranked; null when there is no board. */
  method: LeaderboardMethodDTO | null;
}
