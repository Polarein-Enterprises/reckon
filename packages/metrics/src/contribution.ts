/**
 * Difficulty-weighted effort value and task assessment (MATH_SPEC.md 25), project contribution, output per available
 * day and the organisation and project leaderboards (26). Mirrors math-ref/contribution.py exactly.
 *
 * Everything is computed from what Reckon records (tasks, status events, GitHub stats); optional inputs never lower a
 * number when missing.
 */
import { Calendar, dayNum, type CalendarInput } from "./calendar";
import { cycleTimeDays } from "./cycle-time";
import { categoryOf, cmpStr, earnsNow, effectiveDue, effortUnits, shareOf, type EffortProjectInput } from "./effort";
import { betaBinomialPrior } from "./leaderboard";
import { midRankPercentile } from "./percentile";
import { Rational, fmt1, frac, int, quantileType1, roundHalfEven } from "./rational";
import { Sfc32 } from "./rng";
import { LEAD_ROLES, scoreDetail } from "./score";
import type { CodeStats, Difficulty, TaskInput } from "./types";
import { largestRemainder, normStatus } from "./work";

const r = (n: number | bigint, d: number | bigint = 1) => Rational.of(n, d);

// ------------------------------------------------------------------ 25 constants
export const FACTORS = ["scope", "novelty", "skill", "iteration", "coordination", "risk"] as const;
const DIFFICULTY_FACTORS = ["novelty", "skill", "iteration", "coordination", "risk"] as const;
export const SCOPE_MULT: Record<number, Rational> = { 1: r(4, 25), 2: r(2, 5), 3: r(1), 4: r(5, 2), 5: r(25, 4) };
export const FACTOR_STEP: Record<(typeof DIFFICULTY_FACTORS)[number], Rational> = {
  novelty: r(6, 5),
  skill: r(6, 5),
  iteration: r(5, 4),
  coordination: r(11, 10),
  risk: r(11, 10),
};
export const AI_MULT: Record<string, Rational> = { none: r(1), partial: r(3, 4), heavy: r(1, 2) };
export const EXPECTED_ROUNDS: Record<number, number> = { 1: 0, 2: 1, 3: 2, 4: 4, 5: 7 };
export const SUGGESTED_INDEX: readonly [Rational, Rational] = [r(1, 2), r(2)];
export const SUGGESTED_PRIOR: readonly [Rational, Rational] = [r(1, 4), r(4)];
export const TIME_WEIGHT = { lead: r(1, 4), suggested: r(1, 2) } as const;
export const PACE_MIN_TASKS = 5;
export const CODE_STEP = r(1, 8);
export const UNLINKED_STEP = r(1, 16);
export const CODE_MIN_TASKS = 5;
const TYPICAL_CU = 300;
export const BANDS = ["very_light", "light", "standard", "hard", "very_hard", "unrated"] as const;
export type DifficultyBand = (typeof BANDS)[number];
const BAND_LIMITS: [DifficultyBand, Rational][] = [
  ["very_light", r(1, 2)],
  ["light", r(3, 4)],
  ["standard", r(4, 3)],
  ["hard", r(2)],
];
export const LATE_PENALTY = 15;
export const REWORK_PENALTY = 25;
const ASSESS_WEIGHTS = { timeline: 40, rework: 30 };
const ASSESS_BANDS: [number, number][] = [
  [90, 5],
  [75, 4],
  [60, 3],
  [40, 2],
];

// ------------------------------------------------------------------ 26 constants
export const BOARD_COMPONENTS = ["output", "difficulty", "reliability", "quality", "collaboration"] as const;
export type BoardComponent = (typeof BOARD_COMPONENTS)[number];
export type BoardWeights = Record<BoardComponent, number>;
export const BOARD_WEIGHTS: BoardWeights = { output: 40, difficulty: 10, reliability: 25, quality: 15, collaboration: 10 };
export const BOARD_MIN_TASKS = 5;
export const BOARD_MIN_DAYS = 10;
export const BOARD_MIN_PEOPLE = 5;
export const BOARD_MIN_FAMILY = 5;
const SHRINK_MIN_PEOPLE = 5;
export const PRIOR_FLOOR_DAYS = r(5);
export const BOARD_DRAWS = 400;
const HELP_TARGET = 4;
const TWO32 = 1n << 32n;
const CODE_KEYS = ["additions", "deletions", "generated_lines", "files", "commits", "prs_merged"] as const;

// ------------------------------------------------------------------ public types
export interface ContributionProject extends EffortProjectInput {
  id: string;
  /** Per-person GitHub stats of commits on the project's repos with no task key (26.1). */
  code_unlinked?: Record<string, CodeStats> | null;
}

export interface EffortContext {
  /** Section 10/21 units used when the task has no rubric (default 300). */
  fallback_cu?: number;
  calendar?: CalendarInput;
  /** The assignee's pace, working days per typical task (`"n/d"`), from 25.4. */
  person_pace?: string | null;
  /** The project's median hand-written lines per scope unit (`"n/d"`), from 25.5. */
  code_baseline?: string | null;
}

export interface EffortEvidence {
  cycle_days: number | null;
  person_pace: string | null;
  time_surprise: string | null;
  time_signal: string | null;
  time_weight: string;
  time_factor: string;
  time_reason: "no_cycle_time" | "shared_task" | "no_pace" | null;
  code_lines: number;
  code_signal: string | null;
  code_factor: string;
  code_reason: "no_code" | "no_hand_written_lines" | "ai_heavy" | "no_baseline" | null;
}

export interface EffortValue {
  basis: "difficulty" | "units";
  difficulty_source: "lead" | "suggested" | "absent";
  /** Hundredths of an effort unit (300 = one typical task). */
  effort_cu: number;
  effort: string;
  /** Scope x difficulty index x AI after the bounds on suggestions; 1 = a typical task. */
  prior: string | null;
  prior_clamped: boolean;
  difficulty_index: string | null;
  difficulty_posterior: string | null;
  band: DifficultyBand;
  multiplier_parts: Record<string, string> | null;
  evidence_factor: string | null;
  evidence: EffortEvidence | null;
}

export interface TaskAssessment {
  done: boolean;
  provisional: boolean;
  due: string | null;
  days_late: number | null;
  timeline: number | null;
  bounces: number;
  reopens: number;
  revisions: number | null;
  rounds: number;
  expected_rounds: number;
  excess_rounds: number;
  rework: number;
  score: string;
  score_display: number;
  band_1_5: number;
  not_scored: "timeline_no_due_date"[];
}

export interface ContributionInput {
  schema?: "reckon.contribution.v1";
  project: ContributionProject;
  /** Other projects of the workspace, used only for each person's pace (25.4). */
  context_projects?: EffortProjectInput[];
  as_of: string;
  as_of_at: string;
  calendar?: CalendarInput;
  lead_roles?: string[];
  period?: { start: string; end: string } | null;
  /** Members to list even with nothing assigned. */
  people?: string[];
}

