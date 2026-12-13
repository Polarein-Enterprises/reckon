import "server-only";
import {
  PERSON_MIN_TASKS,
  XMR_MIN_MONTHS,
  estimationBias,
  flowEfficiency,
  personThroughput,
  scoreControlChart,
  scoreInterval,
  type BiasResult,
  type FlowResult,
  type PersonTasksInput,
  type PersonThroughputResult,
  type ScoreInput,
  type ScoreIntervalResult,
  type XmrResult,
} from "@reckon/metrics";
export type * from "./person-signal-types";
import { memoized } from "./measure-cache";
import { measureStatus, minimum } from "./measure-types";
import type {
  EstimationBiasDTO,
  FlowEfficiencyDTO,
  PersonThroughputDTO,
  ScoreIntervalDTO,
  ScoreTrendCheckDTO,
  ThroughputPointDTO,
} from "./person-signal-types";
import type { PersonRow } from "./score-input";

/**
 * Person-level measures of MATH_SPEC 18 for the score page and the founders' view: score interval (18.1), estimation
 * bias (18.3), flow efficiency (18.4), XmR trend over frozen months (18.5) and throughput per active day (18.6).
 * Every number and every `text` comes from the engine on the same `reckon.score.v1` input the score uses
 * (`buildScoreInput`); this module only converts that input where the engine's conventions differ from the app's, and
 * adds the minimum-data status and one plain sentence on how each measure is calculated.
 */

/* ------------------------------------------------------------------ copy */

