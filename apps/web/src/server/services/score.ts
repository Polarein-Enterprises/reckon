import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  COMPONENTS,
  SPEC_VERSION,
  THIN_DATA_TASKS,
  leaderboard,
  scorePerson,
  type Component,
  type LeaderboardInput,
  type ScoreInput,
  type ScoreResult,
  type ShrinkageInfo,
} from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { leaderboardSnapshots, people, scoreAdjustments, scoreEntries, scorePeriods } from "../../db/schema";
import { getEnv } from "../env";
import { can } from "../auth/permissions";
import { invalid, notFound, ServiceError } from "../result";
import { logActivity } from "./activity";
import { assertCanWorkspace } from "./authz";
import {
  addMonths,
  buildScoreInput,
  engineWeights,
  loadScoreData,
  localDate,
  monthOf,
  monthPeriod,
  periodMonth,
  previousPeriod,
  type Period,
  type ScoreData,
  type ScoreInputMeta,
} from "./score-input";
import {
  COMPONENT_LABELS,
  type AdjustmentDTO,
  type ComponentDTO,
  type ComponentKey,
  type LeaderboardDTO,
  type LeaderboardMethodDTO,
  type MyScoreDTO,
  type Mover,
  type ProjectBreakdownDTO,
  type ScoreCore,
  type ScoreTaskDTO,
  type TaskOutcome,
  type TrendPoint,
  type WorkspaceScoreRow,
} from "./score-types";
import type { Ctx } from "./types";
import {
  biasDTO,
  cachedScoreInterval,
  flowDTO,
  intervalDTO,
  personThroughput,
  personWorkMeasures,
  throughputDTO,
  throughputInput,
  xmrDTO,
} from "./person-signals";
import type { PersonSignalsDTO } from "./person-signal-types";

export * from "./score-types";
export type * from "./person-signal-types";

const CORE_SCHEMA = "reckon.score_core.v1" as const;
const TREND_MONTHS = 6;

/* ------------------------------------------------------------------ small helpers */

function fracToNumber(f: string | null): number | null {
  if (f === null) return null;
  const [n, d] = f.split("/");
  return Number(n) / Number(d ?? "1");
}
const r1 = (x: number) => Math.round(x * 10) / 10;
const units = (cu: number) => cu / 100;
const fmtUnits = (u: number) => String(Math.round(u * 10) / 10);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function dayDiff(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export const periodInput = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .refine((v) => (v.start === undefined) === (v.end === undefined), { message: "Give both a start and an end date." })
  .refine((v) => !(v.month && v.start), { message: "Give a month or a date range, not both." })
  .refine((v) => !v.start || !v.end || v.start <= v.end, { message: "The start date must be on or before the end date." });
export type PeriodInput = z.input<typeof periodInput>;

function resolvePeriod(input: PeriodInput | undefined, now: Date, tz: string): Period {
  const parsed = periodInput.safeParse(input ?? {});
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "That period is not valid.");
  const v = parsed.data;
  if (v.start && v.end) return { start: v.start, end: v.end };
  return monthPeriod(v.month ?? monthOf(localDate(now, tz)));
}

/* ------------------------------------------------------------------ period state (MATH_SPEC 11.1) */

/**
 * Whether the period is still in progress, and what that means for display. Closed from the period's last day on.
 * While in progress only due dates before today count; open tasks due later are "in flight" and not penalised;
 * below 5 counted tasks the score number is withheld ("too early"), components and units are still shown.
 */
export interface PeriodStateDTO {
  state: "in_progress" | "closed";
  /** "so far" while in progress, for labels such as "December 2026 so far"; null when closed. */
  label: "so far" | null;
  /** The last due date that counts: the day before as-of while in progress, the period end when closed. */
  countsThrough: string;
  /** shown: the score number is shown; too_early: in progress with fewer than 5 counted tasks; no_tasks: none counted. */
  headline: "shown" | "too_early" | "no_tasks";
  /** The engine's score before adjustments even when withheld (rounded half-even); for explanations, never the headline. */
  provisionalScore: number | null;
  /** Plain-words line for a withheld score; null otherwise. */
  note: string | null;
  /** Open tasks due later in the period, outcome "open". */
  inFlight: ScoreTaskDTO[];
  inFlightUnits: number;
}

/** Score core with the period state. Frozen entries written before 11.1 have no periodState; read them as closed. */
export type LiveScoreCore = ScoreCore & { periodState: PeriodStateDTO };
export type LiveMyScoreDTO = MyScoreDTO & { periodState: PeriodStateDTO; signals: PersonSignalsDTO | null };

function closedState(core: ScoreCore): PeriodStateDTO {
  return {
    state: "closed",
    label: null,
    countsThrough: core.period.end,
    headline: core.tasksCounted === 0 ? "no_tasks" : "shown",
    provisionalScore: core.scoreBeforeAdjustments,
    note: null,
    inFlight: [],
    inFlightUnits: 0,
  };
}

export function periodStateOf(core: ScoreCore): PeriodStateDTO {
  return (core as Partial<LiveScoreCore>).periodState ?? closedState(core);
}

function tooEarlyNote(counted: number, inFlight: number): string {
  const due = `${plural(counted, "task", "tasks")} due or finished so far`;
  const coming = inFlight > 0 ? `, ${plural(inFlight, "more", "more")} due later this period` : "";
  return `Too early for a score: ${due}${coming}. A score appears once ${THIN_DATA_TASKS} tasks count.`;
}

