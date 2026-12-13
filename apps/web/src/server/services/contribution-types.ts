/**
 * Client-safe DTOs of Slice 13 (MATH_SPEC 25-26): project contribution, the organisation and project boards, a
 * member's own view, and difficulty suggestions. Numbers come from `packages/metrics`; nothing here is computed in the UI.
 * Engine sub-objects (bands, evidence, pace, effort value, assessment, intervals) are passed as the engine shapes them.
 */
import type {
  BoardComponent,
  BoardInterval,
  BoardWeights,
  ContributionPerson,
  ContributionResult,
  DifficultyBand,
  EffortValue,
  TaskAssessment,
} from "@reckon/metrics";

export type { BoardComponent, BoardWeights, DifficultyBand };

export interface PeriodDTO {
  start: string;
  end: string;
}

/** The project's overall progress (the same numbers as the project dial); null when the project has no work. */
export interface ProjectProgressDTO {
  bp: number | null;
  display: number | null;
  text: string;
}

export interface MemberNameDTO {
  personId: string;
  displayName: string;
  isYou: boolean;
}

/** One person's 26.1 row. Members receive only their own. */
export interface ContributionRowDTO {
  personId: string;
  displayName: string;
  isYou: boolean;
  /** Delivered, difficulty-weighted effort in hundredths of a unit (300 = one typical task). */
  earnedCu: number;
  plannedCu: number;
  /** Earned share, exact "n/d", and whole percent (largest remainder: all rows add to 100). Null before any delivery. */
  share: string | null;
  percent: number | null;
  /** Share of the project's planned effort the person carries. */
  expectedShare: string | null;
  expectedPercent: number | null;
  tasksDone: number;
  ratedCu: number;
  unlinkedCodeBonusCu: number;
  byDifficultyBand: Record<DifficultyBand, number>;
  evidence: ContributionPerson["evidence"];
  confidence: ContributionPerson["confidence"];
  pace: ContributionPerson["pace"];
}

export interface ProjectContributionDTO {
  projectId: string;
  projectName: string;
  asOf: string;
  specVersion: string;
  /** "all": founders and this project's leads; "own": everyone else (rows holds at most their own row). */
  access: "all" | "own";
  progress: ProjectProgressDTO | null;
  /** False with reason "no_delivered_work" until something is delivered (expected shares still shown). */
  available: boolean;
  reason: ContributionResult["reason"];
  totals: ContributionResult["totals"];
  /** Everyone with work or code on the project, names only. */
  members: MemberNameDTO[];
  rows: ContributionRowDTO[];
  /** Done tasks that start earning after 24 hours (MATH_SPEC 10.3). */
  waitingCount: number;
}

/** One of the caller's delivered tasks: its effort value (25.6) and assessment (25.7). */
export interface TaskAssessmentDTO {
  taskId: string;
  title: string;
  shared: boolean;
  effortCu: number;
  band: DifficultyBand;
  effort: EffortValue;
  assessment: TaskAssessment;
}

/** The caller's own row of the organisation board (26.4), with output and efficiency per available day. */
export interface StandingRowDTO {
  /** Null while the board is hidden (fewer than 5 eligible people) or the person is not eligible. */
  rank: number | null;
  scoreDisplay: number | null;
  interval: BoardInterval;
  components: Record<BoardComponent, string | null>;
  componentValues: Record<BoardComponent, string | null>;
  normalisedBy: "role_family" | "org" | null;
  roleFamily: string | null;
  roleFamilySource: "set" | "categories" | null;
  eligible: boolean;
  reason: "too_few_tasks" | "too_few_available_days" | null;
  tasksCounted: number;
  availableDays: number;
  deliveredCu: number;
  helpGiven: number;
  outputDisplay: string | null;
  efficiencyDisplay: string | null;
}

export interface StandingDTO {
  period: PeriodDTO;
  asOf: string;
  visible: boolean;
  eligible: number;
  /** Null when the caller has no person in this workspace. */
  row: StandingRowDTO | null;
}

export interface MyContributionDTO {
  projectId: string;
  projectName: string;
  asOf: string;
  specVersion: string;
  progress: ProjectProgressDTO | null;
  totals: ContributionResult["totals"];
  /** Null when the caller has no person or no work on the project. */
  row: ContributionRowDTO | null;
  tasks: TaskAssessmentDTO[];
  /** Own score, output and efficiency this month across every project; null for guests. */
  standing: StandingDTO | null;
}

export interface BoardRowDTO extends StandingRowDTO {
  personId: string;
  displayName: string;
  isYou: boolean;
  group: string | null;
}

export interface BoardGroupDTO {
  key: string;
  normalisedBy: "role_family" | "org";
  roleFamily: string | null;
  size: number;
}

/** Organisation board (founders) or project board (founders and the project's leads). */
export interface BoardDTO {
  period: PeriodDTO;
  asOf: string;
  specVersion: string;
  projectId: string | null;
  visible: boolean;
  eligible: number;
  weights: BoardWeights;
  periodElapsed: string;
  groups: BoardGroupDTO[];
  rows: BoardRowDTO[];
  /** The dashboard line: people with a shown score and the median of those scores (half to even); null when none. */
  summary: { ranked: number; medianScore: number | null };
}

export type DifficultyFactorKey = "scope" | "novelty" | "skill" | "iteration" | "coordination" | "risk";

export interface DifficultySuggestionDTO {
  taskId: string;
  projectId: string;
  difficulty: Record<DifficultyFactorKey, number>;
  aiLeverage: "none" | "partial" | "heavy";
  /** "ai" (Claude) or "rule" (fallback). A suggestion is never stored as "lead". */
  source: "ai" | "rule";
  reasons: Record<DifficultyFactorKey, string>;
  confidence: "low" | "medium" | "high";
  /** False when the task already has a lead-confirmed rating (the suggestion is shown, not saved). */
  stored: boolean;
  fallbackReason: string | null;
}

export interface ProjectSuggestionsDTO {
  projectId: string;
  suggested: number;
  ai: number;
  rule: number;
  skippedForCost: number;
  results: DifficultySuggestionDTO[];
}

export interface TaskDifficultyDTO {
  taskId: string;
  projectId: string;
  difficulty: Record<DifficultyFactorKey, number> | null;
  aiLeverage: "none" | "partial" | "heavy" | null;
  source: "ai" | "rule" | "lead" | null;
  /** DR1: why each factor got its level (stored with the suggestion; a lead change drops the reason of a changed factor). */
  reasons: Partial<Record<DifficultyFactorKey, string>> | null;
  setByUserId: string | null;
  setAt: string | null;
}
