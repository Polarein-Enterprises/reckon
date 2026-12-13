-- A5-SVC (MATH_SPEC 1.4.0, sections 21-23): any kind of work.
-- task_categories: workspace-defined kinds of work. Every workspace gets the section 21 defaults: existing ones are
--   backfilled below (before reckon_apply_security() turns row level security on for the new table), new ones by the
--   reckon_seed_task_categories trigger, which runs as the inserting role under its own RLS context.
-- task_recurrences: a recurring task; each occurrence is a task row with tasks.recurrence_id (21.3). workspace_id +
--   project_id, so reckon_apply_security() gives it forced RLS, workspace_isolation and guest_project_scope.
-- tasks.category_id / estimate_hours / recurrence_id: optional; null keeps every earlier number unchanged (21.0).
CREATE TYPE "public"."recurrence_rule" AS ENUM('weekly', 'monthly', 'working_days');--> statement-breakpoint
CREATE TABLE "task_categories" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_categories_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "task_categories_name_check" CHECK (char_length(btrim("task_categories"."name")) between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "task_recurrences" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"rule" "recurrence_rule" NOT NULL,
	"every_n" integer DEFAULT 1 NOT NULL,
	"anchor_date" date NOT NULL,
	"next_due" date NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_recurrences_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "task_recurrences_every_check" CHECK ("task_recurrences"."every_n" between 1 and 365)
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "estimate_hours" numeric(8, 2);--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "recurrence_id" uuid;--> statement-breakpoint
ALTER TABLE "task_categories" ADD CONSTRAINT "task_categories_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_recurrences" ADD CONSTRAINT "task_recurrences_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_recurrences" ADD CONSTRAINT "task_recurrences_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_recurrences" ADD CONSTRAINT "task_recurrences_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "task_categories_name_key" ON "task_categories" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX "task_categories_position_idx" ON "task_categories" USING btree ("workspace_id","position");--> statement-breakpoint
CREATE INDEX "task_recurrences_project_idx" ON "task_recurrences" USING btree ("workspace_id","project_id");--> statement-breakpoint
CREATE INDEX "task_recurrences_due_idx" ON "task_recurrences" USING btree ("workspace_id","active","next_due");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_category_fk" FOREIGN KEY ("workspace_id","category_id") REFERENCES "public"."task_categories"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_recurrence_fk" FOREIGN KEY ("workspace_id","recurrence_id") REFERENCES "public"."task_recurrences"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tasks_category_idx" ON "tasks" USING btree ("workspace_id","category_id");--> statement-breakpoint
CREATE INDEX "tasks_recurrence_idx" ON "tasks" USING btree ("workspace_id","recurrence_id");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_estimate_hours_check" CHECK ("tasks"."estimate_hours" is null or ("tasks"."estimate_hours" >= 0 and "tasks"."estimate_hours" <= 10000));
--> statement-breakpoint
-- Section 21 defaults for every existing workspace. The owner is bound by FORCE ROW LEVEL SECURITY on workspaces and
-- sets no workspace context here, so forcing is lifted for this one statement (reckon_apply_security() below forces it
-- again, in the same transaction). task_categories has no row level security yet.
ALTER TABLE public.workspaces NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO "task_categories" ("workspace_id", "name", "position")
SELECT w.id, d.name, d.position
FROM "workspaces" w
CROSS JOIN (VALUES ('Build', 0), ('Fix', 1), ('Design', 2), ('Write', 3), ('Research', 4), ('Review', 5), ('Operate', 6), ('Support', 7), ('Other', 8)) AS d(name, position)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE public.workspaces FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- New workspaces get the same defaults. SECURITY INVOKER: the insert is checked by the task_categories policies with
-- the creator's app.workspace_id, which must already be the new workspace for the workspaces insert to pass.
CREATE OR REPLACE FUNCTION public.reckon_seed_task_categories()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  INSERT INTO public.task_categories (workspace_id, name, position)
  SELECT NEW.id, d.name, d.position
  FROM (VALUES ('Build', 0), ('Fix', 1), ('Design', 2), ('Write', 3), ('Research', 4), ('Review', 5), ('Operate', 6), ('Support', 7), ('Other', 8)) AS d(name, position)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reckon_seed_task_categories() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS workspaces_seed_task_categories ON public.workspaces;
--> statement-breakpoint
CREATE TRIGGER workspaces_seed_task_categories
AFTER INSERT ON public.workspaces
FOR EACH ROW EXECUTE FUNCTION public.reckon_seed_task_categories();
--> statement-breakpoint
-- Security procedure redefined (as in 0012) with the guest scope of task_categories.
CREATE OR REPLACE PROCEDURE public.reckon_apply_security()
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $proc$
DECLARE
  t record;
  f record;
  ctx constant text := $$nullif(current_setting('app.workspace_id', true), '')::uuid$$;
  me constant text := $$nullif(current_setting('app.user_id', true), '')::uuid$$;
  append_only constant text[] := ARRAY['activity_log', 'task_events', 'score_adjustments'];
  a text;
  own text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reckon_app') THEN
    RAISE EXCEPTION 'role reckon_app does not exist; create it (NOBYPASSRLS, no ownership) before migrating';
  END IF;

  GRANT USAGE ON SCHEMA public TO reckon_app;

  -- workspaces: the row's own id is the workspace id.
  ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.workspaces FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS workspace_isolation ON public.workspaces;
  EXECUTE format('CREATE POLICY workspace_isolation ON public.workspaces USING (id = %s) WITH CHECK (id = %s)', ctx, ctx);
  REVOKE ALL ON public.workspaces FROM reckon_app;
  GRANT SELECT, INSERT, UPDATE ON public.workspaces TO reckon_app;

  -- every other table with a workspace_id column
  FOR t IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute at ON at.attrelid = c.oid AND at.attname = 'workspace_id' AND NOT at.attisdropped
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'workspaces'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t.relname);
    EXECUTE format('DROP POLICY IF EXISTS workspace_isolation ON public.%I', t.relname);
    EXECUTE format(
      'CREATE POLICY workspace_isolation ON public.%I USING (workspace_id = %s) WITH CHECK (workspace_id = %s)',
      t.relname, ctx, ctx);
    EXECUTE format('REVOKE ALL ON public.%I FROM reckon_app', t.relname);
    IF t.relname = ANY (append_only) THEN
      EXECUTE format('GRANT SELECT, INSERT ON public.%I TO reckon_app', t.relname);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO reckon_app', t.relname);
    END IF;
  END LOOP;

  -- Guests only read projects they are a member of (RF6). RESTRICTIVE: ANDed with the
  -- workspace policy. app.user_id empty (jobs, public share) is not a guest.
  DROP POLICY IF EXISTS guest_project_scope ON public.projects;
  CREATE POLICY guest_project_scope ON public.projects AS RESTRICTIVE FOR SELECT
    USING ((SELECT public.app_is_guest()) IS NOT TRUE
           OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = projects.id AND pm.user_id = nullif(current_setting('app.user_id', true), '')::uuid));
  DROP POLICY IF EXISTS guest_project_scope ON public.project_members;
  CREATE POLICY guest_project_scope ON public.project_members AS RESTRICTIVE FOR SELECT
    USING ((SELECT public.app_is_guest()) IS NOT TRUE OR user_id = nullif(current_setting('app.user_id', true), '')::uuid);
  FOR f IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute w ON w.attrelid = c.oid AND w.attname = 'workspace_id' AND NOT w.attisdropped
    JOIN pg_attribute p ON p.attrelid = c.oid AND p.attname = 'project_id' AND NOT p.attisdropped
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('projects', 'project_members')
  LOOP
    -- RV3: rows with no project that belong to the guest themselves stay readable: their own frozen
    -- monthly score (score_entries through their people row) and their own workspace-level notifications.
    own := CASE f.relname
      WHEN 'score_entries' THEN format(
        ' OR (score_entries.project_id IS NULL AND EXISTS (SELECT 1 FROM public.people pe WHERE pe.workspace_id = score_entries.workspace_id AND pe.id = score_entries.person_id AND pe.user_id = %s))',
        me)
      WHEN 'notifications' THEN format(' OR (notifications.project_id IS NULL AND notifications.user_id = %s)', me)
      ELSE ''
    END;
    EXECUTE format('DROP POLICY IF EXISTS guest_project_scope ON public.%I', f.relname);
    EXECUTE format(
      'CREATE POLICY guest_project_scope ON public.%I AS RESTRICTIVE FOR SELECT USING ((SELECT public.app_is_guest()) IS NOT TRUE OR (project_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = %I.project_id AND pm.user_id = %s))%s)',
      f.relname, f.relname, me, own);
  END LOOP;

  -- A5-SVC: task categories are workspace-level (no project_id). A guest reads only the categories of tasks it can
  -- read (the EXISTS runs under the tasks policies, guest_project_scope included), so a category name used only in
  -- other projects never reaches a client. Guests never write categories (founders and admins manage them).
  DROP POLICY IF EXISTS guest_category_scope ON public.task_categories;
  CREATE POLICY guest_category_scope ON public.task_categories AS RESTRICTIVE FOR SELECT
    USING ((SELECT public.app_is_guest()) IS NOT TRUE
           OR EXISTS (SELECT 1 FROM public.tasks t WHERE t.workspace_id = task_categories.workspace_id AND t.category_id = task_categories.id));
  DROP POLICY IF EXISTS guest_no_insert ON public.task_categories;
  CREATE POLICY guest_no_insert ON public.task_categories AS RESTRICTIVE FOR INSERT
    WITH CHECK ((SELECT public.app_is_guest()) IS NOT TRUE);
  DROP POLICY IF EXISTS guest_no_update ON public.task_categories;
  CREATE POLICY guest_no_update ON public.task_categories AS RESTRICTIVE FOR UPDATE
    USING ((SELECT public.app_is_guest()) IS NOT TRUE);
  DROP POLICY IF EXISTS guest_no_delete ON public.task_categories;
  CREATE POLICY guest_no_delete ON public.task_categories AS RESTRICTIVE FOR DELETE
    USING ((SELECT public.app_is_guest()) IS NOT TRUE);

  -- Better Auth tables: global (no workspace_id), the documented exception to workspace RLS.
  -- Row level security cannot key them: Better Auth looks a session up by its token and an
  -- account by provider id before any user or workspace is known, so there is no setting to
  -- compare against. They hold no project data. Least privilege instead: the app role gets
  -- only the verbs Better Auth uses. In particular it can never DELETE a user (nothing in
  -- the product deletes users; erasure is an owner-run operation) and has no TRUNCATE.
  REVOKE ALL ON public."user" FROM reckon_app;
  GRANT SELECT, INSERT, UPDATE ON public."user" TO reckon_app;
  FOREACH a IN ARRAY ARRAY['session', 'account', 'verification'] LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM reckon_app', a);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO reckon_app', a);
  END LOOP;

  -- pg-boss (queue tables; no workspace data, payloads carry ids only). Installed by
  -- `pnpm db:migrate` as the owner; the app role gets DML and nothing else, so it can send
  -- and work jobs but never run DDL (queue creation happens in the migration).
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'pgboss') THEN
    REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
    GRANT USAGE ON SCHEMA pgboss TO reckon_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO reckon_app;
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA pgboss TO reckon_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO reckon_app;
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA pgboss GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO reckon_app', current_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA pgboss GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO reckon_app', current_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA pgboss GRANT EXECUTE ON FUNCTIONS TO reckon_app', current_user);
  END IF;

  -- Lets the SECURITY DEFINER functions (running as the owner, which FORCE ROW LEVEL SECURITY
  -- also binds) read the tables they need. The predicate is only true inside a definer
  -- function: session_user is the caller (reckon_app), current_user the function owner.
  FOREACH a IN ARRAY ARRAY['workspaces', 'memberships', 'share_links', 'notion_webhook_slots'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS definer_functions ON public.%I', a);
    EXECUTE format(
      'CREATE POLICY definer_functions ON public.%I FOR ALL TO %I USING (session_user <> current_user) WITH CHECK (session_user <> current_user)',
      a, current_user);
  END LOOP;
  FOREACH a IN ARRAY ARRAY['notion_connections', 'integrations', 'invitations'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS definer_functions ON public.%I', a);
    EXECUTE format(
      'CREATE POLICY definer_functions ON public.%I FOR SELECT TO %I USING (session_user <> current_user)',
      a, current_user);
  END LOOP;

  -- Every SECURITY DEFINER function in public pins the search_path, pg_temp last.
  FOR f IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, public, pg_temp', f.sig);
  END LOOP;
END
$proc$;
--> statement-breakpoint
REVOKE ALL ON PROCEDURE public.reckon_apply_security() FROM PUBLIC;
--> statement-breakpoint
CALL public.reckon_apply_security();