/* ------------------------------------------------------------------ the core calculation */

/** One person, one period: the engine result shaped for display. Pure given the loaded data. */
export function computeCore(
  data: ScoreData,
  personId: string,
  period: Period,
  now: Date,
  built?: { input: ScoreInput; meta: ScoreInputMeta },
): { core: LiveScoreCore; result: ScoreResult; input: ScoreInput } {
  const { input, meta } = built ?? buildScoreInput(data, personId, period, now);
  const result = scorePerson(input);
  const weights = engineWeights(data.settings);
  const asOf = meta.asOf;
  // Due dates on or before this day count (MATH_SPEC 11.1): the day before as-of while in progress, else the period end.
  const countsThrough = result.counts_through;
  const dueCounts = (due: string | null, completed: string | null) =>
    due !== null && due >= period.start && due <= period.end && (completed !== null || due <= countsThrough);

  const lateById = new Map(result.late.map((l) => [l.task_id, l.reason]));
  const waiting = new Set(result.waiting_24h);
  const tasks: ScoreTaskDTO[] = result.tasks.map((r) => {
    const reason = lateById.get(r.task_id) ?? null;
    const inT = dueCounts(r.due, r.completed);
    let outcome: TaskOutcome = "open";
    if (reason) outcome = reason;
    else if (inT) outcome = "on_time";
    else if (r.delivered) outcome = "delivered";
    else if (waiting.has(r.task_id)) outcome = "waiting_24h";
    const moved = meta.dueMovedByLead.get(r.task_id) ?? null;
    let lateReason: string | null = null;
    if (reason === "finished_after_due" && r.due && r.completed) {
      const d = dayDiff(r.due, r.completed);
      lateReason = `Finished ${plural(d, "day", "days")} after its due date (due ${r.due}, finished ${r.completed}).`;
    } else if (reason === "not_finished_by_due" && r.due) lateReason = `Due ${r.due} and not finished.`;
    else if (reason === "waiting_24h") lateReason = "Finished, but it was closed within a minute of creation or reopened, so it counts once it stays done for 24 hours.";
    if (lateReason && moved && moved.to !== moved.from) lateReason += ` A lead moved the due date from ${moved.from ?? "none"} to ${moved.to ?? "none"} before it passed, so the new date applies.`;
    return {
      taskId: r.task_id,
      title: meta.taskTitle.get(r.task_id) ?? "Untitled",
      projectId: r.project_id,
      projectName: meta.projectName.get(r.project_id) ?? "Project",
      units: units(r.units_cu),
      delivered: r.delivered,
      due: r.due,
      completed: r.completed,
      outcome,
      lateReason,
      reopened: meta.reopened.has(r.task_id),
      dueMovedByLead: moved && moved.to !== moved.from ? moved : null,
    };
  });
  // Stable, input-order-free ordering for display: due date, then title, then id.
  tasks.sort((a, b) => (a.due ?? "9999") .localeCompare(b.due ?? "9999") || a.title.localeCompare(b.title) || a.taskId.localeCompare(b.taskId));

  const raw: Record<ComponentKey, number | null> = {
    delivery: fracToNumber(result.components.delivery),
    reliability: fracToNumber(result.components.reliability),
    estimate_accuracy: fracToNumber(result.components.estimate_accuracy),
    quality: fracToNumber(result.components.quality),
    collaboration: fracToNumber(result.components.collaboration),
  };
  const present = (COMPONENTS as readonly Component[]).filter((c) => raw[c] !== null);
  const wsum = present.reduce((a, c) => a + weights[c], 0);
  const components: ComponentDTO[] = COMPONENTS.map((c) => ({
    key: c,
    label: COMPONENT_LABELS[c],
    value: raw[c] === null ? null : r1(raw[c] as number),
    weight: weights[c],
    contribution: raw[c] === null || wsum === 0 ? null : r1(((raw[c] as number) * weights[c]) / wsum),
  }));

  const byProjectMap = new Map<string, ProjectBreakdownDTO>();
  for (const t of tasks) {
    const p = byProjectMap.get(t.projectId) ?? { projectId: t.projectId, projectName: t.projectName, tasks: 0, units: 0, deliveredUnits: 0, lateTasks: 0 };
    p.tasks++;
    p.units += t.units;
    if (t.delivered) p.deliveredUnits += t.units;
    if (t.outcome === "finished_after_due" || t.outcome === "not_finished_by_due" || t.outcome === "waiting_24h") p.lateTasks++;
    byProjectMap.set(t.projectId, p);
  }
  const byProject = [...byProjectMap.values()].sort((a, b) => b.units - a.units || a.projectName.localeCompare(b.projectName));

  const inFlight: ScoreTaskDTO[] = result.in_flight.map((r) => {
    const moved = meta.dueMovedByLead.get(r.task_id) ?? null;
    return {
      taskId: r.task_id,
      title: meta.taskTitle.get(r.task_id) ?? "Untitled",
      projectId: r.project_id,
      projectName: meta.projectName.get(r.project_id) ?? "Project",
      units: units(r.units_cu),
      delivered: false,
      due: r.due,
      completed: null,
      outcome: "open",
      lateReason: null,
      reopened: meta.reopened.has(r.task_id),
      dueMovedByLead: moved && moved.to !== moved.from ? moved : null,
    };
  });
  inFlight.sort((a, b) => (a.due ?? "").localeCompare(b.due ?? "") || a.title.localeCompare(b.title) || a.taskId.localeCompare(b.taskId));

  // The number is shown only when the engine says so: nothing counted, or too early in a period still in progress, shows none.
  const before = result.headline === "shown" ? result.score_display : null;
  const inProgress = result.period_state === "in_progress";
  const periodState: PeriodStateDTO = {
    state: result.period_state,
    label: inProgress ? "so far" : null,
    countsThrough,
    headline: result.headline,
    provisionalScore: result.tasks_counted === 0 ? null : result.score_display,
    note: result.headline === "too_early" ? tooEarlyNote(result.tasks_counted, inFlight.length) : null,
    inFlight,
    inFlightUnits: units(result.units.in_flight_cu),
  };
  const core: LiveScoreCore = {
    schema: CORE_SCHEMA,
    period,
    asOf,
    asOfAt: meta.asOfAt,
    score: before,
    scoreBeforeAdjustments: before,
    components,
    tasksCounted: result.tasks_counted,
    confidence: result.confidence,
    units: {
      assigned: units(result.units.assigned_cu),
      delivered: units(result.units.delivered_cu),
      due: units(result.units.due_cu),
      onTime: units(result.units.on_time_cu),
    },
    tasks,
    lateTasks: tasks.filter((t) => t.outcome === "finished_after_due" || t.outcome === "not_finished_by_due" || t.outcome === "waiting_24h"),
    waitingTasks: tasks.filter((t) => waiting.has(t.taskId)),
    byProject,
    collaboration: { ...meta.collaboration },
    reopenedDelivered: tasks.filter((t) => t.delivered && t.reopened).length,
    deliveredTasks: tasks.filter((t) => t.delivered).length,
    dueTasks: tasks.filter((t) => dueCounts(t.due, t.completed)).length,
    adjustments: [],
    periodState,
  };
  return { core, result, input };
}

