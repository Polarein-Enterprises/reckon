-- Hand-written (drizzle-kit generate --custom; no schema change, the snapshot is unchanged). Review R2-9 / RV3.
-- guest_project_scope required project_id IS NOT NULL, so a guest could not read rows that belong to
-- them but to no project: their frozen monthly score (score_entries, project_id null), which made
-- their frozen months recompute live and drift from the frozen value, and their workspace-level
-- notifications. reckon_apply_security() (re-run after every migration) now adds, for those two
-- tables only, "or the row has no project and is the guest's own". Everything else is unchanged from
-- the 0007 definition.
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