type CodeSums = Record<(typeof CODE_KEYS)[number] | "hand_lines", number>;

export interface ContributionPerson {
  person_id: string;
  earned_cu: number;
  planned_cu: number;
  rated_cu: number;
  tasks_done: number;
  unlinked_code_bonus_cu: number;
  by_difficulty_band: Record<DifficultyBand, number>;
  evidence: { code: CodeSums; code_unlinked: CodeSums; rework_rounds: number };
  share: string | null;
  percent: number | null;
  expected_share: string | null;
  expected_percent: number | null;
  confidence: "low" | "medium" | "high";
  pace: { tasks: number; days_per_typical_task: string | null; vs_workspace: string | null; check: "ok" | "review" | null };
}

export interface ContributionResult {
  schema: "reckon.contribution_result.v1";
  project_id: string;
  available: boolean;
  reason: "no_delivered_work" | null;
  totals: {
    total_cu: number;
    planned_cu: number;
    unassigned_cu: number;
    tasks_done: number;
    rated_tasks: number;
    rated_cu: number;
    by_difficulty_band: Record<DifficultyBand, number>;
    code_baseline: string | null;
    code_baseline_tasks: number;
    workspace_pace: string | null;
    pace_tasks: number;
  };
  people: ContributionPerson[];
  tasks: { task_id: string; assignees: string[]; effort: EffortValue; assessment: TaskAssessment }[];
  waiting_24h: string[];
}

export interface BoardInput {
  schema?: "reckon.org_leaderboard.v1" | "reckon.project_leaderboard.v1";
  period: { start: string; end: string };
  as_of: string;
  as_of_at: string;
  calendar?: CalendarInput;
  lead_roles?: string[];
  projects: (EffortProjectInput & { id: string })[];
  /** `available_days` defaults to the working days of the period up to as_of. */
  people: { id: string; available_days?: number | null; role_family?: string | null }[];
  /** Category id -> role family (e.g. build -> engineering). */
  category_families?: Record<string, string>;
  weights?: BoardWeights;
  min_tasks?: number;
  min_days?: number;
  min_people?: number;
  min_family?: number;
  shrinkage?: boolean;
  draws?: number;
}

export interface ProjectBoardInput extends BoardInput {
  project_id: string;
}

export interface BoardInterval {
  available: boolean;
  reason: "not_eligible" | null;
  level: "4/5";
  draws: number;
  seed: string | null;
  lo: string | null;
  hi: string | null;
  lo_display: number | null;
  hi_display: number | null;
  text: string | null;
}

export interface BoardRow {
  person_id: string;
  rank: number | null;
  score_0_100: string | null;
  score_display: number | null;
  interval_80: BoardInterval;
  components: Record<BoardComponent, string | null>;
  component_values: Record<BoardComponent, string | null>;
  normalised_by: "role_family" | "org" | null;
  group: string | null;
  role_family: string | null;
  role_family_source: "set" | "categories" | null;
  eligible: boolean;
  reason: "too_few_tasks" | "too_few_available_days" | null;
  tasks_counted: number;
  available_days: number;
  delivered_cu: number;
  help_given: number;
  output_per_day: string | null;
  output_display: string | null;
  efficiency_per_day: string | null;
  efficiency_display: string | null;
}

export interface BoardShrinkage {
  applied: boolean;
  reason: "disabled" | "no_values" | null;
  rate: string | null;
  prior: string | null;
  rule: string | null;
  people: number;
}

export interface BoardGroup {
  key: string;
  normalised_by: "role_family" | "org";
  role_family: string | null;
  people: string[];
  shrinkage: Record<"output" | "reliability" | "quality", BoardShrinkage>;
}

export interface BoardResult {
  schema: "reckon.org_leaderboard_result.v1" | "reckon.project_leaderboard_result.v1";
  period: { start: string; end: string };
  as_of: string;
  weights: BoardWeights;
  eligible: number;
  visible: boolean;
  period_elapsed: string;
  groups: BoardGroup[];
  rows: BoardRow[];
  project_id?: string;
}

// ------------------------------------------------------------------ 25 helpers

/** log2 interpolated linearly between powers of two (Mitchell 1962), exact for rationals >= 1. */
export function lg(x: Rational): Rational {
  if (x.lt(1)) throw new RangeError("lg needs x >= 1");
  let k = 0;
  let p = 1n;
  while (x.ge(2n * p)) {
    p *= 2n;
    k++;
  }
  return x.div(p).add(k - 1);
}

/** Signed lg: lg(q) for q >= 1, -lg(1/q) below. */
export function slg(q: Rational): Rational {
  return q.ge(1) ? lg(q) : lg(Rational.ONE.div(q)).neg();
}

function clamp(x: Rational, lo: Rational, hi: Rational): Rational {
  return x.lt(lo) ? lo : x.gt(hi) ? hi : x;
}

/** 1 + w s for s >= 0, 1 / (1 - w s) below. */
export function symFactor(w: Rational, s: Rational): Rational {
  return s.ge(0) ? w.mul(s).add(1) : Rational.ONE.div(Rational.ONE.sub(w.mul(s)));
}

function checkInt(x: unknown, name: string, lo = 0, hi?: number): number {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < lo || (hi !== undefined && x > hi)) {
    throw new RangeError(`${name} must be an integer in [${lo}, ${hi ?? ""}]`);
  }
  return x;
}

function rubric(t: TaskInput): { dif: Difficulty | null; source: "lead" | "suggested" | "absent" } {
  const dif = t.difficulty;
  if (dif === null || dif === undefined) return { dif: null, source: "absent" };
  const keys = Object.keys(dif);
  if (typeof dif !== "object" || keys.length !== FACTORS.length || !FACTORS.every((k) => keys.includes(k))) {
    throw new RangeError(`task ${t.id}: difficulty needs exactly ${FACTORS.join(", ")}`);
  }
  for (const k of FACTORS) checkInt(dif[k], `difficulty.${k}`, 1, 5);
  return { dif, source: t.difficulty_source === "lead" ? "lead" : "suggested" };
}

function aiOf(t: TaskInput): string {
  const a = t.ai_leverage;
  if (a === null || a === undefined) return "none";
  if (!(a in AI_MULT)) throw new RangeError(`task ${t.id}: unknown ai_leverage ${String(a)}`);
  return a;
}

function statLines(c: CodeStats): number {
  const a = checkInt(c.additions ?? 0, "additions");
  const d = checkInt(c.deletions ?? 0, "deletions");
  const g = checkInt(c.generated_lines ?? 0, "generated_lines");
  return Math.max(0, a + d - g);
}