/** Low-confidence line for a shown score. A withheld score (too early, MATH_SPEC 11.1) uses periodState.note instead. */
export function confidenceNote(core: Pick<ScoreCore, "tasksCounted" | "confidence"> & { score?: number | null }): string | null {
  if (core.tasksCounted === 0 || core.confidence !== "low" || core.score === null) return null;
  return `Based on ${plural(core.tasksCounted, "task", "tasks")}. Treat this as a rough signal; it can swing a lot with few tasks.`;
}

/* ------------------------------------------------------------------ adjustments and frozen entries */

interface PeriodRow {
  id: string;
  periodStart: string;
  periodEnd: string;
  status: "open" | "frozen";
}

/** Map key for one person's period. */
const periodKey = (personId: string, p: Period) => `${personId}|${p.start}|${p.end}`;

/**
 * Everything needed to read a person's score for any period: the loaded score data, the latest frozen entry per
 * person and period (overall rows only), and the manual adjustments. Load it once per request, for one person
 * (`personId`) or the whole workspace, then read periods with `scoredPeriod`.
 */
export interface ScoreSource {
  data: ScoreData;
  now: Date;
  frozen: Map<string, ScoreCore>;
  adjustments: Map<string, AdjustmentDTO[]>;
  memo: Map<string, ScoredPeriod>;
  /** Engine inputs built in this request, per person and period (`scoreInputOf`). */
  inputs: Map<string, { input: ScoreInput; meta: ScoreInputMeta }>;
}

export interface ScoredPeriod {
  /** Adjustments applied on top (`score`), `scoreBeforeAdjustments` untouched. */
  core: ScoreCore;
  /** Read from the month's frozen entry rather than computed live. */
  frozen: boolean;
}

export async function loadScoreSource(tx: Tx, workspaceId: string, opts: { now: Date; personId?: string; data?: ScoreData }): Promise<ScoreSource> {
  const onePerson = <C extends typeof scoreEntries.personId | typeof scoreAdjustments.personId>(col: C) => (opts.personId ? [eq(col, opts.personId)] : []);
  const [data, frozenRows, adjRows] = await Promise.all([
    opts.data ?? loadScoreData(tx, workspaceId),
    tx
      .select({ personId: scoreEntries.personId, start: scorePeriods.periodStart, end: scorePeriods.periodEnd, version: scoreEntries.version, breakdown: scoreEntries.breakdown })
      .from(scoreEntries)
      .innerJoin(scorePeriods, and(eq(scorePeriods.workspaceId, scoreEntries.workspaceId), eq(scorePeriods.id, scoreEntries.scorePeriodId)))
      .where(and(eq(scoreEntries.workspaceId, workspaceId), sql`${scoreEntries.projectId} is null`, eq(scorePeriods.status, "frozen"), ...onePerson(scoreEntries.personId)))
      .orderBy(desc(scoreEntries.version)),
    tx
      .select({
        id: scoreAdjustments.id,
        personId: scoreAdjustments.personId,
        delta: scoreAdjustments.delta,
        reason: scoreAdjustments.reason,
        createdAt: scoreAdjustments.createdAt,
        start: scorePeriods.periodStart,
        end: scorePeriods.periodEnd,
      })
      .from(scoreAdjustments)
      .innerJoin(scorePeriods, and(eq(scorePeriods.workspaceId, scoreAdjustments.workspaceId), eq(scorePeriods.id, scoreAdjustments.scorePeriodId)))
      .where(and(eq(scoreAdjustments.workspaceId, workspaceId), ...onePerson(scoreAdjustments.personId)))
      .orderBy(asc(scoreAdjustments.createdAt), asc(scoreAdjustments.id)),
  ]);
  // The latest frozen version per person and month; rows are newest version first.
  const frozen = new Map<string, ScoreCore>();
  for (const r of frozenRows) {
    const k = periodKey(r.personId, { start: r.start, end: r.end });
    const core = r.breakdown as ScoreCore;
    if (!frozen.has(k) && core?.schema === CORE_SCHEMA) frozen.set(k, core);
  }
  const adjustments = new Map<string, AdjustmentDTO[]>();
  for (const r of adjRows) {
    const k = periodKey(r.personId, { start: r.start, end: r.end });
    const l = adjustments.get(k) ?? [];
    l.push({ id: r.id, delta: Number(r.delta), reason: r.reason, createdAt: r.createdAt.toISOString() });
    adjustments.set(k, l);
  }
  return { data, now: opts.now, frozen, adjustments, memo: new Map(), inputs: new Map() };
}

