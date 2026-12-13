-- Hand-written. Review follow-ups RF1, RF3, RF4, RF6.
-- 1. RF1: Notion webhook setup slots replace the global handshake table. A handshake is only
--    stored while an admin's slot is pending; tokens are per integration and per workspace.
-- 2. RF3: app_rate_limit_consume (fixed window, also returns the retry-after) for Better Auth's
--    database-backed rate limiter.
-- 3. RF4: index for the latest forecast per project, a retention trigger, and definer hygiene
--    (reckon_apply_security() is not executable by PUBLIC; every SECURITY DEFINER function pins
--    search_path = pg_catalog, public, pg_temp; the definer_functions policies live in
--    reckon_apply_security()).
-- 4. RF6: guests only read projects they are a member of, enforced by a RESTRICTIVE policy on
--    `projects`, `project_members` and every table with a project_id column.

-- ---------------------------------------------------------------- RF1
DROP FUNCTION IF EXISTS public.app_notion_store_handshake(text, text);
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.app_notion_take_handshake(uuid);
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.app_notion_claimed_handshakes();
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.app_notion_resolve_webhook(text, text, uuid);
--> statement-breakpoint
DROP TABLE IF EXISTS public.notion_webhook_handshakes;
--> statement-breakpoint

CREATE TABLE "notion_webhook_slots" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"integration_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"encrypted_token" text,
	"token_hash" text,
	"token_last4" text,
	"received_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notion_webhook_slots_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "notion_webhook_slots_status_check" CHECK ("status" IN ('pending', 'received', 'confirmed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "notion_webhook_slots" ADD CONSTRAINT "notion_webhook_slots_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notion_webhook_slots" ADD CONSTRAINT "notion_webhook_slots_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notion_webhook_slots" ADD CONSTRAINT "notion_webhook_slots_integration_fk" FOREIGN KEY ("workspace_id","integration_id") REFERENCES "public"."integrations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notion_webhook_slots_integration_idx" ON "notion_webhook_slots" USING btree ("integration_id","status");--> statement-breakpoint
-- At most one confirmed token per integration.
CREATE UNIQUE INDEX "notion_webhook_slots_one_confirmed" ON "notion_webhook_slots" USING btree ("integration_id") WHERE "status" = 'confirmed';--> statement-breakpoint

-- Unauthenticated handshake: stored for every slot that is pending right now (normally one).
-- Returns how many slots took it; 0 means the handshake was unsolicited and is dropped.
CREATE OR REPLACE FUNCTION public.app_notion_store_handshake(p_encrypted text, p_hash text, p_last4 text)
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  WITH upd AS (
    UPDATE public.notion_webhook_slots s
    SET status = 'received', encrypted_token = p_encrypted, token_hash = p_hash,
        token_last4 = p_last4, received_at = now()
    WHERE s.status = 'pending' AND s.expires_at > now()
    RETURNING 1
  )
  SELECT count(*)::int FROM upd
$fn$;
--> statement-breakpoint

