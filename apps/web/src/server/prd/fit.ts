/**
 * "Does the accepted plan fit the target date at the expected pace?" for the PRD review summary bar.
 *
 * The pace never comes from the model: it is the workspace's median completed points per working day
 * over its recent history (`getWorkspacePace` in services/prd-import.ts). Without history the answer
 * is "can't tell", never a guessed pace. Pure, so the client recomputes it as the person edits.
 */
// Runs in the browser too (Review.tsx): the package index would bring the learned model files with it.
import { Calendar, dayNum, isoDate, type CalendarInput } from "@reckon/metrics/calendar";
import { points } from "./format";

export type Pace =
  | {
      kind: "history";
      /** Median of daily completed points over the window (zero days included). */
      medianPointsPerDay: number;
      windowDays: number;
      windowStart: string;
      windowEnd: string;
      /** Completed tasks with points inside the window. */
      completedTasks: number;
    }
  | { kind: "none"; reason: string };

export interface FitInput {
  totalPoints: number;
  acceptedTasks: number;
  unpointedTasks: number;
  pace: Pace;
  /** First working day of the plan: the later of today and the start date. */
  startDate: string;
  targetDate: string | null;
  calendar: CalendarInput;
}

export type FitResult =
  | { verdict: "fits" | "late"; neededDays: number; availableDays: number; shortBy: number; text: string }
  | { verdict: "unknown"; text: string };

const fmtPts = points;

function fmtDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function computeFit(input: FitInput): FitResult {
  const unpointed =
    input.unpointedTasks > 0
      ? ` ${input.unpointedTasks} accepted ${input.unpointedTasks === 1 ? "task has" : "tasks have"} no points, so the total understates the work.`
      : "";
  if (input.acceptedTasks === 0) return { verdict: "unknown", text: "No tasks accepted yet." };
  if (!input.targetDate) return { verdict: "unknown", text: `No target date set, so there is nothing to check the plan against.${unpointed}` };
  if (input.pace.kind === "none") return { verdict: "unknown", text: `${input.pace.reason}${unpointed}` };
  if (input.totalPoints === 0) {
    return { verdict: "unknown", text: "None of the accepted tasks have points yet, so the fit can't be checked. Add sizes or points to the tasks." };
  }
  const pace = input.pace;
  if (pace.medianPointsPerDay <= 0) {
    return {
      verdict: "unknown",
      text: `On most of the last ${pace.windowDays} working days no pointed work was finished, so the median pace is 0 points a day and the fit can't be judged.${unpointed}`,
    };
  }
  const cal = new Calendar(input.calendar);
  const start = dayNum(input.startDate);
  const target = dayNum(input.targetDate);
  const availableDays = target >= start ? cal.index(start, target) : 0;
  const neededDays = Math.ceil(input.totalPoints / pace.medianPointsPerDay);
  const fits = neededDays <= availableDays;
  const basis = `At the workspace's median pace of ${fmtPts(pace.medianPointsPerDay)} points a working day (last ${pace.windowDays} working days), ${fmtPts(input.totalPoints)} points need about ${neededDays} working ${neededDays === 1 ? "day" : "days"}; ${availableDays} ${availableDays === 1 ? "is" : "are"} left until ${fmtDate(input.targetDate)}.`;
  if (fits) return { verdict: "fits", neededDays, availableDays, shortBy: 0, text: `${basis} It fits.${unpointed}` };
  const shortBy = neededDays - availableDays;
  const finish = isoDate(cal.add(start - 1, neededDays));
  return {
    verdict: "late",
    neededDays,
    availableDays,
    shortBy,
    text: `${basis} It does not fit: at that pace it finishes around ${fmtDate(finish)}, ${shortBy} working ${shortBy === 1 ? "day" : "days"} late.${unpointed}`,
  };
}

/** Median of a list of numbers (mean of the middle two for an even count). */
export function median(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

/** Minimum history before a pace is used: 10 working days with at least one completed, pointed task. */
export const MIN_PACE_HISTORY_DAYS = 10;
export const PACE_WINDOW_DAYS = 60;
export const NO_PACE_TEXT = "No pace history yet; can't tell if it fits.";

/**
 * Pace from daily completions. `completions` are (completion date, points) pairs from every project in
 * the workspace; `firstCompletion` is the earliest completion date on record.
 */
export function paceFromCompletions(
  completions: ReadonlyArray<{ date: string; points: number }>,
  today: string,
  calendar: CalendarInput,
): Pace {
  if (completions.length === 0) return { kind: "none", reason: NO_PACE_TEXT };
  const cal = new Calendar(calendar);
  const first = Math.min(...completions.map((c) => dayNum(c.date)));
  const end = dayNum(today);
  const history = first <= end ? cal.index(cal.prev(first), end) : 0;
  if (history < MIN_PACE_HISTORY_DAYS) return { kind: "none", reason: NO_PACE_TEXT };
  const days = cal.lastN(end, Math.min(PACE_WINDOW_DAYS, history));
  const pos = new Map(days.map((d, i) => [d, i]));
  const sums = new Array<number>(days.length).fill(0);
  let completedTasks = 0;
  for (const c of completions) {
    // Work finished on a non-working day counts on the working day before it (as in packages/metrics).
    const j = pos.get(cal.prev(dayNum(c.date)));
    if (j === undefined) continue;
    sums[j] = (sums[j] as number) + c.points;
    if (c.points > 0) completedTasks++;
  }
  if (completedTasks === 0) return { kind: "none", reason: NO_PACE_TEXT };
  return {
    kind: "history",
    medianPointsPerDay: Math.round(median(sums) * 100) / 100,
    windowDays: days.length,
    windowStart: isoDate(days[0] as number),
    windowEnd: isoDate(days[days.length - 1] as number),
    completedTasks,
  };
}
