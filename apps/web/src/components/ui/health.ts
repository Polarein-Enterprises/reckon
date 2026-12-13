import type { ComponentType } from "react";
import {
  IconAtRisk,
  IconNoData,
  IconOffTrack,
  IconOnTrack,
  IconStale,
  type IconProps,
} from "./icons";

/** Computed project health (BRIEF §5). "stale" is a flag that can sit beside another state. */
export type Health = "on-track" | "at-risk" | "off-track" | "stale" | "none";

export interface HealthMeta {
  label: string;
  /** One sentence for tooltips and the "How is this calculated?" panel. Thresholds come from settings. */
  description: string;
  Icon: ComponentType<IconProps>;
  /** CSS custom properties (see globals.css). */
  arc: string;
  ink: string;
  soft: string;
}

export const HEALTH: Record<Health, HealthMeta> = {
  "on-track": {
    label: "On track",
    description: "The 85% forecast finishes on or before the target date.",
    Icon: IconOnTrack,
    arc: "var(--health-on-track)",
    ink: "var(--health-on-track-ink)",
    soft: "var(--health-on-track-soft)",
  },
  "at-risk": {
    label: "At risk",
    description: "The 85% forecast is up to 10% past the target date.",
    Icon: IconAtRisk,
    arc: "var(--health-at-risk)",
    ink: "var(--health-at-risk-ink)",
    soft: "var(--health-at-risk-soft)",
  },
  "off-track": {
    label: "Off track",
    description: "The 85% forecast is more than 10% past the target date.",
    Icon: IconOffTrack,
    arc: "var(--health-off-track)",
    ink: "var(--health-off-track-ink)",
    soft: "var(--health-off-track-soft)",
  },
  stale: {
    label: "No recent change",
    description: "Nothing in this project has changed for a while.",
    Icon: IconStale,
    arc: "var(--health-stale)",
    ink: "var(--health-stale-ink)",
    soft: "var(--health-stale-soft)",
  },
  none: {
    label: "No data yet",
    description: "Add tasks or log a check-in to see progress.",
    Icon: IconNoData,
    arc: "var(--health-none)",
    ink: "var(--health-none-ink)",
    soft: "var(--health-none-soft)",
  },
};
