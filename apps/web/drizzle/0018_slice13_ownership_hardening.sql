-- Slice 13 follow-ups (R5 open items, DR1). drizzle-kit generated the column and its check; the rest is hand-written.
-- tasks.difficulty_reasons (DR1): why the suggester rated each factor, stored with the suggestion so it survives a
--   reload. Null, or an object whose keys are difficulty factors and whose values are strings of 1-240 characters
--   (so at most six short sentences).
-- Policies (created once here; reckon_apply_security() only drops and recreates the policies it names):
-- * app.public_share = 'on' marks the public share page's transaction (withPublicShare, no user). The share page
--   never reads members' GitHub connections, identities (git emails), the workspace token or notifications, so those
--   tables refuse it outright. Before this, the share context passed own_row / recipient_only_* like a job.
-- * github_integrations (the workspace token, encrypted): founders and admins only, plus jobs (no user, not a share
--   page), which is how the poller reads it today. Members no longer see the row at all.
-- * notifications INSERT: the actor must be the signed-in user and the recipient a member of the workspace (a guest
--   recipient still sees only rows of their projects, guest_project_scope). Jobs (no user) insert as before (health
--   alerts). The notifications service is the only code that inserts as a user.
CREATE OR REPLACE FUNCTION public.reckon_difficulty_reasons_valid(r jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE STRICT
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT jsonb_typeof(r) = 'object'
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_each(r) AS e(k, v)
      WHERE e.k NOT IN ('scope', 'novelty', 'skill', 'iteration', 'coordination', 'risk')
         OR jsonb_typeof(e.v) <> 'string'
         OR char_length(e.v #>> '{}') NOT BETWEEN 1 AND 240)
$fn$;
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "difficulty_reasons" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_difficulty_reasons_check" CHECK ("tasks"."difficulty_reasons" is null or public.reckon_difficulty_reasons_valid("tasks"."difficulty_reasons"));
--> statement-breakpoint
-- True inside the public share page's transaction.
CREATE OR REPLACE FUNCTION public.app_is_public_share()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT coalesce(current_setting('app.public_share', true), '') = 'on'
$fn$;
--> statement-breakpoint
-- A job: no user and not the share page.
CREATE OR REPLACE FUNCTION public.app_is_system()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT nullif(current_setting('app.user_id', true), '') IS NULL AND NOT public.app_is_public_share()
$fn$;
--> statement-breakpoint
-- Is the current user a founder or admin of the current workspace? SECURITY INVOKER, like app_is_guest().
CREATE OR REPLACE FUNCTION public.app_is_workspace_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid
      AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
      AND m.role IN ('founder', 'admin'))
$fn$;
--> statement-breakpoint
CREATE POLICY admins_and_jobs_only ON public.github_integrations AS RESTRICTIVE FOR ALL
  USING ((SELECT public.app_is_system()) OR (SELECT public.app_is_workspace_admin()))
  WITH CHECK ((SELECT public.app_is_system()) OR (SELECT public.app_is_workspace_admin()));
--> statement-breakpoint
CREATE POLICY no_public_share ON public.github_user_connections AS RESTRICTIVE FOR ALL
  USING ((SELECT public.app_is_public_share()) IS NOT TRUE) WITH CHECK ((SELECT public.app_is_public_share()) IS NOT TRUE);
--> statement-breakpoint
CREATE POLICY no_public_share ON public.person_identities AS RESTRICTIVE FOR ALL
  USING ((SELECT public.app_is_public_share()) IS NOT TRUE) WITH CHECK ((SELECT public.app_is_public_share()) IS NOT TRUE);
--> statement-breakpoint
CREATE POLICY no_public_share ON public.notifications AS RESTRICTIVE FOR ALL
  USING ((SELECT public.app_is_public_share()) IS NOT TRUE) WITH CHECK ((SELECT public.app_is_public_share()) IS NOT TRUE);
--> statement-breakpoint
CREATE POLICY actor_is_caller_insert ON public.notifications AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    (SELECT public.app_is_system())
    OR (actor_user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.workspace_id = notifications.workspace_id AND m.user_id = notifications.user_id)));
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_is_public_share() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_is_system() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_is_workspace_admin() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_is_public_share(), public.app_is_system(), public.app_is_workspace_admin() TO reckon_app;
--> statement-breakpoint
CALL public.reckon_apply_security();