-- Confirmed tokens that can verify a webhook for this Notion workspace. No global LIMIT: the
-- set is bounded by the integrations of that Notion workspace.
CREATE OR REPLACE FUNCTION public.app_notion_confirmed_tokens(p_notion_workspace_id text)
RETURNS TABLE (workspace_id uuid, integration_id uuid, encrypted_token text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT s.workspace_id, s.integration_id, s.encrypted_token
  FROM public.notion_webhook_slots s
  JOIN public.integrations i ON i.workspace_id = s.workspace_id AND i.id = s.integration_id
  WHERE s.status = 'confirmed'
    AND s.encrypted_token IS NOT NULL
    AND i.provider = 'notion'
    AND i.status = 'active'
    AND (i.external_workspace_id = p_notion_workspace_id OR i.external_workspace_id IS NULL)
$fn$;
--> statement-breakpoint

-- Webhook payload (Notion workspace id, optional data source id) -> our connections, limited to
-- the integration whose token verified the request (null when the env token did).
CREATE OR REPLACE FUNCTION public.app_notion_resolve_webhook(
  p_notion_workspace_id text,
  p_data_source_id text,
  p_workspace_id uuid,
  p_integration_id uuid
)
RETURNS TABLE (workspace_id uuid, connection_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT c.workspace_id, c.id
  FROM public.notion_connections c
  JOIN public.integrations i ON i.workspace_id = c.workspace_id AND i.id = c.integration_id
  WHERE i.provider = 'notion'
    AND i.status = 'active'
    AND (i.external_workspace_id = p_notion_workspace_id
         OR (i.external_workspace_id IS NULL AND p_data_source_id IS NOT NULL))
    AND (p_data_source_id IS NULL OR c.data_source_id = p_data_source_id)
    AND (p_workspace_id IS NULL OR c.workspace_id = p_workspace_id)
    AND (p_integration_id IS NULL OR c.integration_id = p_integration_id)
$fn$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_notion_store_handshake(text, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_notion_confirmed_tokens(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_notion_resolve_webhook(text, text, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_notion_store_handshake(text, text, text) TO reckon_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_notion_confirmed_tokens(text) TO reckon_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_notion_resolve_webhook(text, text, uuid, uuid) TO reckon_app;
--> statement-breakpoint

-- ---------------------------------------------------------------- RF3
-- Fixed window, like app_rate_limit_hit, but also says how long until the window frees up.
CREATE OR REPLACE FUNCTION public.app_rate_limit_consume(p_key text, p_limit integer, p_window_seconds integer)
RETURNS TABLE (allowed boolean, retry_after integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  w timestamptz;
  n integer;
BEGIN
  IF p_window_seconds < 1 OR p_limit < 1 OR length(p_key) > 300 THEN
    RAISE EXCEPTION 'invalid rate limit arguments';
  END IF;
  w := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.rate_limits AS r (key, window_start, count)
  VALUES (p_key, w, 1)
  ON CONFLICT (key, window_start) DO UPDATE SET count = r.count + 1
  RETURNING r.count INTO n;
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limits WHERE window_start < now() - interval '1 day';
  END IF;
  allowed := n <= p_limit;
  retry_after := CASE WHEN n <= p_limit THEN NULL
    ELSE greatest(1, ceil(extract(epoch FROM (w + make_interval(secs => p_window_seconds) - now())))::int) END;
  RETURN NEXT;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_rate_limit_consume(text, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_rate_limit_consume(text, integer, integer) TO reckon_app;
--> statement-breakpoint

-- ---------------------------------------------------------------- RF4
-- The dashboard takes the latest forecast per project (order by computed_at desc limit 1); the
-- primary key is keyed by input hash, so it cannot serve that lookup.
CREATE INDEX IF NOT EXISTS "project_forecasts_latest_idx" ON "project_forecasts" USING btree ("workspace_id","project_id","computed_at" DESC);
--> statement-breakpoint

-- Retention: a project keeps its 20 newest forecasts. Runs as the writer (reckon_app), so it is
-- bound by the same row level security as the insert.
CREATE OR REPLACE FUNCTION public.reckon_prune_forecasts()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  DELETE FROM public.project_forecasts f
  WHERE f.workspace_id = NEW.workspace_id
    AND f.project_id = NEW.project_id
    AND f.input_hash IN (
      SELECT input_hash FROM public.project_forecasts
      WHERE workspace_id = NEW.workspace_id AND project_id = NEW.project_id
      ORDER BY computed_at DESC, input_hash
      OFFSET 20
    );
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS project_forecasts_retention ON public.project_forecasts;
--> statement-breakpoint
CREATE TRIGGER project_forecasts_retention
AFTER INSERT ON public.project_forecasts
FOR EACH ROW EXECUTE FUNCTION public.reckon_prune_forecasts();
--> statement-breakpoint

-- ---------------------------------------------------------------- RF6
-- Is the current user (app.user_id) a guest in the current workspace (app.workspace_id)?
-- SECURITY INVOKER: reads memberships under the caller's own row level security.
CREATE OR REPLACE FUNCTION public.app_is_guest()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid
      AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
      AND m.role = 'guest'
  )
$fn$;
--> statement-breakpoint

-- ---------------------------------------------------------------- security procedure
-- Redefined so the definer policies, the search_path pin and the guest policies are applied on
-- every run (this procedure is re-run after each migration).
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
    EXECUTE format('DROP POLICY IF EXISTS guest_project_scope ON public.%I', f.relname);
    EXECUTE format(
      'CREATE POLICY guest_project_scope ON public.%I AS RESTRICTIVE FOR SELECT USING ((SELECT public.app_is_guest()) IS NOT TRUE OR (project_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = %I.project_id AND pm.user_id = %s)))',
      f.relname, f.relname, me);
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