function applyAdjustments(core: ScoreCore, adj: AdjustmentDTO[]): ScoreCore {
  if (adj.length === 0 || core.scoreBeforeAdjustments === null) return { ...core, adjustments: adj };
  const total = adj.reduce((a, b) => a + b.delta, 0);
  return { ...core, adjustments: adj, score: Math.round(clamp(core.scoreBeforeAdjustments + total, 0, 100)) };
}

/** The `reckon.score.v1` input for one person and period, built once per request. */
export function scoreInputOf(src: ScoreSource, personId: string, period: Period): { input: ScoreInput; meta: ScoreInputMeta } {
  const k = periodKey(personId, period);
  let hit = src.inputs.get(k);
  if (!hit) {
    hit = buildScoreInput(src.data, personId, period, src.now);
    src.inputs.set(k, hit);
  }
  return hit;
}

/** Frozen entries for one person (latest version per month), oldest month first. */
export function frozenMonthsOf(src: ScoreSource, personId: string): { period: Period; core: ScoreCore }[] {
  const out: { period: Period; core: ScoreCore }[] = [];
  for (const [k, core] of src.frozen) {
    const [pid] = k.split("|");
    if (pid === personId) out.push({ period: core.period, core });
  }
  return out.sort((a, b) => a.period.start.localeCompare(b.period.start));
}

/** One person, one period: the frozen entry when the month is frozen, otherwise computed live; adjustments on top. */
export function scoredPeriod(src: ScoreSource, personId: string, period: Period): ScoredPeriod {
  const k = periodKey(personId, period);
  let hit = src.memo.get(k);
  if (!hit) {
    const fz = src.frozen.get(k);
    const raw = fz ?? computeCore(src.data, personId, period, src.now, scoreInputOf(src, personId, period)).core;
    hit = { core: applyAdjustments(raw, src.adjustments.get(k) ?? []), frozen: !!fz };
    src.memo.set(k, hit);
  }
  return hit;
}

/** Six calendar months ending with `endMonth`, each read with `scoredPeriod`. */
export function scoreTrend(src: ScoreSource, personId: string, endMonth: string): TrendPoint[] {
  const trend: TrendPoint[] = [];
  for (let k = -(TREND_MONTHS - 1); k <= 0; k++) {
    const m = addMonths(endMonth, k);
    const c = scoredPeriod(src, personId, monthPeriod(m));
    trend.push({
      month: m,
      score: c.core.score,
      tasksCounted: c.core.tasksCounted,
      confidence: c.core.confidence,
      unitsDelivered: c.core.units.delivered,
      unitsAssigned: c.core.units.assigned,
      frozen: c.frozen,
    });
  }
  return trend;
}

/* ------------------------------------------------------------------ movers */

function moverText(key: ComponentKey, cur: ScoreCore, prev: ScoreCore, delta: number): string {
  const label = COMPONENT_LABELS[key];
  const abs = Math.abs(Math.round(delta));
  const head = `${label} ${delta < 0 ? "fell" : "rose"} ${plural(abs, "point", "points")}`;
  switch (key) {
    case "delivery":
      return `${head}: ${fmtUnits(cur.units.delivered)} of ${fmtUnits(cur.units.assigned)} effort units assigned were finished (${fmtUnits(prev.units.delivered)} of ${fmtUnits(prev.units.assigned)} before).`;
    case "reliability": {
      const late = cur.lateTasks.length;
      return `${head}: ${late} of ${plural(cur.dueTasks, "task", "tasks")} due ${late === 1 ? "was" : "were"} finished after the due date or not finished.`;
    }
    case "estimate_accuracy":
      return `${head}: delivered tasks ${delta < 0 ? "strayed further from" : "came closer to"} the typical time for their size.`;
    case "quality":
      return `${head}: ${cur.reopenedDelivered} of ${plural(cur.deliveredTasks, "delivered task", "delivered tasks")} ${cur.reopenedDelivered === 1 ? "was" : "were"} reopened.`;
    case "collaboration": {
      const c = cur.collaboration;
      const help = `${plural(c.reviews, "review", "reviews")} and ${plural(c.blockersCleared, "blocker", "blockers")} cleared for others`;
      return c.checkinsExpected > 0 ? `${head}: ${help}; ${c.checkinsOnTime} of ${plural(c.checkinsExpected, "check-in window", "check-in windows")} met.` : `${head}: ${help}.`;
    }
  }
}

