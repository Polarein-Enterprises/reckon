-- Hand-written: row level security, least-privilege grants, SECURITY DEFINER functions.
-- Idempotent. `reckon_apply_security()` is re-run by scripts/migrate.ts after every
-- migration run so tables added by later drizzle-kit migrations are covered too.
--
-- Model: reckon_owner owns everything and runs migrations. reckon_app (the app role)
-- owns nothing and only gets DML. Every table that has a workspace_id column gets
-- RLS enabled AND forced, plus one policy comparing workspace_id with the
-- transaction-local setting app.workspace_id. NULLIF guards against the empty string
-- a custom GUC reverts to after a transaction that set it locally.

CREATE OR REPLACE PROCEDURE public.reckon_apply_security()
LANGUAGE plpgsql
AS $proc$
DECLARE
  t record;
  ctx constant text := $$nullif(current_setting('app.workspace_id', true), '')::uuid$$;
  append_only constant text[] := ARRAY['activity_log', 'task_events', 'score_adjustments'];
  auth_tables constant text[] := ARRAY['user', 'session', 'account', 'verification'];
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

  -- Better Auth tables: global, the documented exception to workspace RLS.
  FOREACH a IN ARRAY auth_tables LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM reckon_app', a);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO reckon_app', a);
  END LOOP;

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

-- Workspaces and role for a user, usable before the workspace context is known.
-- The caller must have set app.user_id to the same id (see withUser in src/db/rls.ts),
-- so a session can only list its own memberships.
CREATE OR REPLACE FUNCTION public.app_user_workspaces(p_user_id uuid)
RETURNS TABLE (workspace_id uuid, workspace_name text, role public.membership_role)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT m.workspace_id, w.name, m.role
  FROM public.memberships m
  JOIN public.workspaces w ON w.id = m.workspace_id
  WHERE m.user_id = p_user_id
    AND p_user_id = nullif(current_setting('app.user_id', true), '')::uuid
  ORDER BY m.created_at, m.workspace_id
$fn$;
--> statement-breakpoint

-- Resolves a public share link by the SHA-256 hash of its token. Returns a row only if
-- the link is not revoked and not expired, and counts the view. Returns the password
-- hash so the server can verify a password; it never reaches the browser.
CREATE OR REPLACE FUNCTION public.app_resolve_share_token(p_token_hash text)
RETURNS TABLE (share_link_id uuid, workspace_id uuid, project_id uuid, settings jsonb, password_hash text)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  UPDATE public.share_links s
  SET view_count = s.view_count + 1, last_viewed_at = now()
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND (s.expires_at IS NULL OR s.expires_at > now())
  RETURNING
    s.id,
    s.workspace_id,
    s.project_id,
    jsonb_build_object(
      'hideNames', s.hide_names,
      'hideTaskDetails', s.hide_task_details,
      'dialOnly', s.dial_only,
      'hasPassword', s.password_hash IS NOT NULL,
      'expiresAt', s.expires_at
    ),
    s.password_hash
$fn$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_user_workspaces(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_resolve_share_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_workspaces(uuid) TO reckon_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_resolve_share_token(text) TO reckon_app;
--> statement-breakpoint

CALL public.reckon_apply_security();
