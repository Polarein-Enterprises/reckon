import type { TaskDTO } from "./model";

/** Tracker labels (research/notion-task-tracker.md), in the owner's words. */
export const PRIORITY_OPTIONS: { value: TaskDTO["priority"]; label: string }[] = [
  { value: "urgent", label: "P0 Critical" },
  { value: "high", label: "P1 High" },
  { value: "medium", label: "P2 Normal" },
  { value: "low", label: "P2 Low" },
  { value: "none", label: "No priority" },
];

export const PHASE_LABEL: Record<NonNullable<TaskDTO["deliveryPhase"]>, string> = {
  pre: "Pre delivery",
  during: "During delivery",
  post: "Post delivery",
};

export const ORIGIN_LABEL: Record<NonNullable<TaskDTO["origin"]>, string> = {
  manual: "Manual",
  meeting: "Meeting",
  promote: "Promoted",
  git: "Git",
};

export const MISSING_LABEL: Record<TaskDTO["missing"][number], string> = {
  assignee: "an assignee",
  plannedEnd: "a planned end",
  reviewer: "a reviewer",
  uatCriteria: "UAT criteria",
  difficulty: "a difficulty rating",
  output: "an output link",
  rework: "a confirmed rework count",
};

/** "a reviewer, UAT criteria and an output link". */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** True when the change moves or clears a planned start / end that is already set (the server asks a lead for a reason). */
export function baselineMove(task: Pick<TaskDTO, "startDate" | "dueDate">, next: { startDate: string | null; dueDate: string | null }): boolean {
  const moved = (was: string | null, now: string | null) => was !== null && was !== now;
  return moved(task.startDate, next.startDate) || moved(task.dueDate, next.dueDate);
}

/** "https://example.com/a" for a typed "example.com/a"; null for empty. The server rejects what is still not a URL. */
export function normaliseUrl(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}