export function topMovers(cur: ScoreCore, prev: ScoreCore, limit = 3): Mover[] {
  const wsum = cur.components.filter((c) => c.value !== null).reduce((a, c) => a + c.weight, 0) || 1;
  const cands: (Mover & { impact: number })[] = [];
  for (const c of cur.components) {
    const p = prev.components.find((x) => x.key === c.key);
    if (c.value === null || !p || p.value === null) continue;
    const delta = Math.round(c.value) - Math.round(p.value);
    if (delta === 0) continue;
    cands.push({
      component: c.key,
      label: c.label,
      delta,
      direction: delta < 0 ? "down" : "up",
      text: moverText(c.key, cur, prev, delta),
      impact: Math.abs(delta) * (c.weight / wsum),
    });
  }
  cands.sort((a, b) => b.impact - a.impact || a.component.localeCompare(b.component));
  return cands.slice(0, limit).map(({ impact: _i, ...m }) => m);
}

/* ------------------------------------------------------------------ getPersonScore, getMyScore */

export interface ScoreOpts {
  now?: Date;
}

/** One person's score for a period with everything the score page shows about them (no viewer rules applied). */
export type PersonScoreDTO = ScoreCore & {
  periodState: PeriodStateDTO;
  confidenceNote: string | null;
  frozen: boolean;
  trend: TrendPoint[];
  movers: Mover[];
  previousPeriod: { start: string; end: string; score: number | null };
  /** MATH_SPEC 18: interval, XmR trend check, estimation bias, flow efficiency, throughput per active day. */
  signals: PersonSignalsDTO | null;
};

/** Frozen monthly scores (as shown, adjustments included) up to `endMonth`, every month in between, oldest first. */
export function frozenScorePoints(src: ScoreSource, personId: string, endMonth: string): { month: string; value: number | null }[] {
  const months = frozenMonthsOf(src, personId)
    .map((f) => periodMonth(f.period))
    .filter((m): m is string => m !== null && m <= endMonth);
  if (months.length === 0) return [];
  const out: { month: string; value: number | null }[] = [];
  const last = months[months.length - 1] as string;
  for (let m = months[0] as string; m <= last; m = addMonths(m, 1)) {
    const k = periodKey(personId, monthPeriod(m));
    out.push({ month: m, value: src.frozen.has(k) ? scoredPeriod(src, personId, monthPeriod(m)).core.score : null });
  }
  return out;
}

/**
 * MATH_SPEC 18 for one person and period, all on the score's own engine input. `hideWork` drops the measures that
 * describe the work rather than the score number (the workspace hides the breakdown from this viewer).
 */
export function personSignals(src: ScoreSource, personId: string, period: Period, opts: { hideWork?: boolean } = {}): PersonSignalsDTO {
  const cur = scoredPeriod(src, personId, period);
  const ps = periodStateOf(cur.core);
  const { input } = scoreInputOf(src, personId, period);
  const interval = intervalDTO(cur.frozen ? (cur.core.interval ?? null) : cachedScoreInterval(input), {
    headlineShown: ps.headline === "shown",
    adjusted: cur.core.adjustments.length > 0,
    source: cur.frozen ? "frozen" : "live",
    tasksCounted: cur.core.tasksCounted,
  });
  const trend = xmrDTO(frozenScorePoints(src, personId, monthOf(period.end)));
  if (opts.hideWork) return { specVersion: SPEC_VERSION, interval, trend, bias: null, flow: null, throughput: null };
  const person = src.data.people.find((p) => p.id === personId) ?? null;
  const work = personWorkMeasures(input);
  const endMonth = monthOf(period.end);
  const months: { month: string; result: ReturnType<typeof personThroughput> }[] = [];
  for (let k = -(TREND_MONTHS - 1); k <= 0; k++) {
    const m = addMonths(endMonth, k);
    months.push({ month: m, result: personThroughput(throughputInput(scoreInputOf(src, personId, monthPeriod(m)).input, person)) });
  }
  return {
    specVersion: SPEC_VERSION,
    interval,
    trend,
    bias: biasDTO(work.bias),
    flow: flowDTO(work.flow),
    throughput: throughputDTO(personThroughput(throughputInput(input, person)), months),
  };
}

/** `getPersonScore` from an already loaded source (one query set for many people). */
export function personScoreFrom(src: ScoreSource, personId: string, period: Period, opts: { hideWork?: boolean } = {}): PersonScoreDTO {
  const cur = scoredPeriod(src, personId, period);
  const prev = previousPeriod(period);
  const prevCore = scoredPeriod(src, personId, prev).core;
  return {
    ...cur.core,
    periodState: periodStateOf(cur.core),
    confidenceNote: confidenceNote(cur.core),
    frozen: cur.frozen,
    trend: scoreTrend(src, personId, monthOf(period.end)),
    movers: cur.core.score === null ? [] : topMovers(cur.core, prevCore),
    previousPeriod: { ...prev, score: prevCore.score },
    signals: personSignals(src, personId, period, opts),
  };
}

/**
 * The one place a person's score is read, for /score and the founders' view alike: a frozen month comes from its
 * stored entry, any other period is computed live, manual adjustments are applied on top; with a six-month trend
 * and the biggest movers against the previous period. No permission check: callers decide who may see whom.
 */
export async function getPersonScore(
  tx: Tx,
  workspaceId: string,
  personId: string,
  period: Period,
  opts: ScoreOpts & { data?: ScoreData; hideWork?: boolean } = {},
): Promise<PersonScoreDTO> {
  const src = await loadScoreSource(tx, workspaceId, { now: opts.now ?? new Date(), personId, data: opts.data });
  return personScoreFrom(src, personId, period, { hideWork: opts.hideWork });
}

