import { z } from "zod";

/** Workspace `settings` jsonb. Every field has a default so `{}` is valid. */
export const workspaceSettingsSchema = z.object({
  /** ISO weekdays, 1 = Monday .. 7 = Sunday. */
  workingWeekdays: z.array(z.number().int().min(1).max(7)).min(1).default([1, 2, 3, 4, 5]),
  timezone: z.string().default("UTC"),
  healthThresholds: z
    .object({
      /** On track when SPI >= this (or P85 <= target). */
      onTrackSpi: z.number().default(0.95),
      /** At risk when SPI >= this (and below onTrackSpi). */
      atRiskSpi: z.number().default(0.85),
      /** At risk when P85 is at most this percent of planned duration past target. */
      atRiskOverrunPct: z.number().default(10),
    })
    .default({ onTrackSpi: 0.95, atRiskSpi: 0.85, atRiskOverrunPct: 10 }),
  staleDays: z.number().int().min(1).default(5),
  /** Percent weights; must sum to 100. */
  scoreWeights: z
    .object({
      delivery: z.number().default(40),
      reliability: z.number().default(25),
      estimateAccuracy: z.number().default(10),
      quality: z.number().default(15),
      collaboration: z.number().default(10),
    })
    .default({ delivery: 40, reliability: 25, estimateAccuracy: 10, quality: 15, collaboration: 10 }),
  phase2Enabled: z.boolean().default(false),
  retentionMonths: z.number().int().min(1).default(24),
  showOwnBreakdown: z.boolean().default(true),
  /** Slice 13: count AI/rule-suggested difficulty in scores as if a lead had confirmed it. */
  trustSuggestedDifficulty: z.boolean().default(false),
  /**
   * Predictions (finish dates, milestones, due-date chances, task lengths) from the trained models of MATH_SPEC 27-28.
   * Off = as before 2.0.0: trained models only for ageing and the main finish forecast, other forecasts from the project's own history.
   */
  mlPredictions: z.boolean().default(true).catch(true),
  /**
   * Consent for the start-day AI step (ARCHITECTURE.md, "Start-day inputs") to send task text to Anthropic. Off unless
   * it is exactly `true`: a missing or malformed value means off. Difficulty suggestions and PRD import ignore it.
   */
  startDayAi: z.boolean().default(false).catch(false),
});

export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;

/** Fill defaults for whatever is stored. */
export function resolveWorkspaceSettings(raw: unknown): WorkspaceSettings {
  return workspaceSettingsSchema.parse(raw ?? {});
}