function handLines(t: TaskInput): number {
  const code = t.code ?? {};
  let n = 0;
  for (const pid of Object.keys(code).sort(cmpStr)) n += statLines(code[pid] as CodeStats);
  return n;
}

function hasCode(t: TaskInput): boolean {
  return !!t.code && Object.keys(t.code).length > 0;
}

function bandOf(index: Rational | null): DifficultyBand {
  if (index === null) return "unrated";
  for (const [name, lim] of BAND_LIMITS) if (index.lt(lim)) return name;
  return "very_hard";
}

interface Prior {
  dif: Difficulty;
  source: "lead" | "suggested";
  parts: [string, Rational][];
  scope: Rational;
  index: Rational;
  prior: Rational;
  clamped: boolean;
}

function priorOf(t: TaskInput): Prior | null {
  const { dif, source } = rubric(t);
  if (dif === null || source === "absent") return null;
  const scope = SCOPE_MULT[dif.scope] as Rational;
  const parts: [string, Rational][] = [["scope", scope]];
  let index = Rational.ONE;
  for (const k of DIFFICULTY_FACTORS) {
    const m = powInt(FACTOR_STEP[k], dif[k] - 3);
    parts.push([k, m]);
    index = index.mul(m);
  }
  const ai = AI_MULT[aiOf(t)] as Rational;
  parts.push(["ai", ai]);
  let clamped = false;
  if (source === "suggested") {
    const ci = clamp(index, SUGGESTED_INDEX[0], SUGGESTED_INDEX[1]);
    clamped = !ci.eq(index);
    index = ci;
  }
  let prior = scope.mul(index).mul(ai);
  if (source === "suggested") {
    const cp = clamp(prior, SUGGESTED_PRIOR[0], SUGGESTED_PRIOR[1]);
    clamped = clamped || !cp.eq(prior);
    prior = cp;
  }
  // 25.5: the scope multiplier the (bounded) prior implies; equals SCOPE_MULT unless the prior bound acted
  return { dif, source, parts, scope: prior.div(index.mul(ai)), index, prior, clamped };
}

function powInt(x: Rational, e: number): Rational {
  let out = Rational.ONE;
  const b = e >= 0 ? x : Rational.ONE.div(x);
  for (let i = 0; i < Math.abs(e); i++) out = out.mul(b);
  return out;
}

function cycleOf(t: TaskInput, cal: Calendar): number | null {
  if (t.status !== "done" || !t.completed_date || !t.started_date) return null;
  return cycleTimeDays(cal, dayNum(t.started_date), dayNum(t.completed_date));
}

function soloOf(t: TaskInput): string | null {
  const a = [...new Set(t.assignees ?? [])];
  return a.length === 1 ? (a[0] as string) : null;
}

function effortValueImpl(
  t: TaskInput,
  fallbackCu: number,
  cal: Calendar,
  pace: Rational | null,
  baseline: Rational | null,
): EffortValue {
  const pr = priorOf(t);
  if (pr === null) {
    return {
      basis: "units",
      difficulty_source: "absent",
      effort_cu: fallbackCu,
      effort: r(fallbackCu).toString(),
      prior: null,
      prior_clamped: false,
      difficulty_index: null,
      difficulty_posterior: null,
      band: "unrated",
      multiplier_parts: null,
      evidence_factor: null,
      evidence: null,
    };
  }
  const cyc = cycleOf(t, cal);
  let q: Rational | null = null;
  let s: Rational | null = null;
  let tReason: EffortEvidence["time_reason"] = null;
  if (cyc === null) tReason = "no_cycle_time";
  else if (soloOf(t) === null) tReason = "shared_task";
  else if (pace === null) tReason = "no_pace";
  else {
    q = r(cyc).div(pace.mul(pr.prior));
    s = clamp(slg(q), r(-1), r(1));
  }
  const w = TIME_WEIGHT[pr.source];
  const mTime = s === null ? Rational.ONE : symFactor(w, s);
  const lines = handLines(t);
  let cSig: Rational | null = null;
  let cReason: EffortEvidence["code_reason"] = null;
  if (!hasCode(t)) cReason = "no_code";
  else if (lines === 0) cReason = "no_hand_written_lines";
  else if (aiOf(t) === "heavy") cReason = "ai_heavy";
  else if (baseline === null) cReason = "no_baseline";
  else cSig = clamp(lg(r(lines).div(pr.scope).div(baseline).add(1)).sub(1), Rational.ZERO, Rational.ONE);
  const eCode = CODE_STEP.mul(cSig ?? Rational.ZERO).add(1);
  const ev = mTime.mul(eCode);
  const exact = pr.prior.mul(TYPICAL_CU).mul(ev);
  const post = pr.index.mul(mTime);
  const parts: Record<string, string> = {};
  for (const [k, v] of pr.parts) parts[k] = v.toString();
  return {
    basis: "difficulty",
    difficulty_source: pr.source,
    effort_cu: roundHalfEven(exact),
    effort: exact.toString(),
    prior: pr.prior.toString(),
    prior_clamped: pr.clamped,
    difficulty_index: pr.index.toString(),
    difficulty_posterior: post.toString(),
    band: bandOf(post),
    multiplier_parts: parts,
    evidence_factor: ev.toString(),
    evidence: {
      cycle_days: cyc,
      person_pace: frac(pace),
      time_surprise: frac(q),
      time_signal: frac(s),
      time_weight: w.toString(),
      time_factor: mTime.toString(),
      time_reason: tReason,
      code_lines: lines,
      code_signal: frac(cSig),
      code_factor: eCode.toString(),
      code_reason: cReason,
    },
  };
}

/**
 * 25.6: effort of one task in hundredths of an effort unit. Tasks without a rubric keep `ctx.fallback_cu` (their
 * section 10/21 units). `person_pace` and `code_baseline` come from the project (see `projectContribution`).
 */
export function effortValue(task: TaskInput, ctx: EffortContext = {}): EffortValue {
  return effortValueImpl(
    task,
    ctx.fallback_cu ?? TYPICAL_CU,
    new Calendar(ctx.calendar ?? {}),
    ctx.person_pace === null || ctx.person_pace === undefined ? null : Rational.from(ctx.person_pace),
    ctx.code_baseline === null || ctx.code_baseline === undefined ? null : Rational.from(ctx.code_baseline),
  );
}

// ------------------------------------------------------------------ 25.4 pace

function exactMedian(vals: Rational[]): Rational {
  const v = [...vals].sort((a, b) => a.cmp(b));
  const n = v.length;
  return n % 2 ? (v[(n - 1) / 2] as Rational) : (v[n / 2 - 1] as Rational).add(v[n / 2] as Rational).div(2);
}

function workItems(p: EffortProjectInput): TaskInput[] {
  return p.tasks.filter((t) => (t.parent_id ?? null) === null && t.status !== "cancelled");
}

