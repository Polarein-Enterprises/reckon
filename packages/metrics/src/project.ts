/**
 * Parsed canonical project input (`reckon.project.v1`, MATH_SPEC.md sections 2.2, 3.1, 3.2).
 */
import { Calendar, dayNum, type DayNum } from "./calendar";
import { Rational, medianHalfEven } from "./rational";
import type {
  BaselineInput,
  MilestoneInput,
  ProgressMethod,
  ProjectInput,
  StatusUpdateInput,
  TaskEvent,
  TaskInput,
} from "./types";

/** Which duration model answers for a task (27.2.6). */
export type DurationMode = "standard" | "masked" | "blend";

export interface ResolvedSettings {
  mc: {
    runs: number;
    window_max: number;
    horizon: number;
    min_done_items: number;
    min_history_days: number;
    min_history_floor: number;
    calibration_factor: Rational;
    scope_mode: "none" | "recent";
    scope_recent_days: number;
    correction: "learned" | "factor";
    prediction: "ml" | "classic";
    duration_model: DurationMode;
  };
  health: { spi_on_track: Rational; spi_at_risk: Rational; p85_overrun_at_risk: Rational };
  ewma_alpha: Rational;
  stale_days: number;
}

export const DEFAULT_SETTINGS = {
  mc: {
    runs: 10000,
    window_max: 60,
    horizon: 2000,
    min_done_items: 10,
    min_history_days: 15,
    min_history_floor: 5,
    calibration_factor: "9/8",
    scope_mode: "none",
    scope_recent_days: 10,
    correction: "learned",
    prediction: "ml",
  },
  health: { spi_on_track: "19/20", spi_at_risk: "17/20", p85_overrun_at_risk: "1/10" },
  ewma_alpha: "1/10",
  stale_days: 5,
} as const;

export function resolveSettings(s: ProjectInput["settings"] = {}): ResolvedSettings {
  const mc = { ...DEFAULT_SETTINGS.mc, ...(s.mc ?? {}) };
  const prediction = mc.correction === "factor" || mc.prediction === "classic" ? "classic" : "ml";
  const dm = s.mc?.duration_model;
  const h = { ...DEFAULT_SETTINGS.health, ...(s.health ?? {}) };
  const intOf = (x: unknown, name: string): number => {
    const n = typeof x === "string" ? Number(x) : (x as number);
    if (!Number.isInteger(n)) throw new RangeError(`setting ${name} must be an integer`);
    return n;
  };
  const scopeMode = mc.scope_mode === "recent" ? "recent" : "none";
  return {
    mc: {
      runs: intOf(mc.runs, "mc.runs"),
      window_max: intOf(mc.window_max, "mc.window_max"),
      horizon: intOf(mc.horizon, "mc.horizon"),
      min_done_items: intOf(mc.min_done_items, "mc.min_done_items"),
      min_history_days: intOf(mc.min_history_days, "mc.min_history_days"),
      min_history_floor: intOf(mc.min_history_floor, "mc.min_history_floor"),
      calibration_factor: Rational.from(mc.calibration_factor),
      scope_mode: scopeMode,
      scope_recent_days: intOf(mc.scope_recent_days, "mc.scope_recent_days"),
      correction: mc.correction === "factor" ? "factor" : "learned",
      prediction,
      duration_model: dm === "masked" || dm === "standard" || dm === "blend" ? dm : prediction === "ml" ? "blend" : "standard",
    },
    health: {
      spi_on_track: Rational.from(h.spi_on_track),
      spi_at_risk: Rational.from(h.spi_at_risk),
      p85_overrun_at_risk: Rational.from(h.p85_overrun_at_risk),
    },
    ewma_alpha: Rational.from(s.ewma_alpha ?? DEFAULT_SETTINGS.ewma_alpha),
    stale_days: intOf(s.stale_days ?? DEFAULT_SETTINGS.stale_days, "stale_days"),
  };
}

export function optDay(s: string | null | undefined): DayNum | null {
  return s === null || s === undefined || s === "" ? null : dayNum(s);
}

export function isDone(t: TaskInput): boolean {
  return t.status === "done";
}

/**
 * The parsed project. Pure data plus the two per-item helpers every section shares: effective points and credit.
 */
