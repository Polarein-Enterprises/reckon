/**
 * Serialisable status shared by every M4 measure DTO (MATH_SPEC 18-20). No server imports, so client components may
 * import these types.
 */

export interface MinimumDataDTO {
  /** The rule is met. A measure below its minimum has no number (or, for throughput per active day, reads "rough"). */
  met: boolean;
  /** What the measure needs, e.g. 5 (tasks). */
  need: number;
  /** What this subject has; null when the engine did not get far enough to count. */
  have: number | null;
  unit: "tasks" | "months" | "weeks" | "days" | "people" | "completions" | "active_days" | "dependencies";
}

export interface MeasureStatusDTO {
  /** The engine produced a number. */
  available: boolean;
  /** The engine's reason code when it did not (e.g. "not_enough_tasks", "too_few_tasks", "cycle"); null otherwise. */
  reason: string | null;
  /** The reason in plain words, for the empty state. */
  reasonText: string | null;
  minimum: MinimumDataDTO | null;
}

export function measureStatus(available: boolean, reason: string | null, reasonText: string | null, minimum: MinimumDataDTO | null): MeasureStatusDTO {
  return { available, reason: available ? null : reason, reasonText: available ? null : reasonText, minimum };
}

export function minimum(need: number, have: number | null, unit: MinimumDataDTO["unit"]): MinimumDataDTO {
  return { met: have !== null && have >= need, need, have, unit };
}