interface Paces {
  people: Map<string, { tasks: number; pace: Rational | null }>;
  workspace: Rational | null;
  tasks: number;
}

function paces(projects: readonly EffortProjectInput[], cal: Calendar): Paces {
  const per = new Map<string, Rational[]>();
  for (const pj of projects) {
    for (const t of workItems(pj)) {
      const pr = priorOf(t);
      const cyc = cycleOf(t, cal);
      const who = soloOf(t);
      if (pr === null || cyc === null || who === null) continue;
      const list = per.get(who) ?? [];
      list.push(r(cyc).div(pr.prior));
      per.set(who, list);
    }
  }
  const all: Rational[] = [];
  const people = new Map<string, { tasks: number; pace: Rational | null }>();
  for (const [p, v] of per) {
    all.push(...v);
    people.set(p, { tasks: v.length, pace: v.length >= PACE_MIN_TASKS ? exactMedian(v) : null });
  }
  return { people, workspace: all.length ? exactMedian(all) : null, tasks: all.length };
}

interface ProjectEffort {
  baseline: Rational | null;
  baselineTasks: number;
  values: Map<string, EffortValue>;
}

function projectEffort(project: EffortProjectInput, pc: Paces, cal: Calendar): ProjectEffort {
  const items = workItems(project);
  const units = effortUnits(project).units_cu;
  const dens: Rational[] = [];
  for (const t of items) {
    const pr = priorOf(t);
    if (t.status === "done" && pr !== null && aiOf(t) !== "heavy" && handLines(t) > 0) dens.push(r(handLines(t)).div(pr.scope));
  }
  const baseline = dens.length >= CODE_MIN_TASKS ? exactMedian(dens) : null;
  const values = new Map<string, EffortValue>();
  for (const t of items) {
    const who = soloOf(t);
    const pace = who === null ? null : (pc.people.get(who)?.pace ?? null);
    values.set(t.id, effortValueImpl(t, units[t.id] as number, cal, pace, baseline));
  }
  return { baseline, baselineTasks: dens.length, values };
}

// ------------------------------------------------------------------ 25.7 task assessment

function reworkRounds(pj: EffortProjectInput, t: TaskInput) {
  let bounces = 0;
  let reopens = 0;
  for (const e of pj.events ?? []) {
    if (e.task_id !== t.id || e.type !== "status") continue;
    const f = normStatus(e.from);
    const to = normStatus(e.to);
    if (f === "in_review" && to !== "in_review" && to !== "done" && to !== "cancelled") bounces++;
    else if (f === "done" && to !== "done" && to !== "cancelled") reopens++;
  }
  const rev = t.revisions ?? null;
  if (rev !== null) checkInt(rev, "revisions");
  return { bounces, reopens, revisions: rev, rounds: Math.max(bounces + reopens, rev ?? 0) };
}

function assess(pj: EffortProjectInput, t: TaskInput, asOf: string, cal: Calendar, leadRoles: readonly string[]): TaskAssessment {
  const pr = priorOf(t);
  const done = t.status === "done" && !!t.completed_date;
  const due = effectiveDue(pj, t, leadRoles);
  let late: number | null = null;
  let tl: number | null = null;
  if (due !== null) {
    late = cal.between(dayNum(due), dayNum(done ? (t.completed_date as string) : asOf));
    tl = Math.max(0, 100 - LATE_PENALTY * late);
  }
  const rr = reworkRounds(pj, t);
  const expected = pr ? (EXPECTED_ROUNDS[pr.dif.iteration] as number) : 0;
  const excess = Math.max(0, rr.rounds - expected);
  const rw = Math.max(0, 100 - REWORK_PENALTY * excess);
  let ws = ASSESS_WEIGHTS.rework;
  let num = ASSESS_WEIGHTS.rework * rw;
  if (tl !== null) {
    ws += ASSESS_WEIGHTS.timeline;
    num += ASSESS_WEIGHTS.timeline * tl;
  }
  const score = r(num, ws);
  let band = 1;
  for (const [lim, b] of ASSESS_BANDS) {
    if (score.ge(lim)) {
      band = b;
      break;
    }
  }
  return {
    done,
    provisional: !done,
    due,
    days_late: late,
    timeline: tl,
    ...rr,
    expected_rounds: expected,
    excess_rounds: excess,
    rework: rw,
    score: score.toString(),
    score_display: roundHalfEven(score),
    band_1_5: band,
    not_scored: tl !== null ? [] : ["timeline_no_due_date"],
  };
}

/** 25.7: timeliness against the lead-set baseline and rework beyond the expected rounds, for one task. */
export function taskAssessment(inp: {
  project: EffortProjectInput;
  task_id: string;
  as_of: string;
  calendar?: CalendarInput;
  lead_roles?: string[];
}): TaskAssessment {
  const t = inp.project.tasks.find((x) => x.id === inp.task_id);
  if (!t) throw new RangeError(`unknown task ${inp.task_id}`);
  return assess(inp.project, t, inp.as_of, new Calendar(inp.calendar ?? {}), inp.lead_roles ?? LEAD_ROLES);
}

// ------------------------------------------------------------------ 26.1 project contribution

function codeSums(): CodeSums {
  return { additions: 0, deletions: 0, generated_lines: 0, files: 0, commits: 0, prs_merged: 0, hand_lines: 0 };
}

function bandSums(): Record<DifficultyBand, number> {
  return { very_light: 0, light: 0, standard: 0, hard: 0, very_hard: 0, unrated: 0 };
}

function addCode(into: CodeSums, c: CodeStats): void {
  for (const k of CODE_KEYS) into[k] += checkInt(c[k] ?? 0, k);
  into.hand_lines += statLines(c);
}

type Row = Omit<ContributionPerson, "share" | "percent" | "expected_share" | "expected_percent" | "confidence" | "pace">;

