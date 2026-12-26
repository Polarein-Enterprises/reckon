/**
 * 27.2.5-6: the masked 46-variable duration model (1.9.0) and its blend with the 18-input model (2.0.0).
 *
 * Trained with variables hidden at random, so a missing one is routed by the trees instead of being read as 0; the
 * P50 / P85 shifts depend on how many variables are known. Alone it lost to the 18 inputs where a project supplies them
 * (ml/r7/REPORT.md), so it takes part only for tasks with supplied values. Coefficients: ./masked.json, fitted by
 * ml/r7/57_production.py. Exact twin: math-ref/learned.py. Not exported from the package index.
 */
import { type Calendar, dayNum, isoDate } from "../calendar";
import type { DurationMode, Project } from "../project";
import { Rational } from "../rational";
import type { AiInputs, TaskInput } from "../types";
import { type LearnedWorkspace, busdayCount, durationFeatures, durationDays, durationLogs, STANDARD_FEATURES } from "./index";
import { BLEND_WEIGHT, type ResidualKind, residualQuantile } from "./stages";
import { type Forest, plant, walk } from "./trees";
import MODEL from "./masked.json";

export type AiInputName = keyof AiInputs;
export type AiIgnoredReason =
  | "not_an_object"
  | "unknown_name"
  | "not_a_number"
  | "not_an_integer"
  | "out_of_range"
  | "type_conflict"
  | "engine_value_used"
  | "model_off"
  | "own_history_used"
  | "learned_off";
export interface AiIgnored {
  name: string;
  reason: AiIgnoredReason;
}
/** How much the model knew (number of variables), not a measured accuracy. */
export type InputConfidence = "high" | "medium" | "low" | "very_low";

/** On an ageing row whose task carries `ai_inputs`: which model answered and what became of every supplied value. */
export interface InputsNote {
  /** null: no model was used (the size-class sample answered). */
  model: "blend" | "masked_46" | "standard_18" | null;
  known: number | null;
  of: number | null;
  /** known / of, lowest terms. */
  coverage: string | null;
  confidence: InputConfidence | null;
  ai_used: string[];
  ai_ignored: AiIgnored[];
}

export interface PartialDurationResult {
  schema: "reckon.partial_duration_result.v1";
  available: boolean;
  reason: "no_usable_inputs" | null;
  model: "masked_46";
  p50_days: number | null;
  p85_days: number | null;
  known: number;
  of: number;
  coverage: string;
  confidence: InputConfidence | null;
  used: string[];
  ignored: AiIgnored[];
  missing: string[];
}

const FEATURES: readonly string[] = MODEL.features;
const INDEX = new Map(FEATURES.map((f, i) => [f, i]));
const INTEGER = new Set(MODEL.integer);
const BUCKETS = MODEL.buckets as { min_known: number; shift_50: number; shift_85: number; confidence: InputConfidence }[];
let TREES: Forest | null = null;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a: AiIgnored, b: AiIgnored): number => cmp(a.name, b.name);
const ratio = (n: number, d: number): string => Rational.of(n, d).toString();

/** Usable values of a supplied `ai_inputs` object and the refused ones with a reason. Null = not known: skipped. */
export function readAiInputs(raw: unknown): { vals: Map<string, number>; bad: AiIgnored[] } {
  const vals = new Map<string, number>();
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { vals, bad: [{ name: "ai_inputs", reason: "not_an_object" }] };
  const bad: AiIgnored[] = [];
  const obj = raw as Record<string, unknown>;
  for (const name of Object.keys(obj).sort(cmp)) {
    const v = obj[name];
    const i = INDEX.get(name);
    if (i === undefined) bad.push({ name, reason: "unknown_name" });
    else if (v === null || v === undefined) continue;
    else if (typeof v !== "number" || !Number.isFinite(v)) bad.push({ name, reason: "not_a_number" });
    else if (INTEGER.has(name) && !Number.isInteger(v)) bad.push({ name, reason: "not_an_integer" });
    else if (!(v >= (MODEL.lo[i] as number) && v <= (MODEL.hi[i] as number))) bad.push({ name, reason: "out_of_range" });
    else vals.set(name, v);
  }
  const types = MODEL.types.filter((f) => vals.has(f));
  const ones = types.filter((f) => vals.get(f) === 1).length;
  if (ones > 1 || (ones === 0 && types.length === MODEL.types.length)) {
    for (const f of types) {
      vals.delete(f);
      bad.push({ name: f, reason: "type_conflict" });
    }
  }
  return { vals, bad: bad.sort(byName) };
}

/** The variables of 27.2.5 the engine computes itself: the 18 of 27.2.1 and 7 more. Missing ones are left out. */
export function engineInputs(pr: Project, ws: LearnedWorkspace, t: TaskInput, standard: readonly number[] = durationFeatures(pr, ws, t)): Map<string, number> {
  const cal: Calendar = pr.cal;
  const t0 = dayNum(t.started_date as string);
  const x = new Map<string, number>();
  standard.forEach((v, i) => x.set(STANDARD_FEATURES[i] as string, v));
  const team = x.get("team_pace") as number;
  const { items: started, people } = ws.startedBefore(t0);
  x.set("ws_wip", Math.log1p(Math.max(0, started - ws.teamBefore(cal, t0).n)));
  x.set("team_people", Math.log1p(people));
  const month = Number(isoDate(t0).slice(5, 7));
  x.set("month_sin", Math.sin((2 * Math.PI * month) / 12));
  x.set("month_cos", Math.cos((2 * Math.PI * month) / 12));
  const person = t.assignees && t.assignees.length ? (t.assignees[0] as string) : null;
  if (person !== null) {
    const first = ws.starts().first.get(person);
    if (first !== undefined) x.set("person_tenure", Math.log1p(Math.max(0, busdayCount(cal, first, t0))));
    const { last, n60: n, s60: s } = ws.personBefore(cal, person, t0);
    if (last !== null) x.set("person_idle", Math.log1p(Math.max(0, busdayCount(cal, last, t0))));
    x.set("person_recent_pace", (s + 3 * team) / (n + 3) - team);
  }
  for (const [k, v] of x) if (Number.isNaN(v)) x.delete(k);
  return x;
}

