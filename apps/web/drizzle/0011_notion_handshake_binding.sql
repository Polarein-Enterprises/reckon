-- Hand-written. Review R2 (N2 lead): bind a Notion webhook handshake to ONE integration's slot.
-- app_notion_store_handshake(text, text, text) wrote an incoming verification token into every
-- pending slot of every workspace, so one workspace's admin could reveal the token Notion sent to
-- another workspace, and an anonymous POST could plant a token in any pending slot. The handshake
-- now arrives on a per-integration URL (/api/webhooks/notion/{integrationId}.{hmac}); the app checks
-- the HMAC and passes the integration id, and only that integration's pending slot takes the token.
-- The admin still confirms the last four characters before the token verifies anything.
--
-- Also R2: guests only read projects they are a member of (RF6), but the RESTRICTIVE
-- guest_project_scope policies covered only tables with a project_id column. Tables that reach a
-- project through a parent (task_id, prd_document_id, connection_id) get the same rule through the
-- parent, whose own row level security already applies the guest scope inside the EXISTS.
-- reckon_apply_security() does not drop these (they have their own name), so they survive its re-runs.
DROP FUNCTION IF EXISTS public.app_notion_store_handshake(text, text, text);
--> statement-breakpoint

-- Returns how many slots took the token (0 or 1); 0 means nothing was pending for that integration.
CREATE OR REPLACE FUNCTION public.app_notion_store_handshake(p_integration_id uuid, p_encrypted text, p_hash text, p_last4 text)
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
  WITH target AS (
    SELECT s.id
    FROM public.notion_webhook_slots s
    WHERE s.integration_id = p_integration_id AND s.status = 'pending' AND s.expires_at > now()
    ORDER BY s.created_at DESC
    LIMIT 1
    FOR UPDATE
  ), upd AS (
    UPDATE public.notion_webhook_slots s
    SET status = 'received', encrypted_token = p_encrypted, token_hash = p_hash,
        token_last4 = p_last4, received_at = now()
    FROM target
    WHERE s.id = target.id AND s.status = 'pending'
    RETURNING 1
  )
  SELECT count(*)::int FROM upd
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_notion_store_handshake(uuid, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_notion_store_handshake(uuid, text, text, text) TO reckon_app;
--> statement-breakpoint

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('task_assignees', 'tasks', 'task_id'),
    ('task_dependencies', 'tasks', 'task_id'),
    ('sync_mappings', 'tasks', 'task_id'),
    ('prd_sections', 'prd_documents', 'prd_document_id'),
    ('prd_questions', 'prd_documents', 'prd_document_id'),
    ('sync_runs', 'notion_connections', 'connection_id'),
    ('notion_webhook_events', 'notion_connections', 'connection_id')
  ) AS v(child, parent, fk)
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS guest_parent_scope ON public.%I', r.child);
    EXECUTE format(
      'CREATE POLICY guest_parent_scope ON public.%I AS RESTRICTIVE FOR SELECT USING ((SELECT public.app_is_guest()) IS NOT TRUE OR EXISTS (SELECT 1 FROM public.%I p WHERE p.workspace_id = %I.workspace_id AND p.id = %I.%I))',
      r.child, r.parent, r.child, r.child, r.fk);
  END LOOP;
END
$$;
--> statement-breakpoint
CALL public.reckon_apply_security();