/** 26.1: each person's difficulty-weighted share of what a project delivered, next to their share of its planned work. */
export function projectContribution(inp: ContributionInput): ContributionResult {
  const pj = inp.project;
  const cal = new Calendar(inp.calendar ?? {});
  const leadRoles = inp.lead_roles ?? LEAD_ROLES;
  const per = inp.period ?? null;
  const p0 = per ? dayNum(per.start) : 0;
  const p1 = per ? dayNum(per.end) : 0;
  const pc = paces([pj, ...(inp.context_projects ?? []).filter((x) => x.id !== pj.id)], cal);
  const pe = projectEffort(pj, pc, cal);
  const rows = new Map<string, Row>();
  const row = (pid: string): Row => {
    let x = rows.get(pid);
    if (!x) {
      x = {
        person_id: pid,
        earned_cu: 0,
        planned_cu: 0,
        rated_cu: 0,
        tasks_done: 0,
        unlinked_code_bonus_cu: 0,
        by_difficulty_band: bandSums(),
        evidence: { code: codeSums(), code_unlinked: codeSums(), rework_rounds: 0 },
      };
      rows.set(pid, x);
    }
    return x;
  };
  for (const pid of inp.people ?? []) row(pid);
  const totBand = bandSums();
  let unassigned = 0;
  let nDone = 0;
  let ratedTasks = 0;
  let ratedCu = 0;
  const waiting: string[] = [];
  const taskRows: ContributionResult["tasks"] = [];
  for (const t of [...workItems(pj)].sort((a, b) => cmpStr(a.id, b.id))) {
    const ev = pe.values.get(t.id) as EffortValue;
    const cu = ev.effort_cu;
    const assignees = [...new Set(t.assignees ?? [])].sort(cmpStr);
    for (const pid of assignees) row(pid).planned_cu += shareOf(cu, assignees, pid);
    if (t.status !== "done" || !t.completed_date) continue;
    const cd = dayNum(t.completed_date);
    if (per && !(p0 <= cd && cd <= p1)) continue;
    const el = earnsNow(pj, t, inp.as_of_at);
    if (!el.eligible) {
      if (el.reason === "waiting_24h") waiting.push(t.id);
      continue;
    }
    const a = assess(pj, t, inp.as_of, cal, leadRoles);
    taskRows.push({ task_id: t.id, assignees, effort: ev, assessment: a });
    nDone++;
    const rated = ev.basis === "difficulty";
    if (rated) ratedTasks++;
    if (assignees.length === 0) {
      unassigned += cu;
      continue;
    }
    totBand[ev.band] += cu;
    if (rated) ratedCu += cu;
    for (const pid of assignees) {
      const s = shareOf(cu, assignees, pid);
      const x = row(pid);
      x.earned_cu += s;
      x.tasks_done++;
      x.by_difficulty_band[ev.band] += s;
      if (rated) x.rated_cu += s;
      x.evidence.rework_rounds += a.rounds;
      const c = t.code?.[pid];
      if (c) addCode(x.evidence.code, c);
    }
  }
  const unlinked = pj.code_unlinked ?? {};
  for (const pid of Object.keys(unlinked).sort(cmpStr)) {
    const c = unlinked[pid] as CodeStats;
    const x = row(pid);
    addCode(x.evidence.code_unlinked, c);
    const lines = statLines(c);
    if (lines > 0 && x.earned_cu > 0 && pe.baseline !== null) {
      const dens = r(lines * TYPICAL_CU, x.earned_cu);
      const sig = clamp(lg(dens.div(pe.baseline).add(1)).sub(1), Rational.ZERO, Rational.ONE);
      x.unlinked_code_bonus_cu = roundHalfEven(UNLINKED_STEP.mul(sig).mul(x.earned_cu));
      x.earned_cu += x.unlinked_code_bonus_cu;
    }
  }
  let total = 0;
  let planned = 0;
  for (const x of rows.values()) {
    total += x.earned_cu;
    planned += x.planned_cu;
  }
  const sortedIds = [...rows.keys()].sort(cmpStr);
  const pct = total
    ? largestRemainder(sortedIds.map((id) => [id, r((rows.get(id) as Row).earned_cu, total)] as [string, Rational]))
    : {};
  const epct = planned
    ? largestRemainder(sortedIds.map((id) => [id, r((rows.get(id) as Row).planned_cu, planned)] as [string, Rational]))
    : {};
  const ws = pc.workspace;
  const people: ContributionPerson[] = [];
  for (const [pid, x] of rows) {
    const conf = x.tasks_done < BOARD_MIN_TASKS ? "low" : 2 * x.rated_cu < x.earned_cu ? "medium" : "high";
    const pp = pc.people.get(pid) ?? { tasks: 0, pace: null };
    const ratio = pp.pace !== null && ws !== null ? pp.pace.div(ws) : null;
    people.push({
      ...x,
      share: total ? r(x.earned_cu, total).toString() : null,
      percent: total ? (pct[pid] as number) : null,
      expected_share: planned ? r(x.planned_cu, planned).toString() : null,
      expected_percent: planned ? (epct[pid] as number) : null,
      confidence: conf,
      pace: {
        tasks: pp.tasks,
        days_per_typical_task: frac(pp.pace),
        vs_workspace: frac(ratio),
        check: ratio === null ? null : ratio.lt(r(1, 2)) || ratio.gt(2) ? "review" : "ok",
      },
    });
  }
  people.sort((a, b) => b.earned_cu - a.earned_cu || cmpStr(a.person_id, b.person_id));
  return {
    schema: "reckon.contribution_result.v1",
    project_id: pj.id,
    available: total > 0,
    reason: total ? null : "no_delivered_work",
    totals: {
      total_cu: total,
      planned_cu: planned,
      unassigned_cu: unassigned,
      tasks_done: nDone,
      rated_tasks: ratedTasks,
      rated_cu: ratedCu,
      by_difficulty_band: totBand,
      code_baseline: frac(pe.baseline),
      code_baseline_tasks: pe.baselineTasks,
      workspace_pace: frac(ws),
      pace_tasks: pc.tasks,
    },
    people,
    tasks: taskRows,
    waiting_24h: waiting,
  };
}

// ------------------------------------------------------------------ 26.3 gamma-Poisson prior

/**
 * Method-of-moments gamma prior for rates (Marshall 1991) with a compound-Poisson sampling term: m = sum y / T,
 * s2 = sum t (y/t - m)^2 / T, v = s2 - m phi k / T, strength b = m / v days, capped at T, floored at 5 days.
 */
export function gammaPoissonPrior(days: readonly number[], y: readonly Rational[], phi: () => Rational): { m: Rational; b: Rational; rule: string } {
  const k = days.length;
  const T = days.reduce((a, b) => a + b, 0);
  let Y = Rational.ZERO;
  for (const v of y) Y = Y.add(v);
  const m = Y.div(T);
  if (k < SHRINK_MIN_PEOPLE) return { m, b: PRIOR_FLOOR_DAYS, rule: "floor_fewer_than_5_people" };
  if (m.isZero()) return { m, b: PRIOR_FLOOR_DAYS, rule: "floor_no_variation" };
  let s2 = Rational.ZERO;
  for (let i = 0; i < k; i++) {
    const t = days[i] as number;
    const dev = (y[i] as Rational).div(t).sub(m);
    s2 = s2.add(dev.mul(dev).mul(t));
  }
  s2 = s2.div(T);
  const v = s2.sub(m.mul(phi()).mul(k).div(T));
  let b: Rational;
  let rule: string;
  if (v.le(0)) {
    b = r(T);
    rule = "cap_no_excess_variance";
  } else {
    b = m.div(v);
    rule = "moments";
    if (b.gt(T)) {
      b = r(T);
      rule = "cap_team_days";
    }
  }
  if (b.lt(PRIOR_FLOOR_DAYS)) {
    b = PRIOR_FLOOR_DAYS;
    rule = "floor";
  }
  return { m, b, rule };
}