/**
 * The signed-in person's score for a month (default: this month) or a custom range, with components,
 * breakdown, a six-month trend and the three biggest movers against the previous period.
 */
export async function getMyScore(tx: Tx, ctx: Ctx, input: { period?: PeriodInput } = {}, opts: ScoreOpts = {}): Promise<LiveMyScoreDTO> {
  const now = opts.now ?? new Date();
  const [me] = await tx
    .select({ id: people.id, displayName: people.displayName })
    .from(people)
    .where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.userId, ctx.userId)))
    .limit(1);
  const data = await loadScoreData(tx, ctx.workspaceId);
  const tz = data.settings.timezone;
  const period = resolvePeriod(input.period, now, tz);
  const currentMonth = monthOf(localDate(now, tz));

  const base = { person: me ?? null, currentMonth, timezone: tz, retentionMonths: data.settings.retentionMonths };
  if (!me) {
    const { core } = computeCore(data, "00000000-0000-4000-8000-000000000000", period, now);
    return { ...core, ...base, confidenceNote: null, frozen: false, breakdownHidden: false, trend: [], movers: [], previousPeriod: { ...previousPeriod(period), score: null }, signals: null };
  }

  const hideBreakdown = !data.settings.showOwnBreakdown && !can(ctx.role, "score.viewOthers");
  const ps = await getPersonScore(tx, ctx.workspaceId, me.id, period, { now, data, hideWork: hideBreakdown });
  if (!hideBreakdown) return { ...ps, ...base, breakdownHidden: false };
  return {
    ...ps,
    ...base,
    tasks: [],
    lateTasks: [],
    waitingTasks: [],
    byProject: [],
    periodState: { ...ps.periodState, inFlight: [] },
    breakdownHidden: true,
    movers: [],
  };
}

/* ------------------------------------------------------------------ periods, freezing, adjustments */

async function ensurePeriod(tx: Tx, workspaceId: string, period: Period): Promise<PeriodRow> {
  await tx
    .insert(scorePeriods)
    .values({ workspaceId, periodStart: period.start, periodEnd: period.end })
    .onConflictDoNothing();
  const [row] = await tx
    .select({ id: scorePeriods.id, periodStart: scorePeriods.periodStart, periodEnd: scorePeriods.periodEnd, status: scorePeriods.status })
    .from(scorePeriods)
    .where(and(eq(scorePeriods.workspaceId, workspaceId), eq(scorePeriods.periodStart, period.start), eq(scorePeriods.periodEnd, period.end)));
  if (!row) throw notFound("Score period");
  return row;
}

export interface RecordResult {
  month: string;
  status: "recorded" | "already_frozen" | "not_closed";
  entries: number;
  version: number | null;
}

/**
 * Job function: freezes the score of every person with counted tasks for a closed month into score_entries.
 * Append-only: with `recompute` a second run writes version + 1 and never touches the earlier rows.
 * Without it, an already frozen month is left alone, so the job is safe to retry.
 */
export async function recordScorePeriod(
  tx: Tx,
  workspaceId: string,
  month: string,
  opts: ScoreOpts & { recompute?: boolean } = {},
): Promise<RecordResult> {
  const now = opts.now ?? new Date();
  const period = monthPeriod(month);
  const data = await loadScoreData(tx, workspaceId);
  if (period.end >= localDate(now, data.settings.timezone)) return { month, status: "not_closed", entries: 0, version: null };
  const row = await ensurePeriod(tx, workspaceId, period);
  if (row.status === "frozen" && !opts.recompute) return { month, status: "already_frozen", entries: 0, version: null };

  const [{ v }] = await tx
    .select({ v: sql<number>`coalesce(max(${scoreEntries.version}), 0)::int` })
    .from(scoreEntries)
    .where(and(eq(scoreEntries.workspaceId, workspaceId), eq(scoreEntries.scorePeriodId, row.id)));
  const version = Number(v) + 1;
  const values: (typeof scoreEntries.$inferInsert)[] = [];
  for (const p of data.people) {
    const { core, result, input } = computeCore(data, p.id, period, now);
    if (core.tasksCounted === 0) continue;
    // The frozen score keeps its own 80% range (MATH_SPEC 18.1), so a frozen month never recomputes it.
    core.interval = cachedScoreInterval(input);
    values.push({
      workspaceId,
      scorePeriodId: row.id,
      personId: p.id,
      projectId: null,
      version,
      score: String(Math.round((fracToNumber(result.score) ?? 0) * 100) / 100),
      breakdown: core as unknown as Record<string, unknown>,
      lowData: core.confidence === "low",
    });
  }
  if (values.length) await tx.insert(scoreEntries).values(values);
  await tx
    .update(scorePeriods)
    .set({ status: "frozen", frozenAt: now })
    .where(and(eq(scorePeriods.workspaceId, workspaceId), eq(scorePeriods.id, row.id)));
  return { month, status: "recorded", entries: values.length, version };
}

const adjustInput = z.object({
  delta: z.number().min(-100).max(100).refine((n) => n !== 0, "The change cannot be zero."),
  reason: z.string().trim().min(1, "Give a reason. It is shown to the person and kept in the audit log.").max(1000),
});

/**
 * Manual adjustment: founders only (the same permission as seeing other people's scores, `score.viewOthers`;
 * DECISIONS.md "founders' score view"), reason required, append-only (a correction is a new row), written to the
 * audit log. It applies on top of the calculated score and is shown as its own line.
 */
