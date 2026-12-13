-- Hand-written. Forecast service, daily snapshots and calibration (ticket B4).
-- 1. health_status gains 'done' (MATH_SPEC section 9 has five levels).
-- 2. progress_snapshots gains the MATH_SPEC section 14 fields: basis points, done/total
--    points in hundredths, corrected P50/P85/P95 days, raw P85 days, primary method,
--    calibration factor, exact SPI(t), stale flag, the input hash and the MATH_SPEC version
--    (a seeded Monte Carlo result reproduces bit for bit only under the same spec version).
-- 3. project_forecasts gains the cheap freshness key the dashboard checks in one query
--    (as_of, project version, settings key) and a compact card summary.
-- 4. workspace_calibration: the workspace's measured calibration and conformal factor.
-- 5. notifications: a dedupe key so a health change notifies once per project, level and day.
-- New tables carry workspace_id, so reckon_apply_security() (re-run after every migration)
-- enables forced RLS and grants on them.
ALTER TYPE "public"."health_status" ADD VALUE IF NOT EXISTS 'done';
--> statement-breakpoint
ALTER TABLE "progress_snapshots"
  ADD COLUMN IF NOT EXISTS "progress_bp" integer,
  ADD COLUMN IF NOT EXISTS "planned_bp" integer,
  ADD COLUMN IF NOT EXISTS "done_c" bigint DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "total_c" bigint DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "p50_days" integer,
  ADD COLUMN IF NOT EXISTS "p85_days" integer,
  ADD COLUMN IF NOT EXISTS "p95_days" integer,
  ADD COLUMN IF NOT EXISTS "p85_days_raw" integer,
  ADD COLUMN IF NOT EXISTS "forecast_primary" text DEFAULT 'none' NOT NULL,
  ADD COLUMN IF NOT EXISTS "calibration_factor" text,
  ADD COLUMN IF NOT EXISTS "spi_t" text,
  ADD COLUMN IF NOT EXISTS "stale" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "input_hash" text,
  ADD COLUMN IF NOT EXISTS "spec_version" text,
  ADD COLUMN IF NOT EXISTS "computed_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "project_forecasts"
  ADD COLUMN IF NOT EXISTS "as_of" date,
  ADD COLUMN IF NOT EXISTS "project_version" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "settings_key" text,
  ADD COLUMN IF NOT EXISTS "spec_version" text,
  ADD COLUMN IF NOT EXISTS "summary" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_forecasts_project_time_idx" ON "project_forecasts" USING btree ("workspace_id", "project_id", "computed_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_calibration" (
  "workspace_id" uuid PRIMARY KEY NOT NULL REFERENCES "public"."workspaces"("id") ON DELETE cascade,
  "forecasts" integer DEFAULT 0 NOT NULL,
  "hits" integer DEFAULT 0 NOT NULL,
  "projects" integer DEFAULT 0 NOT NULL,
  "rate" text,
  "factor" text,
  "computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_dedupe_key" ON "notifications" USING btree ("workspace_id", "user_id", ("data" ->> 'dedupeKey')) WHERE "data" ? 'dedupeKey';
--> statement-breakpoint
CALL public.reckon_apply_security();
