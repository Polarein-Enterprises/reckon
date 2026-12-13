import { sql } from "drizzle-orm";
import {
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  membershipRole,
  pk,
  tstz,
  user,
  workspaceId,
  wsKey,
} from "./base";

export const memberships = pgTable(
  "memberships",
  {
    workspaceId: workspaceId(),
    id: pk(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: membershipRole("role").notNull().default("member"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("memberships", t),
    unique("memberships_workspace_user_key").on(t.workspaceId, t.userId),
    index("memberships_user_id_idx").on(t.userId),
  ],
);

/** Contributors, who may not be users (Notion people, external, imported names). */
export const people = pgTable(
  "people",
  {
    workspaceId: workspaceId(),
    id: pk(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    displayName: text("display_name").notNull(),
    email: text("email"),
    avatarUrl: text("avatar_url"),
    externalSource: text("external_source"),
    externalId: text("external_id"),
    /** Role family for leaderboard normalisation (MATH_SPEC 26), free text such as "engineering"; null = pooled with the org. */
    roleFamily: text("role_family"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("people", t),
    uniqueIndex("people_external_key")
      .on(t.workspaceId, t.externalSource, t.externalId)
      .where(sql`${t.externalId} is not null`),
    uniqueIndex("people_user_key")
      .on(t.workspaceId, t.userId)
      .where(sql`${t.userId} is not null`),
    index("people_email_idx").on(t.workspaceId, t.email),
  ],
);

export const workspaceHolidays = pgTable(
  "workspace_holidays",
  {
    workspaceId: workspaceId(),
    date: date("date", { mode: "string" }).notNull(),
    name: text("name").notNull(),
  },
  (t) => [primaryKey({ name: "workspace_holidays_pk", columns: [t.workspaceId, t.date] })],
);

/** The workspace's measured forecast calibration (MATH_SPEC 7.6 and 13), recomputed nightly. */
export const workspaceCalibration = pgTable("workspace_calibration", {
  workspaceId: workspaceId().primaryKey(),
  forecasts: integer("forecasts").notNull().default(0),
  hits: integer("hits").notNull().default(0),
  projects: integer("projects").notNull().default(0),
  /** Exact hit rate "n/d", null when there are no resolved forecasts. */
  rate: text("rate"),
  /** Workspace conformal factor "n/d"; null = keep the default 9/8. */
  factor: text("factor"),
  /** Workspace milestone factor "n/d" (MATH_SPEC 19.3, fitted as 7.6 from milestone_forecasts); null = engine default. */
  milestoneFactor: text("milestone_factor"),
  /** Resolved milestone forecasts and projects behind milestone_factor (sampled one per milestone per ISO week). */
  milestoneForecasts: integer("milestone_forecasts").notNull().default(0),
  milestoneProjects: integer("milestone_projects").notNull().default(0),
  computedAt: tstz("computed_at").notNull().defaultNow(),
});

export const projectTemplates = pgTable(
  "project_templates",
  {
    workspaceId: workspaceId(),
    id: pk(),
    name: text("name").notNull(),
    description: text("description"),
    structure: jsonb("structure").notNull().default(sql`'{}'::jsonb`),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [wsKey("project_templates", t)],
);