export async function adjustScore(
  tx: Tx,
  ctx: Ctx,
  personId: string,
  period: Period,
  delta: number,
  reason: string,
): Promise<AdjustmentDTO> {
  assertCanWorkspace(ctx, "score.viewOthers");
  const parsed = adjustInput.safeParse({ delta, reason });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw invalid(issue?.message ?? "That adjustment is not valid.", { [String(issue?.path[0] ?? "reason")]: issue?.message ?? "Not valid" });
  }
  if (period.start > period.end) throw invalid("The start date must be on or before the end date.");
  const [person] = await tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.workspaceId, ctx.workspaceId), eq(people.id, personId)));
  if (!person) throw notFound("Person");
  const row = await ensurePeriod(tx, ctx.workspaceId, period);
  const [a] = await tx
    .insert(scoreAdjustments)
    .values({
      workspaceId: ctx.workspaceId,
      scorePeriodId: row.id,
      personId,
      delta: String(parsed.data.delta),
      reason: parsed.data.reason,
      authorUserId: ctx.userId,
    })
    .returning();
  await logActivity(tx, ctx, {
    projectId: null,
    action: "score.adjusted",
    entityType: "score_adjustment",
    entityId: a.id,
    details: { personId, periodStart: period.start, periodEnd: period.end, delta: parsed.data.delta, reason: parsed.data.reason },
  });
  return { id: a.id, delta: Number(a.delta), reason: a.reason, createdAt: a.createdAt.toISOString() };
}

/* ------------------------------------------------------------------ Phase 2 (FEATURE_PHASE2 and workspace setting) */

function assertPhase2(data: ScoreData) {
  if (!getEnv().FEATURE_PHASE2 || !data.settings.phase2Enabled) {
    throw new ServiceError("not_found", "This feature is not turned on for your workspace.");
  }
}

/** Every person's score for a period, for founders and leads. Phase 2. */
export async function getWorkspaceScores(tx: Tx, ctx: Ctx, input: { period?: PeriodInput } = {}, opts: ScoreOpts = {}): Promise<{ period: Period; rows: WorkspaceScoreRow[] }> {
  assertCanWorkspace(ctx, "score.viewOthers");
  const now = opts.now ?? new Date();
  const data = await loadScoreData(tx, ctx.workspaceId);
  assertPhase2(data);
  const period = resolvePeriod(input.period, now, data.settings.timezone);
  const rows: WorkspaceScoreRow[] = data.people.map((p) => {
    const { core } = computeCore(data, p.id, period, now);
    return { personId: p.id, displayName: p.displayName, score: core.score, components: core.components, tasksCounted: core.tasksCounted, confidence: core.confidence };
  });
  return { period, rows };
}

export const LEADERBOARD_MIN_TASKS = 5;
export const LEADERBOARD_MIN_PEOPLE = 5;

/**
 * The unit sums behind the three rate components (MATH_SPEC 12.1), from the score result's `units`: Delivery
 * delivered/assigned, Reliability on time/due, Quality never reopened/delivered. A zero denominator gives null (the
 * component is null too), and the engine then leaves that component unshrunk (`rates_missing`).
 */
export function leaderboardRates(r: ScoreResult): NonNullable<LeaderboardInput["people"][number]["rates"]> {
  const u = r.units;
  const rate = (num: number, den: number) => (den > 0 ? { num_cu: num, den_cu: den } : null);
  return {
    delivery: rate(u.delivered_cu, u.assigned_cu),
    reliability: rate(u.on_time_cu, u.due_cu),
    quality: rate(u.never_reopened_cu, u.delivered_cu),
  };
}

/** The `reckon.leaderboard.v1` input for a closed month (exported for the integration tests). */
export function leaderboardInput(data: ScoreData, period: Period, now: Date): LeaderboardInput {
  return {
    people: data.people.map((p) => {
      const { core, result } = computeCore(data, p.id, period, now);
      return { id: p.id, tasks_counted: core.tasksCounted, components: result.components, rates: leaderboardRates(result) };
    }),
    weights: engineWeights(data.settings),
    min_tasks: LEADERBOARD_MIN_TASKS,
    min_people: LEADERBOARD_MIN_PEOPLE,
    shrinkage: true,
  };
}

/**
 * Freezes the monthly leaderboard (mid-rank percentiles, competition rank, eligibility from MATH_SPEC 12), with
 * Delivery, Reliability and Quality shrunk toward the team rate before ranking (12.1). Only people with at least 5
 * counted tasks are ranked. The snapshot records the spec version and the engine's shrinkage summary; boards frozen
 * before 1.3.0 have neither and stay exactly as stored. Idempotent: an existing snapshot is returned unchanged.
 */
