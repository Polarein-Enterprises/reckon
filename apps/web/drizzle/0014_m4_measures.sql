-- M4-SVC (MATH_SPEC 1.3.0, sections 12.1 and 18-20).
-- milestone_forecasts: one row per milestone per day with its P85 forecast (raw and corrected) and, once the
--   milestone's work items are all done, the actual finish. The nightly calibration fits the workspace's own milestone
--   factor from these rows (as 7.6 does for projects). workspace_id + project_id, so reckon_apply_security() gives it
--   forced RLS, the workspace_isolation policy and the guest_project_scope policy like every project table.
-- workspace_calibration.milestone_*: the fitted milestone factor in use (null = the engine default) and its evidence.
-- project_forecasts.measures: the heavy per-project measures of 19-20, cached under the same input hash as `result`.
-- leaderboard_snapshots.spec_version / shrinkage: boards frozen from 1.3.0 on are ranked on shrunk rates (12.1);
--   older rows keep a null version and are shown exactly as stored.
CREATE TABLE "milestone_forecasts" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"milestone_id" uuid NOT NULL,
	"made_on" date NOT NULL,
	"due_date" date,
	"p85_days_raw" integer,
	"p85_days" integer,
	"p85_date" date,
	"factor" text NOT NULL,
	"input_hash" text NOT NULL,
	"spec_version" text NOT NULL,
	"actual_finish" date,
	"actual_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "milestone_forecasts_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "milestone_forecasts_milestone_day_key" UNIQUE("milestone_id","made_on")
);
--> statement-breakpoint
ALTER TABLE "workspace_calibration" ADD COLUMN "milestone_factor" text;--> statement-breakpoint
ALTER TABLE "workspace_calibration" ADD COLUMN "milestone_forecasts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_calibration" ADD COLUMN "milestone_projects" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_forecasts" ADD COLUMN "measures" jsonb;--> statement-breakpoint
ALTER TABLE "leaderboard_snapshots" ADD COLUMN "spec_version" text;--> statement-breakpoint
ALTER TABLE "leaderboard_snapshots" ADD COLUMN "shrinkage" jsonb;--> statement-breakpoint
ALTER TABLE "milestone_forecasts" ADD CONSTRAINT "milestone_forecasts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_forecasts" ADD CONSTRAINT "milestone_forecasts_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_forecasts" ADD CONSTRAINT "milestone_forecasts_milestone_fk" FOREIGN KEY ("workspace_id","milestone_id") REFERENCES "public"."milestones"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "milestone_forecasts_project_day_idx" ON "milestone_forecasts" USING btree ("workspace_id","project_id","made_on");--> statement-breakpoint
CALL public.reckon_apply_security();