// ------------------------------------------------------------------ 26.2-26.5 leaderboards

interface BRow {
  e: bigint;
  project_id: string;
  idx: Rational | null;
  inD: boolean;
  inT: boolean;
  kept: boolean;
  tl: bigint;
  rw: bigint;
}

interface Sums {
  D: Rational;
  K: Rational;
  T: Rational;
  TL: Rational;
  QS: Rational;
  R: Rational;
  RI: Rational;
}

interface Person extends Sums {
  id: string;
  rows: BRow[];
  days: number;
  family: string | null;
  familySource: "set" | "categories" | null;
  help: number;
  tasks: number;
  collab: Rational;
  lden: bigint;
  idxNum: (bigint | null)[];
  reason: BoardRow["reason"];
  group: string;
}

interface GroupPriors {
  output: { applied: boolean; reason?: "disabled"; m?: Rational; b?: Rational; rule?: string; people: number };
  reliability: { applied: boolean; reason?: "disabled" | "no_values"; mu?: Rational; M?: Rational; rule?: string; people: number };
  quality: { applied: boolean; reason?: "disabled" | "no_values"; mu?: Rational; M?: Rational; rule?: string; people: number };
}

type Vals = Record<BoardComponent, Rational | null>;

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** Weighted sums in effort units: integer weights `w`, divided by `scale`. */
function sums(p: { rows: BRow[]; lden: bigint; idxNum: (bigint | null)[] }, w: readonly bigint[], scale: bigint): Sums {
  let D = 0n;
  let K = 0n;
  let T = 0n;
  let R = 0n;
  let TL = 0n;
  let QS = 0n;
  let RI = 0n;
  p.rows.forEach((row, i) => {
    const x = (w[i] as bigint) * row.e;
    if (row.inD) {
      D += x;
      QS += x * row.rw;
      if (row.kept) K += x;
      const n = p.idxNum[i] as bigint | null;
      if (n !== null) {
        R += x;
        RI += x * n;
      }
    }
    if (row.inT) {
      T += x;
      TL += x * row.tl;
    }
  });
  const s = 100n * scale;
  return {
    D: r(D, s),
    K: r(K, s),
    T: r(T, s),
    TL: r(TL, 100n * s),
    QS: r(QS, 100n * s),
    R: r(R, s),
    RI: r(RI, s * p.lden),
  };
}

function values(p: Sums & { days: number; collab: Rational }, g: GroupPriors): Vals {
  const o = g.output;
  const out = {} as Vals;
  out.output = o.applied
    ? p.D.add((o.b as Rational).mul(o.m as Rational)).div((o.b as Rational).add(p.days))
    : p.D.div(p.days);
  out.difficulty = p.R.isZero() ? null : p.RI.div(p.R);
  const pairs: ["reliability" | "quality", Rational, Rational][] = [
    ["reliability", p.TL, p.T],
    ["quality", p.QS, p.D],
  ];
  for (const [c, num, den] of pairs) {
    const gi = g[c];
    if (den.isZero()) out[c] = null;
    else if (gi.applied) out[c] = num.add((gi.M as Rational).mul(gi.mu as Rational)).div(den.add(gi.M as Rational)).mul(100);
    else out[c] = num.div(den).mul(100);
  }
  out.collaboration = p.collab;
  return out;
}

function groupPriors(members: Person[], shrink: boolean): GroupPriors {
  if (!shrink) {
    const off = { applied: false, reason: "disabled" as const, people: members.length };
    return { output: { ...off }, reliability: { ...off }, quality: { ...off } };
  }
  const phi = () => {
    let num = Rational.ZERO;
    let den = Rational.ZERO;
    for (const p of members)
      for (const row of p.rows)
        if (row.inD) {
          const x = r(row.e, 100);
          num = num.add(x.mul(x));
          den = den.add(x);
        }
    return num.div(den);
  };
  const o = gammaPoissonPrior(
    members.map((p) => p.days),
    members.map((p) => p.D),
    phi,
  );
  const g: GroupPriors = {
    output: { applied: true, m: o.m, b: o.b, rule: o.rule, people: members.length },
    reliability: { applied: false, people: 0 },
    quality: { applied: false, people: 0 },
  };
  const pairs: ["reliability" | "quality", (p: Person) => Rational, (p: Person) => Rational][] = [
    ["reliability", (p) => p.TL, (p) => p.T],
    ["quality", (p) => p.QS, (p) => p.D],
  ];
  for (const [c, num, den] of pairs) {
    const grp = members.filter((p) => !den(p).isZero());
    if (grp.length === 0) {
      g[c] = { applied: false, reason: "no_values", people: 0 };
      continue;
    }
    const { mu, m, rule } = betaBinomialPrior(grp.map(den), grp.map(num));
    g[c] = { applied: true, mu, M: m, rule, people: grp.length };
  }
  return g;
}

function groupOut(key: string, members: Person[], g: GroupPriors): BoardGroup {
  const sh = {} as BoardGroup["shrinkage"];
  for (const c of ["output", "reliability", "quality"] as const) {
    const i = g[c] as { applied: boolean; reason?: "disabled" | "no_values"; m?: Rational; b?: Rational; mu?: Rational; M?: Rational; rule?: string; people: number };
    if (!i.applied) sh[c] = { applied: false, reason: i.reason ?? null, rate: null, prior: null, rule: null, people: i.people };
    else {
      const [rate, prior] = c === "output" ? [i.m, i.b] : [i.mu, i.M];
      sh[c] = { applied: true, reason: null, rate: frac(rate), prior: frac(prior), rule: i.rule ?? null, people: i.people };
    }
  }
  return {
    key,
    normalised_by: key === "org" ? "org" : "role_family",
    role_family: key === "org" ? null : key.slice("family:".length),
    people: members.map((p) => p.id).sort(cmpStr),
    shrinkage: sh,
  };
}

function wscore(comp: Vals, weights: BoardWeights): Rational | null {
  let ws = 0;
  let num = Rational.ZERO;
  for (const c of BOARD_COMPONENTS) {
    const v = comp[c];
    if (v === null) continue;
    ws += weights[c];
    num = num.add(v.mul(weights[c]));
  }
  return ws ? num.div(ws) : null;
}