export class Project {
  readonly input: ProjectInput;
  readonly asOf: DayNum;
  readonly asOfIso: string;
  readonly cal: Calendar;
  readonly id: string;
  readonly start: DayNum | null;
  readonly target: DayNum | null;
  readonly method: ProgressMethod;
  readonly settings: ResolvedSettings;
  readonly tasks: readonly TaskInput[];
  readonly milestones: readonly MilestoneInput[];
  readonly events: readonly TaskEvent[];
  readonly statusUpdates: readonly StatusUpdateInput[];
  readonly baseline: BaselineInput | null;
  readonly byId: ReadonlyMap<string, TaskInput>;
  /** Work items: top-level, not cancelled (section 3.1). */
  readonly items: readonly TaskInput[];
  /** Live (not cancelled) direct children by parent id. */
  readonly children: ReadonlyMap<string, readonly TaskInput[]>;
  readonly imputation: "median" | "unit";
  readonly medianC: number;
  readonly unestimated: number;

  constructor(inp: ProjectInput) {
    this.input = inp;
    this.asOfIso = inp.as_of;
    this.asOf = dayNum(inp.as_of);
    this.cal = new Calendar(inp.calendar ?? {});
    const p = inp.project;
    this.id = p.id;
    this.start = optDay(p.start_date);
    this.target = optDay(p.target_date);
    this.method = p.progress_method ?? "effort";
    if (!["effort", "milestone", "count", "manual"].includes(this.method)) {
      throw new RangeError(`unknown progress_method: ${this.method}`);
    }
    this.settings = resolveSettings(inp.settings ?? {});
    this.tasks = inp.tasks ?? [];
    this.milestones = inp.milestones ?? [];
    this.events = inp.events ?? [];
    this.statusUpdates = inp.status_updates ?? [];
    this.baseline = inp.baseline ?? null;
    for (const t of this.tasks) {
      for (const k of ["completed_date", "created_date", "started_date"] as const) {
        const v = t[k];
        if (v !== null && v !== undefined && dayNum(v) > this.asOf) {
          throw new RangeError(`task ${t.id} has ${k} after as_of; pass state as of as_of`);
        }
      }
      if (t.points_c !== null && t.points_c !== undefined && !Number.isSafeInteger(t.points_c)) {
        throw new RangeError(`task ${t.id}: points_c must be an integer (hundredths of a point)`);
      }
    }
    const byId = new Map<string, TaskInput>();
    for (const t of this.tasks) byId.set(t.id, t);
    this.byId = byId;
    this.items = this.tasks.filter((t) => (t.parent_id ?? null) === null && t.status !== "cancelled");
    const children = new Map<string, TaskInput[]>();
    for (const t of this.tasks) {
      const pid = t.parent_id ?? null;
      if (pid !== null && t.status !== "cancelled") {
        const list = children.get(pid);
        if (list) list.push(t);
        else children.set(pid, [t]);
      }
    }
    this.children = children;
    const est: number[] = [];
    let unest = 0;
    for (const t of this.items) {
      if (t.points_c === null || t.points_c === undefined) unest++;
      else est.push(t.points_c);
    }
    if (est.length > 0) {
      this.imputation = "median";
      this.medianC = medianHalfEven(est);
    } else {
      this.imputation = "unit";
      this.medianC = 100;
    }
    this.unestimated = unest;
  }

  /** Effective points (hundredths) of a work item (section 3.2). */
  pts(t: TaskInput): number {
    if (this.imputation === "unit") return 100;
    return t.points_c === null || t.points_c === undefined ? this.medianC : t.points_c;
  }

  /** Completion credit in [0, 1]: 1 if done; else direct-subtask completion ratio; else 0 (section 3.1). */
  credit(t: TaskInput): Rational {
    if (t.status === "done") return Rational.ONE;
    const kids = this.children.get(t.id);
    if (kids && kids.length > 0) {
      let done = 0;
      for (const k of kids) if (k.status === "done") done++;
      return Rational.of(done, kids.length);
    }
    return Rational.ZERO;
  }

  allDone(): boolean {
    return this.items.length > 0 && this.items.every((t) => t.status === "done");
  }

  lastCompletion(): DayNum | null {
    let best: DayNum | null = null;
    for (const t of this.items) {
      if (t.status === "done" && t.completed_date) {
        const x = dayNum(t.completed_date);
        if (best === null || x > best) best = x;
      }
    }
    return best;
  }

  historyStart(): DayNum {
    if (this.start !== null) return this.start;
    let best: DayNum | null = null;
    for (const t of this.tasks) {
      if (t.created_date) {
        const x = dayNum(t.created_date);
        if (best === null || x < best) best = x;
      }
    }
    return best ?? this.asOf;
  }

  scopeStart(): DayNum | null {
    if (this.baseline && this.baseline.created_date) return dayNum(this.baseline.created_date);
    return this.start;
  }
}