function maskedQuantiles(vals: ReadonlyMap<string, number>) {
  if (!TREES) TREES = plant(MODEL.trees, FEATURES.length);
  const n = vals.size;
  const c = walk(TREES, FEATURES.map((f) => vals.get(f) ?? Number.NaN));
  const b = BUCKETS.find((q) => n >= q.min_known) as (typeof BUCKETS)[number];
  const day = (shift: number): number => Math.max(1, Math.ceil(Math.exp(c + shift) - 1e-9));
  return { c50: c + b.shift_50, p50: day(b.shift_50), p85: day(b.shift_85), known: n, of: FEATURES.length, coverage: ratio(n, FEATURES.length), confidence: b.confidence };
}

/** The row's `inputs` block when the masked model did not answer: every supplied value with why it went unused. */
export function aiNote(raw: unknown, model: "standard_18" | null, why: AiIgnoredReason, known: number | null = null): InputsNote {
  const { vals, bad } = readAiInputs(raw);
  const of = known === null ? null : STANDARD_FEATURES.length;
  return {
    model,
    known,
    of,
    coverage: known === null ? null : ratio(known, STANDARD_FEATURES.length),
    confidence: null,
    ai_used: [],
    ai_ignored: [...bad, ...[...vals.keys()].map((name) => ({ name, reason: why }))].sort(byName),
  };
}

export interface DurationAnswer {
  p50: number;
  p85: number;
  note: InputsNote | null;
  /** ln P50 before rounding, and which residual table (28.1) describes the spread around it. */
  c: number;
  kind: ResidualKind;
}

/**
 * P50, P85 and the `inputs` block (null when the task carries no `ai_inputs`: then this is exactly 27.2.2). The
 * 46-variable model takes part only when `mode` is not "standard" and a supplied value fills a variable the engine
 * lacks: alone with "masked", at half weight on the log scale with "blend" (27.2.6).
 */
export function durationAnswer(pr: Project, ws: LearnedWorkspace, t: TaskInput, mode: DurationMode): DurationAnswer {
  const raw: unknown = t.ai_inputs ?? null;
  const x = durationFeatures(pr, ws, t);
  const { q50, q85 } = durationLogs(x);
  if (raw !== null && mode !== "standard") {
    const own = engineInputs(pr, ws, t, x);
    const { vals, bad } = readAiInputs(raw);
    const used = [...vals.keys()].filter((f) => !own.has(f)).sort(cmp);
    if (used.length) {
      const taken: AiIgnored[] = [...vals.keys()].filter((f) => own.has(f)).map((name) => ({ name, reason: "engine_value_used" }));
      const r = maskedQuantiles(new Map([...vals, ...own]));
      const c = mode === "masked" ? r.c50 : BLEND_WEIGHT * r.c50 + (1 - BLEND_WEIGHT) * q50;
      const days = (v: number): number => Math.max(1, Math.ceil(Math.exp(v) - 1e-9));
      return {
        p50: mode === "masked" ? r.p50 : days(c),
        p85: mode === "masked" ? r.p85 : days(c + residualQuantile("blend", 0.15)),
        note: { model: mode === "masked" ? "masked_46" : "blend", known: r.known, of: r.of, coverage: r.coverage, confidence: r.confidence, ai_used: used, ai_ignored: [...bad, ...taken].sort(byName) },
        c,
        kind: "blend",
      };
    }
  }
  const { p50, p85 } = durationDays(q50, q85);
  const note = raw === null ? null : aiNote(raw, "standard_18", mode === "standard" ? "model_off" : "engine_value_used", x.filter((v) => !Number.isNaN(v)).length);
  return { p50, p85, note, c: q50, kind: "standard" };
}

/** `reckon.partial_duration.v1` {inputs}: P50 / P85 from any subset of the 46 variables, with no project. */
export function partialDuration(inp: { inputs?: AiInputs | null }): PartialDurationResult {
  const { vals, bad } = readAiInputs(inp.inputs);
  const r = vals.size ? maskedQuantiles(vals) : null;
  return {
    schema: "reckon.partial_duration_result.v1",
    available: r !== null,
    reason: r ? null : "no_usable_inputs",
    model: "masked_46",
    p50_days: r ? r.p50 : null,
    p85_days: r ? r.p85 : null,
    known: vals.size,
    of: FEATURES.length,
    coverage: ratio(vals.size, FEATURES.length),
    confidence: r ? r.confidence : null,
    used: [...vals.keys()].sort(cmp),
    ignored: bad,
    missing: FEATURES.filter((f) => !vals.has(f)),
  };
}
