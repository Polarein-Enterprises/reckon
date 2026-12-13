-- Hand-written (drizzle-kit generate --custom).
-- 1. Least privilege on the Better Auth tables (no DELETE on "user") and grants on the
--    pg-boss schema, by redefining reckon_apply_security(). Documented in the procedure.
-- 2. app_list_workspace_ids(): lets the worker (no request, so no workspace context) find
--    every workspace to fan jobs out per workspace. Returns ids only.
CREATE OR REPLACE PROCEDURE public.reckon_apply_security()
LANGUAGE plpgsql
AS $proc$
DECLARE
  t record;
  ctx constant text := $$nullif(current_setting('app.workspace_id', true), '')::uuid$$;
  append_only constant text[] := ARRAY['activity_log', 'task_events', 'score_adjustments'];
  a text;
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
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped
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

  -- Lets the SECURITY DEFINER functions below (running as the owner, which is also
  -- subject to FORCE ROW LEVEL SECURITY) read the three tables they need. The
  -- predicate is only true inside a definer function: session_user is the caller
  -- (reckon_app) while current_user is the function owner.
  FOREACH a IN ARRAY ARRAY['workspaces', 'memberships', 'share_links'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS definer_functions ON public.%I', a);
    EXECUTE format(
      'CREATE POLICY definer_functions ON public.%I FOR ALL TO %I USING (session_user <> current_user) WITH CHECK (session_user <> current_user)',
      a, current_user);
  END LOOP;
END
$proc$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.app_list_workspace_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT id FROM public.workspaces ORDER BY created_at, id
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_list_workspace_ids() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_list_workspace_ids() TO reckon_app;
--> statement-breakpoint
CALL public.reckon_apply_security();
