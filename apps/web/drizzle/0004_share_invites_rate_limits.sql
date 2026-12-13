-- Hand-written. Share links, invitations and rate limiting.
-- 1. app_peek_share_token: like app_resolve_share_token but does not count a view, so a
--    password-protected link is only counted once the password is right.
-- 2. rate_limits + app_rate_limit_hit: fixed-window counter, no workspace_id, no grants for
--    reckon_app; reachable only through the SECURITY DEFINER function.
-- 3. app_resolve_invitation: invitee has no workspace context yet, so a definer function
--    reads the invitation by token hash.
CREATE OR REPLACE FUNCTION public.app_peek_share_token(p_token_hash text)
RETURNS TABLE (share_link_id uuid, workspace_id uuid, project_id uuid, settings jsonb, password_hash text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT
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
  FROM public.share_links s
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND (s.expires_at IS NULL OR s.expires_at > now())
$fn$;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS public.rate_limits (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);
--> statement-breakpoint
REVOKE ALL ON public.rate_limits FROM PUBLIC;
--> statement-breakpoint

-- Returns true when the call is within the limit (the first p_limit calls per window).
CREATE OR REPLACE FUNCTION public.app_rate_limit_hit(p_key text, p_limit integer, p_window_seconds integer)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  w timestamptz;
  n integer;
BEGIN
  IF p_window_seconds < 1 OR p_limit < 1 OR length(p_key) > 200 THEN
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
  RETURN n <= p_limit;
END
$fn$;
--> statement-breakpoint

-- The definer function runs as the owner, which is subject to FORCE ROW LEVEL SECURITY;
-- same pattern as workspaces, memberships and share_links (migration 0001).
DROP POLICY IF EXISTS definer_functions ON public.invitations;
--> statement-breakpoint
CREATE POLICY definer_functions ON public.invitations FOR SELECT TO reckon_owner USING (session_user <> current_user);
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.app_resolve_invitation(p_token_hash text)
RETURNS TABLE (invitation_id uuid, workspace_id uuid, project_id uuid, role text, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT i.id, i.workspace_id, i.project_id, i.role::text, i.email
  FROM public.invitations i
  WHERE i.token_hash = p_token_hash
    AND i.accepted_at IS NULL
    AND i.expires_at > now()
$fn$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_peek_share_token(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_rate_limit_hit(text, integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_resolve_invitation(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_peek_share_token(text) TO reckon_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_rate_limit_hit(text, integer, integer) TO reckon_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_resolve_invitation(text) TO reckon_app;
