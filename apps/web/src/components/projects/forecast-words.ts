import type { HealthLevel } from "@reckon/metrics";
import type { Health } from "@/components/ui/health";
import type { ForecastHeadline } from "@/server/services/forecast";
import { formatDay, formatRange } from "./format";

/** Engine health level → the UI's health token. "done" draws as on track (the dial shows Done). */
export function uiHealth(level: HealthLevel): Health {
  switch (level) {
    case "on_track":
    case "done":
      return "on-track";
    case "at_risk":
      return "at-risk";
    case "off_track":
      return "off-track";
    default:
      return "none";
  }
}

export const HEALTH_ORDER: Record<HealthLevel, number> = { off_track: 0, at_risk: 1, unknown: 2, on_track: 3, done: 4 };

/**
 * The primary forecast in words, split so the date part can be set in italic (forecasts are
 * italic, measured values upright). The main forecast gives the P50 date as an even chance and the P85 date as 17 chances
 * in 20: P50 to P85 is not a "likely" range (about 35% of outcomes fall inside it). The EWMA fallback says it is a
 * rough estimate; nothing is invented when there is no forecast.
 */
export interface ForecastWords {
  /** Upright lead-in, e.g. "Even chance by", "Rough estimate", "Finished". */
  lead: string;
  /** Italic forecast value, e.g. "29 Jan, 17 in 20 by 11 Feb"; null when there is none. */
  value: string | null;
  /** True when `value` is a forecast (italic); false for a measured finish date. */
  forecast: boolean;
  /** Both dates alone, "29 Jan–11 Feb", for a cell with no room for the odds (the lead and value are in its tooltip). */
  range?: string;
}

export function forecastWords(f: ForecastHeadline, now: Date = new Date()): ForecastWords {
  switch (f.primary) {
    case "monte_carlo":
      if (f.p50Date && f.p85Date)
        return {
          lead: f.rough ? "Rough estimate: even chance by" : "Even chance by",
          value: `${formatDay(f.p50Date, now)}, 17 in 20 by ${formatDay(f.p85Date, now)}`,
          forecast: true,
          range: formatRange(f.p50Date, f.p85Date, now),
        };
      if (f.p50Date) return { lead: f.rough ? "Rough estimate: even chance by" : "Even chance by", value: `${formatDay(f.p50Date, now)}, but it may take over 8 years`, forecast: true };
      return { lead: "Not finishing within 8 years", value: null, forecast: true };
    case "ev_pace":
      return f.date
        ? { lead: "At this pace", value: formatDay(f.date, now), forecast: true }
        : { lead: "Not finishing within 8 years at this pace", value: null, forecast: true };
    case "ewma":
      return f.date
        ? { lead: "Rough estimate", value: `around ${formatDay(f.date, now)}`, forecast: true }
        : { lead: "Rough estimate: not finishing within 8 years at the recent rate", value: null, forecast: true };
    case "done":
      return { lead: "Finished", value: f.date ? formatDay(f.date, now) : null, forecast: false };
    case "none":
      return { lead: f.label, value: null, forecast: true };
  }
}
