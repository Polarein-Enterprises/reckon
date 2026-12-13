-- E3 (Slice 13): difficulty-weighted contribution inputs and GitHub evidence.
-- tasks.difficulty / ai_leverage / difficulty_source / difficulty_set_by / difficulty_set_at / revisions: the TASKS.md
--   Slice 13 contract, all optional. difficulty is checked by reckon_difficulty_valid(): exactly the six factors, each
--   an integer 1-5.
-- tasks.number + workspaces.task_seq: a per-workspace task number (key RK-<number>) given by a BEFORE INSERT trigger,
--   so branch names, PR titles and commit messages can name a task. Existing tasks are numbered by creation order.
-- people.role_family: optional, for leaderboard normalisation.
-- github_integrations (workspace token), github_user_connections (each member's own token), github_repos (polled
--   repos, optionally linked to a project), person_identities (git email/login -> person), task_code_stats (evidence
--   per project, task, identity and repo): workspace tables, so reckon_apply_security() (called at the end) forces RLS,
--   adds workspace_isolation and grants reckon_app DML only; github_repos and task_code_stats have project_id, so they
--   also get guest_project_scope. Extra policies below: guests never touch GitHub settings or identities and never
--   write evidence; a member reads and writes only their own github_user_connections row; admins list connections
--   through app_github_user_connections(), which returns no token and no emails.
-- The workspace setting trust_suggested_difficulty lives in workspaces.settings (jsonb, workspace-settings.ts).
CREATE TABLE "github_integrations" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"encrypted_token" text NOT NULL,
	"account_login" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"last_polled_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_integrations_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "github_integrations_workspace_key" UNIQUE("workspace_id"),
	CONSTRAINT "github_integrations_status_check" CHECK ("github_integrations"."status" in ('active', 'error'))
);
--> statement-breakpoint
CREATE TABLE "github_repos" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"full_name" text NOT NULL,
	"project_id" uuid,
	"user_connection_id" uuid,
	"cursor_merged_at" timestamp with time zone,
	"cursor_pr_number" integer,
	"etag" text,
	"last_polled_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_repos_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "github_repos_workspace_full_name_key" UNIQUE("workspace_id","full_name")
);
--> statement-breakpoint
CREATE TABLE "github_user_connections" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"encrypted_token" text NOT NULL,
	"github_login" text NOT NULL,
	"verified_emails" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_user_connections_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "github_user_connections_user_key" UNIQUE("workspace_id","user_id"),
	CONSTRAINT "github_user_connections_status_check" CHECK ("github_user_connections"."status" in ('active', 'error'))
);
--> statement-breakpoint
CREATE TABLE "person_identities" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text DEFAULT 'email' NOT NULL,
	"value" text NOT NULL,
	"person_id" uuid,
	"display_name" text,
	"mapped_by_user_id" uuid,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_identities_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "person_identities_value_key" UNIQUE("workspace_id","kind","value"),
	CONSTRAINT "person_identities_kind_check" CHECK ("person_identities"."kind" in ('email', 'login')),
	CONSTRAINT "person_identities_value_check" CHECK ("person_identities"."value" = lower("person_identities"."value") and char_length("person_identities"."value") between 1 and 320)
);
--> statement-breakpoint
CREATE TABLE "task_code_stats" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"identity_id" uuid NOT NULL,
	"person_id" uuid,
	"repo" text NOT NULL,
	"additions" integer DEFAULT 0 NOT NULL,
	"deletions" integer DEFAULT 0 NOT NULL,
	"files" integer DEFAULT 0 NOT NULL,
	"commits" integer DEFAULT 0 NOT NULL,
	"prs_merged" integer DEFAULT 0 NOT NULL,
	"generated_lines" integer DEFAULT 0 NOT NULL,
	"last_sha" text,
	"last_pr_number" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_code_stats_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "task_code_stats_evidence_key" UNIQUE NULLS NOT DISTINCT("workspace_id","project_id","task_id","identity_id","repo"),
	CONSTRAINT "task_code_stats_counts_check" CHECK ("task_code_stats"."additions" >= 0 and "task_code_stats"."deletions" >= 0 and "task_code_stats"."files" >= 0 and "task_code_stats"."commits" >= 0 and "task_code_stats"."prs_merged" >= 0 and "task_code_stats"."generated_lines" >= 0)
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "task_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "role_family" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "difficulty" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "ai_leverage" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "difficulty_source" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "difficulty_set_by" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "difficulty_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "revisions" integer;--> statement-breakpoint
ALTER TABLE "github_integrations" ADD CONSTRAINT "github_integrations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_integrations" ADD CONSTRAINT "github_integrations_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repos" ADD CONSTRAINT "github_repos_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repos" ADD CONSTRAINT "github_repos_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_repos" ADD CONSTRAINT "github_repos_user_connection_fk" FOREIGN KEY ("workspace_id","user_connection_id") REFERENCES "public"."github_user_connections"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_user_connections" ADD CONSTRAINT "github_user_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_user_connections" ADD CONSTRAINT "github_user_connections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_user_connections" ADD CONSTRAINT "github_user_connections_person_fk" FOREIGN KEY ("workspace_id","person_id") REFERENCES "public"."people"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_identities" ADD CONSTRAINT "person_identities_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_identities" ADD CONSTRAINT "person_identities_mapped_by_user_id_user_id_fk" FOREIGN KEY ("mapped_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_identities" ADD CONSTRAINT "person_identities_person_fk" FOREIGN KEY ("workspace_id","person_id") REFERENCES "public"."people"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_code_stats" ADD CONSTRAINT "task_code_stats_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_code_stats" ADD CONSTRAINT "task_code_stats_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_code_stats" ADD CONSTRAINT "task_code_stats_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_code_stats" ADD CONSTRAINT "task_code_stats_identity_fk" FOREIGN KEY ("workspace_id","identity_id") REFERENCES "public"."person_identities"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_code_stats" ADD CONSTRAINT "task_code_stats_person_fk" FOREIGN KEY ("workspace_id","person_id") REFERENCES "public"."people"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "person_identities_person_idx" ON "person_identities" USING btree ("workspace_id","person_id");--> statement-breakpoint
CREATE INDEX "task_code_stats_person_idx" ON "task_code_stats" USING btree ("workspace_id","person_id");--> statement-breakpoint
CREATE INDEX "task_code_stats_task_idx" ON "task_code_stats" USING btree ("workspace_id","task_id");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_difficulty_set_by_user_id_fk" FOREIGN KEY ("difficulty_set_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.reckon_difficulty_valid(d jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE STRICT
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT CASE WHEN jsonb_typeof(d) <> 'object' THEN false ELSE
    (SELECT count(*) FROM jsonb_object_keys(d)) = 6
    AND (SELECT count(*) FROM unnest(ARRAY['scope', 'novelty', 'skill', 'iteration', 'coordination', 'risk']) AS k
         WHERE d ->> k IN ('1', '2', '3', '4', '5') AND jsonb_typeof(d -> k) = 'number') = 6
  END
$fn$;
--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_difficulty_check" CHECK ("tasks"."difficulty" is null or public.reckon_difficulty_valid("tasks"."difficulty"));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_difficulty_source_check" CHECK ("tasks"."difficulty_source" is null or "tasks"."difficulty_source" in ('ai', 'rule', 'lead'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_difficulty_has_source_check" CHECK ("tasks"."difficulty" is null or "tasks"."difficulty_source" is not null);--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_ai_leverage_check" CHECK ("tasks"."ai_leverage" is null or "tasks"."ai_leverage" in ('none', 'partial', 'heavy'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_revisions_check" CHECK ("tasks"."revisions" is null or "tasks"."revisions" >= 0);
--> statement-breakpoint
-- Number the existing tasks per workspace, oldest first. The owner is bound by FORCE ROW LEVEL SECURITY and sets no
-- workspace context here, so forcing is lifted for these statements (reckon_apply_security() below forces it again,
-- in the same transaction).
ALTER TABLE public.tasks NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.workspaces NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE public.tasks t SET number = n.rn
FROM (SELECT workspace_id, id, row_number() OVER (PARTITION BY workspace_id ORDER BY created_at, id) AS rn FROM public.tasks) n
WHERE t.workspace_id = n.workspace_id AND t.id = n.id;
--> statement-breakpoint
UPDATE public.workspaces w SET task_seq = coalesce((SELECT max(t.number) FROM public.tasks t WHERE t.workspace_id = w.id), 0);
--> statement-breakpoint
ALTER TABLE public.tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.workspaces FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_number_key" ON "tasks" USING btree ("workspace_id","number");--> statement-breakpoint
-- Every new task takes the workspace's next number. SECURITY INVOKER: the counter row is updated under the inserting
-- role's own RLS context, which must already be the task's workspace for the insert to pass. The row lock on the
-- workspace serialises task inserts of one workspace until commit.
-- ponytail: per-workspace counter lock; a sequence per workspace if task-insert concurrency ever matters.
CREATE OR REPLACE FUNCTION public.reckon_assign_task_number()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  n integer;
BEGIN
  -- Another workspace's row (not visible here) gets 0, and the tasks policy then refuses the insert as usual.
  UPDATE public.workspaces SET task_seq = task_seq + 1 WHERE id = NEW.workspace_id RETURNING task_seq INTO n;
  NEW.number := coalesce(n, 0);
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reckon_assign_task_number() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS tasks_assign_number ON public.tasks;
--> statement-breakpoint
CREATE TRIGGER tasks_assign_number
BEFORE INSERT ON public.tasks
FOR EACH ROW EXECUTE FUNCTION public.reckon_assign_task_number();
--> statement-breakpoint
-- Guests: no GitHub settings, connections, identities or repos; they never write evidence (reading it is limited to
-- their projects by guest_project_scope). RESTRICTIVE, so ANDed with workspace_isolation. Created once here:
-- reckon_apply_security() only drops and recreates the policies it names.
CREATE POLICY guest_none ON public.github_integrations AS RESTRICTIVE FOR ALL
  USING ((SELECT public.app_is_guest()) IS NOT TRUE) WITH CHECK ((SELECT public.app_is_guest()) IS NOT TRUE);
--> statement-breakpoint
CREATE POLICY guest_none ON public.github_repos AS RESTRICTIVE FOR ALL
  USING ((SELECT public.app_is_guest()) IS NOT TRUE) WITH CHECK ((SELECT public.app_is_guest()) IS NOT TRUE);
--> statement-breakpoint
CREATE POLICY guest_none ON public.person_identities AS RESTRICTIVE FOR ALL
  USING ((SELECT public.app_is_guest()) IS NOT TRUE) WITH CHECK ((SELECT public.app_is_guest()) IS NOT TRUE);
--> statement-breakpoint
CREATE POLICY guest_no_insert ON public.task_code_stats AS RESTRICTIVE FOR INSERT
  WITH CHECK ((SELECT public.app_is_guest()) IS NOT TRUE);
--> statement-breakpoint
CREATE POLICY guest_no_update ON public.task_code_stats AS RESTRICTIVE FOR UPDATE
  USING ((SELECT public.app_is_guest()) IS NOT TRUE);
--> statement-breakpoint
CREATE POLICY guest_no_delete ON public.task_code_stats AS RESTRICTIVE FOR DELETE
  USING ((SELECT public.app_is_guest()) IS NOT TRUE);
--> statement-breakpoint
-- A member's own connection only. No user in the context (jobs) reads all rows of the workspace, as for every table.
-- TO reckon_app, so the definer function below (running as the owner) is not narrowed to the caller's own row.
CREATE POLICY own_row ON public.github_user_connections AS RESTRICTIVE FOR ALL TO reckon_app
  USING (nullif(current_setting('app.user_id', true), '') IS NULL OR user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (nullif(current_setting('app.user_id', true), '') IS NULL OR user_id = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
DO $do$
BEGIN
  EXECUTE format('CREATE POLICY definer_functions ON public.github_user_connections FOR SELECT TO %I USING (session_user <> current_user)', current_user);
END
$do$;
--> statement-breakpoint
-- Founders and admins see who has connected GitHub (login and status), never a token or an email.
CREATE OR REPLACE FUNCTION public.app_github_user_connections()
RETURNS TABLE (user_id uuid, person_id uuid, github_login text, status text, created_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT c.user_id, c.person_id, c.github_login, c.status, c.created_at
  FROM public.github_user_connections c
  WHERE c.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.workspace_id = c.workspace_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.role IN ('founder', 'admin'))
  ORDER BY c.github_login
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_github_user_connections() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_github_user_connections() TO reckon_app;
--> statement-breakpoint
CALL public.reckon_apply_security();
