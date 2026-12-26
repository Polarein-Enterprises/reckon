/**
 * @reckon/metrics: Reckon's calculation engine. Pure, framework-free TypeScript implementing MATH_SPEC.md (version
 * SPEC_VERSION). Every exported function matches the Python reference in math-ref/ (golden tests in test/golden).
 */
export const METRICS_VERSION = "1.0.0";
/**
 * The MATH_SPEC.md version this engine implements. Must equal the spec's header, math-ref/make_golden.py
 * SPEC_VERSION and every golden file's `spec_version` (golden.test.ts checks the last). It is part of the
 * project-metrics cache key (apps/web metrics-input.ts `inputHash`), so a bump recomputes every cached result.
 */
export const SPEC_VERSION = "2.2.1";

// Report and page data
export { analyzeProject, computeProjectMetrics, NO_DATE, toSnapshot } from "./analyze";
export type { ProjectMetrics, ProjectExplain, SnapshotRow } from "./analyze";

// Numbers and display rules (section 1)
export {
  Rational,
  R,
  frac,
  percentDisplay,
  probabilityDisplay,
  fmt1,
  fmt2,
  roundHalfEven,
  daysText,
  medianHalfEven,
  medianExact,
  quantileType1,
  isqrt,
  sqrtFloor,
  chanceDisplay,
  SQRT_DIGITS,
} from "./rational";
export type { RationalLike, PercentDisplay, ProbabilityDisplay } from "./rational";

// Calendar (section 2.1)
export { Calendar, dayNum, isoDate, isoWeekday, isoWeek, addCalendarDays } from "./calendar";
export type { CalendarInput, IsoDate, DayNum } from "./calendar";

// PRNG (section 2.3)
export { cyrb128, Sfc32, mcSeed, utf8 } from "./rng";

// Parsed project and sections 3-9
export { Project, resolveSettings, DEFAULT_SETTINGS } from "./project";
export type { ResolvedSettings } from "./project";
export { computeProgress, progressEffort, progressCount, progressMilestone, progressManual } from "./progress";
export { planCurve } from "./planned";
export type { PlanCurve, PlanPart } from "./planned";
export { computeSchedule, earnedSchedule, earnedValue, actualTime } from "./schedule";
export { history, computeThroughput, computeScope } from "./throughput";
export type { History } from "./throughput";
export { computeCycleTime, cycleTimeDays, P50, P85, P95 } from "./cycle-time";
export { simulate, correctDurations, forecastMonteCarlo, mcEligibility, BEYOND_HORIZON } from "./forecast/montecarlo";
export type { SimulateParams } from "./forecast/montecarlo";
export { forecastEwma, ewmaRate, EWMA_LABEL } from "./forecast/ewma";
export { forecastEvPace } from "./forecast/ev-pace";
export { computeForecast, calibration, sampleForecasts, workspaceFactor } from "./forecast/select";
export type { CalibrationInput, CalibrationResult, ForecastRecord } from "./forecast/select";
export { handleWorkerRequest } from "./forecast/worker-handler";
export type { WorkerRequest, WorkerResponse } from "./forecast/worker-handler";
export { computeHealth, computeStale, classifyChance, classifyOverrun, classifySpiT, lastActivity } from "./health";

// Scoring (sections 10-12)
export {
  effortUnits,
  sizeClass,
  earnsNow,
  effectiveDue,
  shareOf,
  wasReopened,
  categoryOf,
  SIZE_POINTS_C,
  UNIT_CAP_CU,
  CATEGORY_MIN_SIZED,
} from "./effort";
export type { EffortProjectInput, EffortUnitsResult, CategoryScale } from "./effort";
export {
  scorePerson,
  scoreDetail,
  typicalCycleDays,
  collaborationScore,
  weightedScore,
  COMPONENTS,
  DEFAULT_WEIGHTS,
  LEAD_ROLES,
  THIN_DATA_TASKS,
} from "./score";
export type { ScoreInput, ScoreResult, ScoreDetail, ScoreRowFlags, Component, Weights, InFlightRow, ScoreHeadline } from "./score";
export { midRankPercentile, band } from "./percentile";
export { leaderboard, betaBinomialPrior, RATE_COMPONENTS, SHRINK_MIN_PEOPLE, PRIOR_FLOOR_UNITS } from "./leaderboard";
export type {
  LeaderboardInput,
  LeaderboardResult,
  LeaderboardRow,
  RateComponent,
  UnitRate,
  PriorRule,
  ShrinkageInfo,
} from "./leaderboard";

// Person-level signals (section 18)
export {
  scoreInterval,
  estimationBias,
  flowEfficiency,
  scoreControlChart,
  personThroughput,
  CI_DRAWS,
  XMR_MIN_MONTHS,
  MIN_TASKS as PERSON_MIN_TASKS,
  WINDOW_DAYS as PERSON_WINDOW_DAYS,
} from "./person";
export type {
  ScoreIntervalInput,
  ScoreIntervalResult,
  PersonTasksInput,
  BiasRow,
  BiasResult,
  FlowRow,
  FlowResult,
  XmrInput,
  XmrResult,
  PersonThroughputResult,
} from "./person";

export { predictedDone, type PredictedDone } from "./predicted";