export async function freezeLeaderboard(tx: Tx, workspaceId: string, month: string, opts: ScoreOpts = {}) {
  const now = opts.now ?? new Date();
  const period = monthPeriod(month);
  const data = await loadScoreData(tx, workspaceId);
  assertPhase2(data);
  if (period.end >= localDate(now, data.settings.timezone)) throw invalid("A month can be frozen only after it has ended.");
  const row = await ensurePeriod(tx, workspaceId, period);
  const [existing] = await tx
    .select()
    .from(leaderboardSnapshots)
    .where(and(eq(leaderboardSnapshots.workspaceId, workspaceId), eq(leaderboardSnapshots.scorePeriodId, row.id)));
  if (existing) return { snapshotId: existing.id, created: false, entries: existing.entries as LeaderboardEntryJson[] };

  const lb = leaderboard(leaderboardInput(data, period, now));
  const entries: LeaderboardEntryJson[] = lb.rows.map((r) => ({
    personId: r.person_id,
    score: r.score_display,
    percentile: Math.round((fracToNumber(r.score_percentile) ?? 0) * 100) / 100,
    rank: r.rank,
    band: r.band,
  }));
  const [snap] = await tx
    .insert(leaderboardSnapshots)
    .values({
      workspaceId,
      scorePeriodId: row.id,
      entries: entries as unknown as Record<string, unknown>[],
      frozenAt: now,
      specVersion: SPEC_VERSION,
      shrinkage: lb.shrinkage as unknown as Record<string, unknown>,
    })
    .returning({ id: leaderboardSnapshots.id });
  return { snapshotId: snap.id, created: true, entries };
}

interface LeaderboardEntryJson {
  personId: string;
  score: number;
  percentile: number;
  rank: number;
  band: "top_10" | "top_25" | "top_50" | "bottom_50";
}

/**
 * The frozen leaderboard for a month. Only ranked people (enough data) appear. Below five ranked people it is
 * not shown at all, because a small group identifies people. With "people see their own breakdown" off, the score
 * number is hidden from members; rank and band stay.
 */
export async function getLeaderboard(tx: Tx, ctx: Ctx, month: string): Promise<LeaderboardDTO> {
  assertCanWorkspace(ctx, "leaderboard.view");
  const data = await loadScoreData(tx, ctx.workspaceId);
  assertPhase2(data);
  const period = monthPeriod(month);
  const empty: LeaderboardDTO = {
    month,
    available: false,
    visible: false,
    frozenAt: null,
    eligible: 0,
    rows: [],
    you: { ranked: false, message: null },
    method: null,
  };
  const [snap] = await tx
    .select({
      entries: leaderboardSnapshots.entries,
      frozenAt: leaderboardSnapshots.frozenAt,
      specVersion: leaderboardSnapshots.specVersion,
      shrinkage: leaderboardSnapshots.shrinkage,
    })
    .from(leaderboardSnapshots)
    .innerJoin(scorePeriods, and(eq(scorePeriods.workspaceId, leaderboardSnapshots.workspaceId), eq(scorePeriods.id, leaderboardSnapshots.scorePeriodId)))
    .where(and(eq(leaderboardSnapshots.workspaceId, ctx.workspaceId), eq(scorePeriods.periodStart, period.start), eq(scorePeriods.periodEnd, period.end)));
  if (!snap) return empty;
  const entries = snap.entries as LeaderboardEntryJson[];
  const me = data.people.find((p) => p.userId === ctx.userId);
  const visible = entries.length >= LEADERBOARD_MIN_PEOPLE;
  const mine = me ? entries.find((e) => e.personId === me.id) : undefined;
  const showScore = data.settings.showOwnBreakdown || can(ctx.role, "score.viewOthers");
  const ids = entries.map((e) => e.personId);
  const names = new Map(
    (ids.length ? await tx.select({ id: people.id, name: people.displayName }).from(people).where(and(eq(people.workspaceId, ctx.workspaceId), inArray(people.id, ids))) : []).map((p) => [p.id, p.name]),
  );
  return {
    month,
    available: true,
    visible,
    frozenAt: snap.frozenAt.toISOString(),
    eligible: entries.length,
    rows: visible
      ? entries.map((e) => ({ ...e, score: showScore ? e.score : Number.NaN, displayName: names.get(e.personId) ?? "Unknown", isYou: e.personId === me?.id }))
      : [],
    you: mine
      ? { ranked: true, message: null }
      : { ranked: false, message: "You are not ranked this month: fewer than 5 tasks counted, so there is not enough data." },
    method: leaderboardMethod(snap.specVersion, snap.shrinkage as Record<RateComponentKey, ShrinkageInfo> | null),
  };
}

type RateComponentKey = "delivery" | "reliability" | "quality";

/** How a stored board was ranked: shrunk rates from 1.3.0 on (12.1), raw component values before. */
export function leaderboardMethod(specVersion: string | null, shrinkage: Record<RateComponentKey, ShrinkageInfo> | null): LeaderboardMethodDTO {
  if (specVersion === null || shrinkage === null) {
    return {
      specVersion,
      shrinkage: null,
      text: "Frozen before rates were adjusted for the amount of evidence: ranked on each person's raw component values.",
    };
  }
  const comps = (["delivery", "reliability", "quality"] as const).map((c) => {
    const i = shrinkage[c];
    return {
      component: c,
      label: COMPONENT_LABELS[c],
      applied: i?.applied ?? false,
      reason: i?.reason ?? null,
      teamRate: i?.team_rate ?? null,
      priorUnits: i?.prior_units ?? null,
      rule: i?.rule ?? null,
      people: i?.people ?? 0,
    };
  });
  const applied = comps.filter((c) => c.applied).map((c) => c.label);
  return {
    specVersion,
    shrinkage: comps,
    text: applied.length
      ? `${applied.join(", ")} are pulled toward the team's rate before ranking, more for people with fewer effort units, so a small month cannot top or sink the board by luck. Your own score is never adjusted.`
      : "Ranked on each person's component values; no rate needed adjusting this month.",
  };
}
export { periodMonth };
