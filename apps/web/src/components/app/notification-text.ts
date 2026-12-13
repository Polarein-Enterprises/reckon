import { format } from "date-fns";

/** A run of the notification sentence; `strong` runs are the actor and the object. */
export interface Run {
  text: string;
  strong?: boolean;
}

/**
 * Splits a stored notification title (built in server/services/blockers.ts) into the actor and
 * emphasised runs, for weight only (the avatar uses NotificationDTO.actorInitials); unknown
 * shapes come back as one plain run with no actor.
 */
export function describeNotification(title: string): { actor: string | null; runs: Run[] } {
  const tagged = /^(.+?)( tagged you on an? \w+: )(.+)$/s.exec(title);
  if (tagged) return { actor: tagged[1], runs: [{ text: tagged[1], strong: true }, { text: tagged[2] }, { text: tagged[3], strong: true }] };
  const created = /^(New \w+ on )(.+?)(: )(.+)$/s.exec(title);
  if (created) return { actor: null, runs: [{ text: created[1] }, { text: created[2], strong: true }, { text: created[3] }, { text: created[4], strong: true }] };
  const resolved = /^(.+?)( resolved: )(.+)$/s.exec(title);
  if (resolved) return { actor: resolved[1], runs: [{ text: resolved[1], strong: true }, { text: resolved[2] }, { text: resolved[3], strong: true }] };
  return { actor: null, runs: [{ text: title }] };
}

/** "now", "4m", "3h", "2d", then "12 Dec". */
export function shortAgo(iso: string, now: number = Date.now()): string {
  const m = Math.floor((now - Date.parse(iso)) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return format(new Date(iso), "d MMM");
}

export type DayGroup = "Today" | "Yesterday" | "Earlier";

/** Local-calendar day bucket. */
export function dayGroup(iso: string, now: Date = new Date()): DayGroup {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = Date.parse(iso);
  if (t >= start) return "Today";
  if (t >= start - 86_400_000) return "Yesterday";
  return "Earlier";
}

/** Badge text: the count up to 9, then "9+". */
export const badgeText = (n: number) => (n > 9 ? "9+" : String(n));