/** Mid-rank percentile of x among `sortedOthers` plus x itself (= midRankPercentile([...others, x], x)). */
function rankAgainst(sortedOthers: readonly Rational[], x: Rational): Rational {
  let lo = 0;
  let hi = sortedOthers.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sortedOthers[mid] as Rational).lt(x)) lo = mid + 1;
    else hi = mid;
  }
  const below = lo;
  let hi2 = sortedOthers.length;
  let lo2 = lo;
  while (lo2 < hi2) {
    const mid = (lo2 + hi2) >> 1;
    if ((sortedOthers[mid] as Rational).le(x)) lo2 = mid + 1;
    else hi2 = mid;
  }
  const equal = lo2 - below + 1;
  return r(2 * below + equal, 2).mul(100).div(sortedOthers.length + 1);
}

function helpGiven(inp: BoardInput, pid: string): number {
  const p0 = dayNum(inp.period.start);
  const hi = Math.min(dayNum(inp.period.end), dayNum(inp.as_of));
  const seen = new Set<string>();
  for (const pj of inp.projects) {
    const byId = new Map(pj.tasks.map((t) => [t.id, t] as const));
    for (const e of pj.events ?? []) {
      const t = byId.get(e.task_id);
      if (e.actor_id !== pid || !t) continue;
      const dn = dayNum(e.date);
      if (dn < p0 || dn > hi) continue;
      const who = new Set(t.assignees ?? []);
      if (who.size === 0 || who.has(pid)) continue;
      const review = e.type === "status" && normStatus(e.from) === "in_review" && normStatus(e.to) === "done";
      if (review || e.type === "unblocked") seen.add(`${review ? "r" : "b"}\u0000${pj.id}\u0000${t.id}`);
    }
  }
  return seen.size;
}

function interval(
  p: Person,
  inp: BoardInput,
  g: GroupPriors,
  others: Record<BoardComponent, Rational[]>,
  weights: BoardWeights,
  draws: number,
  sd: number,
): BoardInterval {
  const seed = `${p.id}|${inp.period.start}|${inp.as_of}|board-ci`;
  const n = p.rows.length;
  const nb = BigInt(n);
  const rng = new Sfc32(seed);
  const scores: Rational[] = [];
  const us = new Array<number>(Math.max(n - 1, 0));
  const w = new Array<bigint>(n);
  for (let k = 0; k < draws; k++) {
    for (let i = 0; i < n - 1; i++) us[i] = rng.nextU32();
    us.sort((a, b) => a - b);
    let prev = 0n;
    for (let i = 0; i < n; i++) {
      const cur = i < n - 1 ? BigInt(us[i] as number) : TWO32;
      w[i] = nb * (cur - prev);
      prev = cur;
    }
    const s = sums(p, w, TWO32);
    const v = values({ ...s, days: p.days, collab: p.collab }, g);
    const comp = {} as Vals;
    for (const c of BOARD_COMPONENTS) {
      const x = v[c];
      comp[c] = x === null ? null : rankAgainst(others[c], x);
    }
    scores.push(wscore(comp, weights) as Rational);
  }
  scores.sort((a, b) => a.cmp(b));
  const lo = quantileType1(scores, r(1, 10));
  const hi = quantileType1(scores, r(9, 10));
  const loD = Math.min(roundHalfEven(lo), sd);
  const hiD = Math.max(roundHalfEven(hi), sd);
  return {
    available: true,
    reason: null,
    level: "4/5",
    draws,
    seed,
    lo: lo.toString(),
    hi: hi.toString(),
    lo_display: loD,
    hi_display: hiD,
    text: `${sd} (likely ${loD}–${hiD})`,
  };
}

const NO_INTERVAL: BoardInterval = {
  available: false,
  reason: "not_eligible",
  level: "4/5",
  draws: 0,
  seed: null,
  lo: null,
  hi: null,
  lo_display: null,
  hi_display: null,
  text: null,
};

function nullComps(): Record<BoardComponent, string | null> {
  return { output: null, difficulty: null, reliability: null, quality: null, collaboration: null };
}

