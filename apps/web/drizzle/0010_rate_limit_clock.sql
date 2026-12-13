-- Hand-written (created with `drizzle-kit generate --custom`). FL1, SNAP.
-- 1. FL1: both rate-limit functions take an optional p_at, the instant whose fixed window is
--    counted. NULL (what production passes) means now(), as before. Tests pass a frozen instant
--    so a run of hits cannot straddle a window boundary. p_at must be within a day of now(): the
--    app role must not file hits under an arbitrary far-off window, and the occasional cleanup
--    keys off now() (it now keeps two days, so a window a day back is never swept while in use).
--    The app role could already skip the limiter by not calling it; the limit is against outside
--    clients, not the app.
-- 2. SNAP: the workspace_calibration foreign key gets the name the Drizzle schema gives it
--    (0006 created it inline, so Postgres named it ..._fkey), so drizzle-kit and the database agree.

-- ---------------------------------------------------------------- FL1
DROP FUNCTION IF EXISTS public.app_rate_limit_hit(text, integer, integer);
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.app_rate_limit_consume(text, integer, integer);
--> statement-breakpoint

-- Returns true when the call is within the limit (the first p_limit calls per window).
CREATE OR REPLACE FUNCTION public.app_rate_limit_hit(p_key text, p_limit integer, p_window_seconds integer, p_at timestamptz DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  t timestamptz := coalesce(p_at, now());
  w timestamptz;
  n integer;
BEGIN
  IF p_window_seconds < 1 OR p_limit < 1 OR length(p_key) > 200 OR abs(extract(epoch FROM t - now())) > 86400 THEN
    RAISE EXCEPTION 'invalid rate limit arguments';
  END IF;
  w := to_timestamp(floor(extract(epoch FROM t) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.rate_limits AS r (key, window_start, count)
  VALUES (p_key, w, 1)
  ON CONFLICT (key, window_start) DO UPDATE SET count = r.count + 1
  RETURNING r.count INTO n;
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limits WHERE window_start < now() - interval '2 days';
  END IF;
  RETURN n <= p_limit;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_rate_limit_hit(text, integer, integer, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_rate_limit_hit(text, integer, integer, timestamptz) TO reckon_app;
--> statement-breakpoint

-- Fixed window, like app_rate_limit_hit, but also says how long until the window frees up.
CREATE OR REPLACE FUNCTION public.app_rate_limit_consume(p_key text, p_limit integer, p_window_seconds integer, p_at timestamptz DEFAULT NULL)
RETURNS TABLE (allowed boolean, retry_after integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  t timestamptz := coalesce(p_at, now());
  w timestamptz;
  n integer;
BEGIN
  IF p_window_seconds < 1 OR p_limit < 1 OR length(p_key) > 300 OR abs(extract(epoch FROM t - now())) > 86400 THEN
    RAISE EXCEPTION 'invalid rate limit arguments';
  END IF;
  w := to_timestamp(floor(extract(epoch FROM t) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.rate_limits AS r (key, window_start, count)
  VALUES (p_key, w, 1)
  ON CONFLICT (key, window_start) DO UPDATE SET count = r.count + 1
  RETURNING r.count INTO n;
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limits WHERE window_start < now() - interval '2 days';
  END IF;
  allowed := n <= p_limit;
  retry_after := CASE WHEN n <= p_limit THEN NULL
    ELSE greatest(1, ceil(extract(epoch FROM (w + make_interval(secs => p_window_seconds) - t)))::int) END;
  RETURN NEXT;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_rate_limit_consume(text, integer, integer, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_rate_limit_consume(text, integer, integer, timestamptz) TO reckon_app;
--> statement-breakpoint

-- ---------------------------------------------------------------- SNAP
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspace_calibration_workspace_id_fkey'
             AND conrelid = 'public.workspace_calibration'::regclass) THEN
    ALTER TABLE public.workspace_calibration
      RENAME CONSTRAINT workspace_calibration_workspace_id_fkey TO workspace_calibration_workspace_id_workspaces_id_fk;
  END IF;
END
$$;