// Task and milestone forecasting (section 19)
export {
  taskChance,
  ageingWip,
  milestoneForecast,
  milestoneOrder,
  simulateMilestones,
  throughputPredictability,
  classSamples,
  kmConditional,
  PRED_STABLE,
  PRED_ERRATIC,
  PRED_MIN_WEEKS,
  MILESTONE_FACTOR,
  CHANCE_BANDS,
  KM_MIN_COMPLETED,
  KM_MIN_LONGER,
  AGEING_MIN_COMPLETED,
  TRACK_WINDOW,
  TRACK_MIN,
  trackRecord,
} from "./tasks";
export type {
  TaskRiskInput,
  TaskChanceStatus,
  TaskChanceRow,
  TaskChanceResult,
  AgeingRow,
  AgeingResult,
  TrackRecord,
  MilestoneForecastRow,
  MilestoneForecastResult,
  PredictabilityResult,
} from "./tasks";
export {
  changePoints,
  detectChangePoints,
  detectThroughputShift,
  estimateDispersion,
  dispersionExact,
  lnDet,
  naiveDropRule,
  segmentsFrom,
  PENALTY_FACTOR,
  MIN_SEGMENT,
} from "./changepoint";
export type {
  ChangePointInput,
  ChangePointResult,
  ChangePointOptions,
  Segment,
  ThroughputShift,
  ThroughputSignal,
} from "./changepoint";

// Team distribution (section 20)
export { workloadBalance, workConcentration, criticalPath, GINI_MIN_PEOPLE, CONC_WINDOW_DAYS, CONC_MIN_ITEMS, CP_MIN_SAMPLES } from "./team";
export type {
  WorkloadBalanceInput,
  WorkloadBalanceResult,
  ConcentrationInput,
  ConcentrationResult,
  DependencyInput,
  CriticalPathTask,
  CriticalPathResult,
} from "./team";

// Any kind of work, flow, people and teams (sections 21-23)
export {
  timeInStatus,
  cumulativeFlow,
  littlesLaw,
  waitTimes,
  focus,
  commitment,
  effortMix,
  collaborationNetwork,
  largestRemainder,
  readyDate,
  TaskHistory,
  normStatus,
  TIS_BANDS,
  CFD_BANDS,
  FLOW_MIN_ITEMS,
  LITTLE_LOW,
  LITTLE_HIGH,
  UNCATEGORISED,
} from "./work";
export type {
  WorkTasksInput,
  WorkProjectInput,
  TeamInput,
  TisBand,
  CfdBand,
  TimeInStatusRow,
  TimeInStatusResult,
  CfdResult,
  LittlesLawResult,
  WaitQuantiles,
  WaitTimesResult,
  MixResult,
  FocusResult,
  CommitmentWeek,
  CommitmentResult,
  MixRow,
  EffortMixResult,
  CollaborationEdge,
  CollaborationPerson,
  CollaborationResult,
} from "./work";
export { analysePerson, analyseTeam, effortBasis } from "./profile";
export type {
  Measure,
  PersonAnalysisInput,
  PersonAnalysisResult,
  TeamAnalysisInput,
  TeamAnalysisResult,
  EffortBasisResult,
} from "./profile";

// Difficulty-weighted effort, contribution and leaderboards (sections 25-26)
export {
  effortValue,
  taskAssessment,
  projectContribution,
  orgLeaderboard,
  projectLeaderboard,
  gammaPoissonPrior,
  lg,
  slg,
  symFactor,
  FACTORS,
  SCOPE_MULT,
  FACTOR_STEP,
  AI_MULT,
  EXPECTED_ROUNDS,
  SUGGESTED_INDEX,
  SUGGESTED_PRIOR,
  TIME_WEIGHT,
  PACE_MIN_TASKS,
  CODE_STEP,
  UNLINKED_STEP,
  CODE_MIN_TASKS,
  BANDS,
  LATE_PENALTY,
  REWORK_PENALTY,
  BOARD_COMPONENTS,
  BOARD_WEIGHTS,
  BOARD_MIN_TASKS,
  BOARD_MIN_DAYS,
  BOARD_MIN_PEOPLE,
  BOARD_MIN_FAMILY,
  BOARD_DRAWS,
  PRIOR_FLOOR_DAYS,
} from "./contribution";
export type {
  ContributionProject,
  EffortContext,
  EffortEvidence,
  EffortValue,
  TaskAssessment,
  ContributionInput,
  ContributionPerson,
  ContributionResult,
  DifficultyBand,
  BoardComponent,
  BoardWeights,
  BoardInput,
  ProjectBoardInput,
  BoardInterval,
  BoardRow,
  BoardShrinkage,
  BoardGroup,
  BoardResult,
} from "./contribution";

// Load (section 17): per project and across a workspace's active projects
export { personLoad, projectLoad, combineLoads, loadFromParts, loadText, LOAD_WINDOW_MAX, LOAD_TEXT_NO_OPEN, LOAD_TEXT_NO_PACE } from "./load";
export type { LoadInput, ProjectLoad, WorkspaceLoad, PersonLoad } from "./load";

// Snapshot backfill
export { replayTasks, projectAsOf, baselineAsOf } from "./replay";

export type * from "./types";
export {
  LEARNED_SOURCE,
  LearnedWorkspace,
  busdayCount,
  durationFeatures,
  durationQuantiles,
  gbmCentre,
  finishFeatures,
  finishQuantiles,
  itemSimulation,
  learnedMap,
  learnedSeed,
  linearQuantile,
  wordCount,
} from "./learned";
export type { LearnedReason } from "./learned";
// 27.2.5: only the types. `partialDuration` is not exported: rule P1 of ml/r7/PREREG.md (round 7c) failed.
export type { AiIgnored, AiIgnoredReason, InputsNote } from "./learned/masked";
export { addedFinished } from "./learned/stages";