function board(inp: BoardInput, projectId: string | null): BoardResult {
  const cal = new Calendar(inp.calendar ?? {});
  const weights = inp.weights ?? BOARD_WEIGHTS;
  const minTasks = Math.trunc(inp.min_tasks ?? BOARD_MIN_TASKS);
  const minDays = Math.trunc(inp.min_days ?? BOARD_MIN_DAYS);
  const minPeople = Math.trunc(inp.min_people ?? BOARD_MIN_PEOPLE);
  const minFamily = Math.trunc(inp.min_family ?? BOARD_MIN_FAMILY);
  const shrink = inp.shrinkage ?? true;
  const draws = Math.trunc(inp.draws ?? BOARD_DRAWS);
  if (!(draws >= 1)) throw new RangeError("draws must be >= 1");
  const leadRoles = inp.lead_roles ?? LEAD_ROLES;
  const p0 = dayNum(inp.period.start);
  const p1 = dayNum(inp.period.end);
  const asOf = dayNum(inp.as_of);
  const plen = p1 - p0 + 1;
  const elapsed = r(Math.min(Math.max(Math.min(asOf, p1) - p0 + 1, 1), plen), plen);
  const projects = new Map(inp.projects.map((pj) => [pj.id, pj] as const));
  const pc = paces(inp.projects, cal);
  const efforts = new Map<string, ProjectEffort>();
  for (const [id, pj] of projects) efforts.set(id, projectEffort(pj, pc, cal));
  const famMap = inp.category_families ?? {};

  const ppl: Person[] = inp.people.map((person) => {
    const pid = person.id;
    const det = scoreDetail({
      person_id: pid,
      period: inp.period,
      as_of: inp.as_of,
      as_of_at: inp.as_of_at,
      calendar: inp.calendar ?? {},
      lead_roles: [...leadRoles],
      projects: inp.projects,
    });
    const days =
      person.available_days !== null && person.available_days !== undefined
        ? checkInt(person.available_days, "available_days")
        : cal.index(p0, Math.min(p1, asOf));
    const rows: BRow[] = [];
    const famCu = new Map<string, number>();
    for (const fr of det.rows) {
      const pj = projects.get(fr.project_id) as EffortProjectInput & { id: string };
      const t = pj.tasks.find((x) => x.id === fr.task_id) as TaskInput;
      const ev = (efforts.get(fr.project_id) as ProjectEffort).values.get(fr.task_id) as EffortValue;
      const e = shareOf(ev.effort_cu, t.assignees ?? [], pid);
      const a = assess(pj, t, inp.as_of, cal, leadRoles);
      rows.push({
        e: BigInt(e),
        project_id: fr.project_id,
        idx: ev.difficulty_posterior === null ? null : Rational.from(ev.difficulty_posterior),
        inD: fr.inD,
        inT: fr.inT,
        kept: fr.inD && a.excess_rounds === 0,
        tl: fr.inT ? BigInt(a.timeline as number) : 0n,
        rw: BigInt(a.rework),
      });
      const cat = categoryOf(t);
      const fam = cat !== null ? famMap[cat] : undefined;
      if (fr.inD && fam) famCu.set(fam, (famCu.get(fam) ?? 0) + e);
    }
    let family: string | null = null;
    let familySource: Person["familySource"] = null;
    if (person.role_family) {
      family = person.role_family;
      familySource = "set";
    } else if (famCu.size > 0) {
      family = [...famCu.entries()].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0]))[0]?.[0] as string;
      familySource = "categories";
    }
    let lden = 1n;
    for (const x of rows) if (x.idx !== null) lden = (lden * x.idx.d) / gcd(lden, x.idx.d);
    const idxNum = rows.map((x) => (x.idx === null ? null : (x.idx.n * lden) / x.idx.d));
    const help = helpGiven(inp, pid);
    const target = elapsed.mul(HELP_TARGET);
    const collab = (r(help).lt(target) ? r(help) : target).div(target).mul(100);
    const base = { rows, lden, idxNum };
    return {
      id: pid,
      rows,
      days,
      family,
      familySource,
      help,
      tasks: rows.length,
      collab,
      lden,
      idxNum,
      reason: null,
      group: "org",
      ...sums(base, rows.map(() => 1n), 1n),
    };
  });
  for (const p of ppl) {
    p.reason = p.tasks < minTasks ? "too_few_tasks" : p.days < minDays ? "too_few_available_days" : null;
  }
  const elig = ppl.filter((p) => p.reason === null);
  const famN = new Map<string, number>();
  for (const p of elig) if (p.family) famN.set(p.family, (famN.get(p.family) ?? 0) + 1);
  for (const p of elig) p.group = p.family && (famN.get(p.family) as number) >= minFamily ? `family:${p.family}` : "org";
  const groups = new Map<string, { members: Person[]; g: GroupPriors; v: Map<string, Vals> }>();
  for (const key of [...new Set(elig.map((p) => p.group))].sort(cmpStr)) {
    const members = key === "org" ? elig : elig.filter((p) => p.group === key);
    const g = groupPriors(members, shrink);
    const v = new Map<string, Vals>();
    for (const p of members) v.set(p.id, values(p, g));
    groups.set(key, { members, g, v });
  }
  const onBoard = new Set(
    ppl.filter((p) => projectId === null || p.rows.some((x) => x.project_id === projectId)).map((p) => p.id),
  );
  const scores = new Map<string, { s: Rational; comp: Vals }>();
  for (const p of elig) {
    const { members, v } = groups.get(p.group) as { members: Person[]; v: Map<string, Vals> };
    const comp = {} as Vals;
    for (const c of BOARD_COMPONENTS) {
      const pool: Rational[] = [];
      for (const q of members) {
        const y = (v.get(q.id) as Vals)[c];
        if (y !== null) pool.push(y);
      }
      const x = (v.get(p.id) as Vals)[c];
      comp[c] = x === null ? null : midRankPercentile(pool, x);
    }
    scores.set(p.id, { s: wscore(comp, weights) as Rational, comp });
  }
  const ranked = elig.filter((p) => onBoard.has(p.id)).map((p) => p.id);
  const outRows: BoardRow[] = [];
  for (const p of ppl) {
    if (!onBoard.has(p.id)) continue;
    const dd = p.days;
    const base = {
      person_id: p.id,
      eligible: p.reason === null,
      reason: p.reason,
      tasks_counted: p.tasks,
      available_days: dd,
      delivered_cu: int(p.D.mul(100).floor()),
      help_given: p.help,
      role_family: p.family,
      role_family_source: p.familySource,
      output_per_day: dd ? p.D.div(dd).toString() : null,
      output_display: dd ? fmt1(p.D.div(dd)) : null,
      efficiency_per_day: dd ? p.K.div(dd).toString() : null,
      efficiency_display: dd ? fmt1(p.K.div(dd)) : null,
    };
    if (p.reason !== null) {
      outRows.push({
        ...base,
        rank: null,
        score_0_100: null,
        score_display: null,
        interval_80: NO_INTERVAL,
        normalised_by: null,
        group: null,
        components: nullComps(),
        component_values: nullComps(),
      });
      continue;
    }
    const { s, comp } = scores.get(p.id) as { s: Rational; comp: Vals };
    const { members, g, v } = groups.get(p.group) as { members: Person[]; g: GroupPriors; v: Map<string, Vals> };
    const others = {} as Record<BoardComponent, Rational[]>;
    for (const c of BOARD_COMPONENTS) {
      const list: Rational[] = [];
      for (const q of members) {
        if (q.id === p.id) continue;
        const y = (v.get(q.id) as Vals)[c];
        if (y !== null) list.push(y);
      }
      others[c] = list.sort((a, b) => a.cmp(b));
    }
    const sd = roundHalfEven(s);
    let higher = 0;
    for (const q of ranked) if ((scores.get(q) as { s: Rational }).s.gt(s)) higher++;
    const compOut = nullComps();
    const valOut = nullComps();
    const pv = v.get(p.id) as Vals;
    for (const c of BOARD_COMPONENTS) {
      compOut[c] = frac(comp[c]);
      valOut[c] = frac(pv[c]);
    }
    outRows.push({
      ...base,
      rank: 1 + higher,
      score_0_100: s.toString(),
      score_display: sd,
      interval_80: interval(p, inp, g, others, weights, draws, sd),
      normalised_by: p.group === "org" ? "org" : "role_family",
      group: p.group,
      components: compOut,
      component_values: valOut,
    });
  }
  outRows.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (a.eligible) {
      const c = Rational.from(b.score_0_100 as string).cmp(Rational.from(a.score_0_100 as string));
      if (c !== 0) return c;
    }
    return cmpStr(a.person_id, b.person_id);
  });
  const used = [...new Set(outRows.map((x) => x.group).filter((x): x is string => x !== null))].sort(cmpStr);
  const res: BoardResult = {
    schema: projectId === null ? "reckon.org_leaderboard_result.v1" : "reckon.project_leaderboard_result.v1",
    period: inp.period,
    as_of: inp.as_of,
    weights,
    eligible: ranked.length,
    visible: ranked.length >= minPeople,
    period_elapsed: elapsed.toString(),
    groups: used.map((k) => {
      const gr = groups.get(k) as { members: Person[]; g: GroupPriors };
      return groupOut(k, gr.members, gr.g);
    }),
    rows: outRows,
  };
  if (projectId !== null) res.project_id = projectId;
  return res;
}

/** 26.4: organisation leaderboard, role-family normalised, shrunk, with 80% intervals. Founders only (24). */
export function orgLeaderboard(inp: BoardInput): BoardResult {
  return board(inp, null);
}

/** 26.5: the organisation board filtered to the people with counted work in one project, ranked among them. */
export function projectLeaderboard(inp: ProjectBoardInput): BoardResult {
  return board(inp, inp.project_id);
}
