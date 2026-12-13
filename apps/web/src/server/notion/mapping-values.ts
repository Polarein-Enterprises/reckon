import type { MappedStatus, TaskPriority, TaskStatus } from "./types";

/* ------------------------------------------------------- AI leverage values */

/** A select option name to tasks.ai_leverage; null when the name says none of them. */
export function mapAiLeverageOption(name: string | null | undefined): "none" | "partial" | "heavy" | null {
  const n = name?.trim().toLowerCase();
  if (!n) return null;
  if (/\b(heavy|heavily|high|full|fully|mostly|most|generated|large)\b/.test(n)) return "heavy";
  if (/\b(partial|partly|some|assisted|assist|medium|light|low|little)\b/.test(n)) return "partial";
  if (/\b(none|no|manual|without|zero|nil)\b/.test(n)) return "none";
  return null;
}

/* ------------------------------------------------------------ status values */

/** Notion option name (+ its status group name when known) to a Reckon status. Name hints beat the group. */
export function mapStatusOption(name: string, group?: string | null): TaskStatus {
  const n = name.trim().toLowerCase();
  if (/\b(cancel+ed|cancelled|won'?t|wont|abandon|dropped|rejected|obsolete|invalid|duplicate)\b/.test(n)) return "cancelled";
  if (/\b(review|reviewing|qa|testing|in test|verify|verification|approval|pr open)\b/.test(n)) return "in_review";
  if (/\b(backlog|icebox|ice box|someday|parked|parking|triage|ideas?|unscheduled)\b/.test(n)) return "backlog";
  const g = group?.trim().toLowerCase();
  if (g) {
    if (/complete|done|closed/.test(g)) return "done";
    if (/progress|doing|started/.test(g)) return "in_progress";
    if (/to-?do|not started|backlog/.test(g)) return "todo";
  }
  if (/\b(done|complete|completed|shipped|released|closed|finished|merged|resolved|live)\b/.test(n)) return "done";
  if (/\b(in progress|progress|doing|started|wip|working|active|ongoing|blocked|in development|dev)\b/.test(n)) return "in_progress";
  return "todo";
}

const BLOCKED_RE = /\b(blocked|on hold|on-hold|waiting|stuck|impeded)\b/;

/**
 * The suggestion shown in the status menu: like mapStatusOption, but an option named like a
 * blocker suggests Blocked (stored as in progress with a reason). "Waiting for review" stays In review.
 */
export function suggestStatusOption(name: string, group?: string | null): MappedStatus {
  const base = mapStatusOption(name, group);
  if (base === "cancelled" || base === "done" || base === "in_review") return base;
  return BLOCKED_RE.test(name.trim().toLowerCase()) ? "blocked" : base;
}

/* ---------------------------------------------------------- priority values */

export function mapPriorityOption(name: string | null | undefined): TaskPriority {
  if (!name) return "none";
  const n = name.trim().toLowerCase();
  if (/(urgent|critical|blocker|highest|asap|^p0$|^p-?0|\bp0\b|^1$)/.test(n)) return "urgent";
  if (/(high|important|^p1$|\bp1\b|^2$)/.test(n)) return "high";
  if (/(medium|normal|moderate|^med$|^p2$|\bp2\b|^3$)/.test(n)) return "medium";
  if (/(low|minor|trivial|lowest|nice|^p3$|\bp3\b|^p4$|^4$)/.test(n)) return "low";
  return "none";
}

