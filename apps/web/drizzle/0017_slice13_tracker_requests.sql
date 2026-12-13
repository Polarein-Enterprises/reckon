-- E8 / E9 / GitHub commits (Slice 13).
-- tasks: tracker parity fields (reviewer, assigned-by, rework confirmed + reason, delivery phase, module, feature id,
--   output and source URLs (http/https only), origin, UAT criteria, evidence notes, sprint, informational progress %).
--   Planned start / end reuse start_date / due_date, actual completion is completed_at, the rework count is revisions.
-- task_events.reason + kind start_changed: a lead's move of the planned start / end records why.
-- task_requests (blocker | request | note on a project or task), task_request_mentions (people tagged), replies are
--   comments.request_id. Both new tables have workspace_id and project_id, so reckon_apply_security() adds
--   workspace_isolation and guest_project_scope; guests also may only write rows of projects they belong to.
-- notifications: actor, task and request columns; readable, updatable and deletable only by the recipient.
-- github_repos.cursor_commit_at + github_seen_commits: default-branch commits outside merged PRs, deduplicated by sha.
ALTER TYPE "public"."task_event_kind" ADD VALUE 'start_changed' BEFORE 'milestone_changed';--> statement-breakpoint
CREATE TABLE "task_request_mentions" (
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_request_mentions_pk" PRIMARY KEY("workspace_id","request_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "task_requests" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"kind" text DEFAULT 'request' NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"created_by_user_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by_user_id" uuid,
	"resolved_at" timestamp with time zone,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_requests_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "task_requests_kind_check" CHECK ("task_requests"."kind" in ('blocker', 'request', 'note')),
	CONSTRAINT "task_requests_status_check" CHECK ("task_requests"."status" in ('open', 'resolved', 'withdrawn')),
	CONSTRAINT "task_requests_title_check" CHECK (char_length(btrim("task_requests"."title")) between 1 and 200),
	CONSTRAINT "task_requests_body_check" CHECK (char_length("task_requests"."body") <= 5000),
	CONSTRAINT "task_requests_closed_check" CHECK (("task_requests"."status" = 'open') = ("task_requests"."resolved_at" is null))
);
--> statement-breakpoint
CREATE TABLE "github_seen_commits" (
	"workspace_id" uuid NOT NULL,
	"repo_id" uuid NOT NULL,
	"sha" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_seen_commits_pk" PRIMARY KEY("workspace_id","repo_id","sha")
);
--> statement-breakpoint
ALTER TABLE "task_events" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "reviewer_person_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "assigned_by_person_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "rework_confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "rework_reason" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "delivery_phase" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "module" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "feature_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "output_url" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "uat_criteria" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "evidence_notes" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "sprint" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "progress_pct" integer;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "actor_user_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "github_repos" ADD COLUMN "cursor_commit_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_request_mentions" ADD CONSTRAINT "task_request_mentions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_request_mentions" ADD CONSTRAINT "task_request_mentions_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_request_mentions" ADD CONSTRAINT "task_request_mentions_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "public"."task_requests"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_request_mentions" ADD CONSTRAINT "task_request_mentions_person_fk" FOREIGN KEY ("workspace_id","person_id") REFERENCES "public"."people"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_requests" ADD CONSTRAINT "task_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_requests" ADD CONSTRAINT "task_requests_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_requests" ADD CONSTRAINT "task_requests_resolved_by_user_id_user_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_requests" ADD CONSTRAINT "task_requests_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_requests" ADD CONSTRAINT "task_requests_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_seen_commits" ADD CONSTRAINT "github_seen_commits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_seen_commits" ADD CONSTRAINT "github_seen_commits_repo_fk" FOREIGN KEY ("workspace_id","repo_id") REFERENCES "public"."github_repos"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_request_mentions_person_idx" ON "task_request_mentions" USING btree ("workspace_id","person_id");--> statement-breakpoint
CREATE INDEX "task_requests_project_time_idx" ON "task_requests" USING btree ("workspace_id","project_id","created_at");--> statement-breakpoint
CREATE INDEX "task_requests_task_idx" ON "task_requests" USING btree ("workspace_id","task_id","status");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_reviewer_fk" FOREIGN KEY ("workspace_id","reviewer_person_id") REFERENCES "public"."people"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assigned_by_fk" FOREIGN KEY ("workspace_id","assigned_by_person_id") REFERENCES "public"."people"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "public"."task_requests"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "public"."task_requests"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_request_idx" ON "comments" USING btree ("workspace_id","request_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_user_time_idx" ON "notifications" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_delivery_phase_check" CHECK ("tasks"."delivery_phase" is null or "tasks"."delivery_phase" in ('pre', 'during', 'post'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_origin_check" CHECK ("tasks"."origin" is null or "tasks"."origin" in ('manual', 'meeting', 'promote', 'git'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_output_url_check" CHECK ("tasks"."output_url" is null or ("tasks"."output_url" ~* '^https?://' and char_length("tasks"."output_url") <= 2000));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_source_url_check" CHECK ("tasks"."source_url" is null or ("tasks"."source_url" ~* '^https?://' and char_length("tasks"."source_url") <= 2000));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_progress_pct_check" CHECK ("tasks"."progress_pct" is null or "tasks"."progress_pct" between 0 and 100);--> statement-breakpoint
-- A notification is its recipient's alone. No user in the context (jobs) sees every row of the workspace, as for
-- every table. INSERT stays open (the actor writes rows for other people). RESTRICTIVE: ANDed with workspace_isolation.
CREATE POLICY recipient_only_select ON public.notifications AS RESTRICTIVE FOR SELECT
  USING (nullif(current_setting('app.user_id', true), '') IS NULL OR user_id = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY recipient_only_update ON public.notifications AS RESTRICTIVE FOR UPDATE
  USING (nullif(current_setting('app.user_id', true), '') IS NULL OR user_id = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY recipient_only_delete ON public.notifications AS RESTRICTIVE FOR DELETE
  USING (nullif(current_setting('app.user_id', true), '') IS NULL OR user_id = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
-- Guests write requests, mentions and replies only on projects they are a member of (reading is guest_project_scope).
CREATE POLICY guest_write_scope ON public.task_requests AS RESTRICTIVE FOR INSERT
  WITH CHECK ((SELECT public.app_is_guest()) IS NOT TRUE OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = task_requests.project_id AND pm.user_id = nullif(current_setting('app.user_id', true), '')::uuid));
--> statement-breakpoint
CREATE POLICY guest_write_scope ON public.task_request_mentions AS RESTRICTIVE FOR INSERT
  WITH CHECK ((SELECT public.app_is_guest()) IS NOT TRUE OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = task_request_mentions.project_id AND pm.user_id = nullif(current_setting('app.user_id', true), '')::uuid));
--> statement-breakpoint
-- Guests never see GitHub internals.
CREATE POLICY guest_none ON public.github_seen_commits AS RESTRICTIVE FOR ALL
  USING ((SELECT public.app_is_guest()) IS NOT TRUE) WITH CHECK ((SELECT public.app_is_guest()) IS NOT TRUE);
--> statement-breakpoint
CALL public.reckon_apply_security();