export const HOW = {
  interval:
    "An 80% range: the score recalculated 2,000 times with the counted tasks re-weighted at random (a Bayesian bootstrap). It shows how much the score depends on which tasks fell in this period.",
  bias: "For each task finished in the last 90 days, its cycle time divided by the typical cycle time of tasks its size; the factor is the middle of those ratios.",
  flow: "Working days a task spent in progress, divided by all working days from its start to its finish, over tasks finished in the last 90 days.",
  trend:
    "Your latest frozen month against the usual range of the months before it (an XmR chart). A change is real when the month is outside that range, or when 8 months in a row are on the same side of the average.",
  throughput:
    "Effort units delivered in the period divided by the days you moved a task. For your own trend only: never compare it across people.",
  flowCaveat: "Reckon marks blocked work with a reason, not a status, so a blocked task counts by the status it stays in.",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/* ------------------------------------------------------------------ engine inputs */

/** The `reckon.person_tasks.v1` input of 18.3 and 18.4: the score input's projects, as of its as-of date. */
export function personTasksInput(input: ScoreInput): PersonTasksInput {
  return {
    schema: "reckon.person_tasks.v1",
    as_of: input.as_of,
    calendar: input.calendar,
    subject: { person_id: input.person_id },
    projects: input.projects.map((p) => ({ id: p.id, owner_id: p.owner_id, tasks: p.tasks, events: p.events })),
  };
}

/**
 * The score input for 18.6. The engine counts status changes whose `actor_id` is the person; the app records the
 * acting user, so the person's own user id becomes their person id on status events (other events are untouched).
 */
export function throughputInput(input: ScoreInput, person: Pick<PersonRow, "userId"> | null): ScoreInput {
  const uid = person?.userId ?? null;
  return {
    ...input,
    projects: input.projects.map((p) => ({
      ...p,
      events: (p.events ?? []).map((e) => (uid !== null && e.type === "status" && e.actor_id === uid ? { ...e, actor_id: input.person_id } : e)),
    })),
  };
}

/** 18.1 through the in-process cache (2,000 draws; equal input, equal range). */
export function cachedScoreInterval(input: ScoreInput): ScoreIntervalResult {
  return memoized("score_interval", input, () => scoreInterval(input)).value;
}

/* ------------------------------------------------------------------ DTO builders */

export function intervalDTO(
  r: ScoreIntervalResult | null,
  opts: { headlineShown: boolean; adjusted: boolean; source: "live" | "frozen"; tasksCounted: number },
): ScoreIntervalDTO {
  const base = { specSection: "18.1" as const, level: r?.level ?? "4/5", how: HOW.interval, adjusted: opts.adjusted, source: opts.source };
  if (!r) {
    return {
      ...base,
      status: measureStatus(false, "not_recorded", "This month was frozen before score ranges were recorded.", minimum(PERSON_MIN_TASKS, opts.tasksCounted, "tasks")),
      shown: false,
      lo: null,
      hi: null,
      loDisplay: null,
      hiDisplay: null,
      scoreDisplay: null,
      text: null,
      tasksCounted: opts.tasksCounted,
      draws: 0,
      degenerateDraws: 0,
      seed: null,
    };
  }
  const reasonText =
    r.reason === "too_few_tasks"
      ? `A range needs ${PERSON_MIN_TASKS} counted tasks; ${plural(r.tasks_counted, "task counts", "tasks count")} so far.`
      : r.reason === "no_score"
        ? "No score this period, so no range."
        : null;
  const shown = opts.headlineShown && r.available;
  return {
    ...base,
    status: measureStatus(r.available, r.reason, reasonText, minimum(PERSON_MIN_TASKS, r.tasks_counted, "tasks")),
    shown,
    lo: shown ? r.lo : null,
    hi: shown ? r.hi : null,
    loDisplay: shown ? r.lo_display : null,
    hiDisplay: shown ? r.hi_display : null,
    scoreDisplay: shown ? r.score_display : null,
    text: shown ? r.text : null,
    tasksCounted: r.tasks_counted,
    draws: r.draws,
    degenerateDraws: r.degenerate_draws,
    seed: r.seed,
  };
}

export function biasDTO(r: BiasResult): EstimationBiasDTO {
  return {
    specSection: "18.3",
    status: measureStatus(
      r.available,
      r.reason,
      `Needs ${PERSON_MIN_TASKS} tasks finished in the last ${r.window_days} days with a typical time for their size; ${plural(r.tasks, "task has", "tasks have")} one.`,
      minimum(PERSON_MIN_TASKS, r.tasks, "tasks"),
    ),
    windowDays: r.window_days,
    tasks: r.tasks,
    excludedNoTypical: r.excluded_no_typical,
    typicalCycleDays: r.typical_cycle_days,
    factorSquared: r.factor_squared,
    ratioLow: r.ratio_low,
    ratioHigh: r.ratio_high,
    factorDisplay: r.factor_display,
    direction: r.direction,
    text: r.text,
    how: HOW.bias,
  };
}

export function flowDTO(r: FlowResult): FlowEfficiencyDTO {
  return {
    specSection: "18.4",
    status: measureStatus(
      r.available,
      r.reason,
      `Needs ${PERSON_MIN_TASKS} tasks finished in the last ${r.window_days} days with a status history; ${plural(r.tasks, "task has", "tasks have")} one.`,
      minimum(PERSON_MIN_TASKS, r.tasks, "tasks"),
    ),
    windowDays: r.window_days,
    tasks: r.tasks,
    excludedNoEvents: r.excluded_no_events,
    totals: {
      cycleDays: r.totals.cycle_days,
      activeDays: r.totals.active_days,
      blockedDays: r.totals.blocked_days,
      reviewDays: r.totals.review_days,
      otherDays: r.totals.other_days,
    },
    efficiency: r.efficiency,
    efficiencyDisplay: r.efficiency_display,
    blockedShare: r.blocked_share,
    reviewShare: r.review_share,
    otherShare: r.other_share,
    text: r.text,
    how: HOW.flow,
    caveat: HOW.flowCaveat,
  };
}

export function xmrDTO(points: { month: string; value: number | null }[], r: XmrResult = scoreControlChart({ points: points.map((p) => ({ period: p.month, value: p.value })) })): ScoreTrendCheckDTO {
  return {
    specSection: "18.5",
    status: measureStatus(r.available, r.verdict === "not_enough_history" ? "not_enough_history" : null, r.available ? null : r.text, minimum(XMR_MIN_MONTHS, r.months, "months")),
    points,
    months: r.months,
    skippedMonths: r.skipped_months,
    verdict: r.verdict,
    direction: r.direction,
    latestMonth: r.latest_period,
    latest: r.latest,
    centre: r.centre,
    meanMovingRange: r.mean_moving_range,
    upperLimit: r.upper_limit,
    lowerLimit: r.lower_limit,
    limitsDisplay: r.limits_display,
    rule1: r.rule_1,
    rule4: r.rule_4,
    text: r.text,
    how: HOW.trend,
  };
}

export function throughputPoint(r: PersonThroughputResult, month: string | null): ThroughputPointDTO {
  return {
    period: r.period,
    month,
    deliveredUnits: r.delivered_cu / 100,
    activeDays: r.active_days,
    unitsPerActiveDay: r.units_per_active_day,
    display: r.display,
    confidence: r.confidence,
    text: r.text,
  };
}

export function throughputDTO(current: PersonThroughputResult, trend: { month: string; result: PersonThroughputResult }[]): PersonThroughputDTO {
  const available = current.units_per_active_day !== null;
  return {
    specSection: "18.6",
    status: measureStatus(
      available,
      "no_active_days",
      "No task moved by you in this period, so there is nothing to divide by.",
      // Below 5 active days (or 5 counted tasks) the value is shown as rough: `current.confidence` is "low".
      minimum(PERSON_MIN_TASKS, current.active_days, "active_days"),
    ),
    comparableAcrossPeople: false,
    current: throughputPoint(current, null),
    trend: trend.map((t) => throughputPoint(t.result, t.month)),
    how: HOW.throughput,
  };
}

/** 18.3 and 18.4 on the score input (exported for the integration tests). */
export function personWorkMeasures(input: ScoreInput): { bias: BiasResult; flow: FlowResult } {
  const pt = personTasksInput(input);
  return { bias: estimationBias(pt), flow: flowEfficiency(pt) };
}

export { personThroughput };
