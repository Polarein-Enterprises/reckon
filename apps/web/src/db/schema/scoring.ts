import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, pk, scorePeriodStatus, tstz, user, workspaceId, wsKey } from "./base";
import { projects } from "./projects";
import { people } from "./workspace";

/* Phase 2 (behind FEATURE_PHASE2); the tables and permissions exist from day one. */

export const scorePeriods = pgTable(
  "score_periods",
  {
    workspaceId: workspaceId(),
    id: pk(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    status: scorePeriodStatus("status").notNull().default("open"),
    frozenAt: tstz("frozen_at"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("score_periods", t),
    unique("score_periods_range_key").on(t.workspaceId, t.periodStart, t.periodEnd),
    check("score_periods_range_check", sql`${t.periodEnd} >= ${t.periodStart}`),
  ],
);

export const scoreEntries = pgTable(
  "score_entries",
  {
    workspaceId: workspaceId(),
    id: pk(),
    scorePeriodId: uuid("score_period_id").notNull(),
    personId: uuid("person_id").notNull(),
    /** Null = overall for the period; set = per-project breakdown row. */
    projectId: uuid("project_id"),
    /** Append-only: a recomputation writes version + 1; readers take the highest. */
    version: integer("version").notNull().default(1),
    score: numeric("score", { precision: 6, scale: 2 }).notNull(),
    /** Components, weights, tasks counted with units, late tasks and reasons. */
    breakdown: jsonb("breakdown").notNull().default(sql`'{}'::jsonb`),
    percentile: numeric("percentile", { precision: 5, scale: 2 }),
    rank: integer("rank"),
    lowData: boolean("low_data").notNull().default(false),
    computedAt: tstz("computed_at").notNull().defaultNow(),
  },
  (t) => [
    wsKey("score_entries", t),
    foreignKey({
      name: "score_entries_period_fk",
      columns: [t.workspaceId, t.scorePeriodId],
      foreignColumns: [scorePeriods.workspaceId, scorePeriods.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "score_entries_person_fk",
      columns: [t.workspaceId, t.personId],
      foreignColumns: [people.workspaceId, people.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "score_entries_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    unique("score_entries_period_person_project_version_key")
      .on(t.scorePeriodId, t.personId, t.projectId, t.version)
      .nullsNotDistinct(),
    index("score_entries_person_idx").on(t.workspaceId, t.personId),
  ],
);

/** Monthly, frozen at month end. */
export const leaderboardSnapshots = pgTable(
  "leaderboard_snapshots",
  {
    workspaceId: workspaceId(),
    id: pk(),
    scorePeriodId: uuid("score_period_id").notNull(),
    /** [{ personId, score, percentile, rank, band }] only people with enough data. */
    entries: jsonb("entries").notNull().default(sql`'[]'::jsonb`),
    frozenAt: tstz("frozen_at").notNull().defaultNow(),
    /**
     * MATH_SPEC version the board was frozen under (migration 0014). Null: frozen before 1.3.0, ranked on raw
     * component values without the shrinkage of 12.1; such boards are shown as stored, never recomputed.
     */
    specVersion: text("spec_version"),
    /** The engine's shrinkage summary per rate component (12.1), for "how is this calculated"; null before 1.3.0. */
    shrinkage: jsonb("shrinkage"),
  },
  (t) => [
    wsKey("leaderboard_snapshots", t),
    foreignKey({
      name: "leaderboard_snapshots_period_fk",
      columns: [t.workspaceId, t.scorePeriodId],
      foreignColumns: [scorePeriods.workspaceId, scorePeriods.id],
    }).onDelete("cascade"),
    unique("leaderboard_snapshots_period_key").on(t.scorePeriodId),
  ],
);

/** Manual, audited, append-only (a correction is a new row). */
export const scoreAdjustments = pgTable(
  "score_adjustments",
  {
    workspaceId: workspaceId(),
    id: pk(),
    scorePeriodId: uuid("score_period_id").notNull(),
    personId: uuid("person_id").notNull(),
    delta: numeric("delta", { precision: 6, scale: 2 }).notNull(),
    reason: text("reason").notNull(),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("score_adjustments", t),
    foreignKey({
      name: "score_adjustments_period_fk",
      columns: [t.workspaceId, t.scorePeriodId],
      foreignColumns: [scorePeriods.workspaceId, scorePeriods.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "score_adjustments_person_fk",
      columns: [t.workspaceId, t.personId],
      foreignColumns: [people.workspaceId, people.id],
    }).onDelete("cascade"),
    check("score_adjustments_reason_check", sql`length(btrim(${t.reason})) > 0`),
    index("score_adjustments_period_person_idx").on(t.workspaceId, t.scorePeriodId, t.personId),
  ],
);
