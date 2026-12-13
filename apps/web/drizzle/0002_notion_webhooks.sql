CREATE TABLE "notion_webhook_events" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"entity_id" text,
	"entity_type" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "notion_webhook_events_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "notion_webhook_events_connection_event_key" UNIQUE("connection_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "notion_webhook_handshakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"encrypted_token" text NOT NULL,
	"token_hash" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_workspace_id" uuid,
	"claimed_at" timestamp with time zone,
	CONSTRAINT "notion_webhook_handshakes_hash_key" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "notion_webhook_events" ADD CONSTRAINT "notion_webhook_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notion_webhook_events" ADD CONSTRAINT "notion_webhook_events_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."notion_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notion_webhook_events_pending_idx" ON "notion_webhook_events" USING btree ("connection_id","processed_at");--> statement-breakpoint

-- Hand-written below: webhook handshake storage and connection lookup for the unauthenticated
-- webhook route. reckon_app gets no grants on notion_webhook_handshakes; only the functions
-- (SECURITY DEFINER, pinned search_path) touch it.
REVOKE ALL ON public.notion_webhook_handshakes FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reckon_app') THEN
    EXECUTE 'REVOKE ALL ON public.notion_webhook_handshakes FROM reckon_app';
  END IF;
END
$$;
--> statement-breakpoint

-- The definer functions run as the owner, which FORCE ROW LEVEL SECURITY also binds. Same
-- predicate as the policies in 0001: true only inside a definer function (session_user is the
-- caller, current_user the function owner).
DO $$
DECLARE a text;
BEGIN
  FOREACH a IN ARRAY ARRAY['notion_connections', 'integrations'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS definer_functions ON public.%I', a);
    EXECUTE format(
      'CREATE POLICY definer_functions ON public.%I FOR SELECT TO %I USING (session_user <> current_user)',
      a, current_user);
  END LOOP;
END
$$;
--> statement-breakpoint

-- Handshake: store the verification token Notion POSTs once. Keeps the 10 newest; tokens are
-- inert until claimed by an admin (app_notion_take_handshake).
CREATE OR REPLACE FUNCTION public.app_notion_store_handshake(p_encrypted text, p_hash text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  INSERT INTO public.notion_webhook_handshakes (encrypted_token, token_hash)
  VALUES (p_encrypted, p_hash)
  ON CONFLICT (token_hash) DO NOTHING;
  DELETE FROM public.notion_webhook_handshakes h
  WHERE h.claimed_workspace_id IS NULL
    AND h.id NOT IN (
      SELECT id FROM public.notion_webhook_handshakes
      WHERE claimed_workspace_id IS NULL
      ORDER BY received_at DESC, id LIMIT 10
    );
END
$fn$;
--> statement-breakpoint

-- An admin of p_workspace_id takes the newest unclaimed token (at most 24 h old): it becomes
-- trusted for that workspace and its ciphertext is returned so the UI can show it once.
-- The caller must have set app.workspace_id to p_workspace_id.
CREATE OR REPLACE FUNCTION public.app_notion_take_handshake(p_workspace_id uuid)
RETURNS TABLE (encrypted_token text)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  UPDATE public.notion_webhook_handshakes h
  SET claimed_workspace_id = p_workspace_id, claimed_at = now()
  WHERE h.id = (
      SELECT id FROM public.notion_webhook_handshakes
      WHERE claimed_workspace_id IS NULL AND received_at > now() - interval '24 hours'
      ORDER BY received_at DESC, id LIMIT 1
    )
    AND p_workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid
  RETURNING h.encrypted_token
$fn$;
--> statement-breakpoint

-- Claimed tokens, for signature verification before the workspace is known.
CREATE OR REPLACE FUNCTION public.app_notion_claimed_handshakes()
RETURNS TABLE (workspace_id uuid, encrypted_token text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT h.claimed_workspace_id, h.encrypted_token
  FROM public.notion_webhook_handshakes h
  WHERE h.claimed_workspace_id IS NOT NULL
  ORDER BY h.claimed_at DESC
  LIMIT 20
$fn$;
--> statement-breakpoint

-- Webhook payload (Notion workspace id, optional data source id) -> our connections. Only
-- identifiers are returned. p_workspace_id restricts the lookup to the workspace that claimed
-- the verifying token (null when the env token verified the request).
CREATE OR REPLACE FUNCTION public.app_notion_resolve_webhook(
  p_notion_workspace_id text,
  p_data_source_id text,
  p_workspace_id uuid
)
RETURNS TABLE (workspace_id uuid, connection_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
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
$fn$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_notion_store_handshake(text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_notion_take_handshake(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_notion_claimed_handshakes() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_notion_resolve_webhook(text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_notion_store_handshake(text, text) TO reckon_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_notion_take_handshake(uuid) TO reckon_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_notion_claimed_handshakes() TO reckon_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_notion_resolve_webhook(text, text, uuid) TO reckon_app;
--> statement-breakpoint

CALL public.reckon_apply_security();
