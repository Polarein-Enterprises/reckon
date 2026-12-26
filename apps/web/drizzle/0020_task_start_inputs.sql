-- The AI step (MATH_SPEC 27.2.5 `ai_inputs`): what was known about a task on the day it started.
-- drizzle-kit generated the table; the functions and triggers are hand-written. Additive: no existing row changes, and
-- tasks that started before this migration get no row (their start-day text is gone; today's text is not start-day data).
-- task_start_inputs: workspace_id + project_id, so reckon_apply_security() gives it forced RLS, workspace_isolation and
--   guest_project_scope like every project table.
-- reckon_capture_task_start(): whichever path starts a task (form, board, bulk move, Notion sync) sets tasks.started_at,
--   so the capture hangs on that column. DEFERRED: it runs at commit, when the assignees, links and events of the same
--   transaction exist. SECURITY INVOKER: it reads and writes under the caller's RLS context. It never fails the caller's
--   transaction. Deferred triggers and a later ALTER TABLE tasks cannot share a transaction, so a future data migration
--   that sets started_at must disable these two triggers first.
-- reckon_start_inputs_frozen(): the captured values never change, and a filled row never changes at all.
--
-- Locks: the foreign keys and triggers need a short exclusive lock on workspaces, projects and tasks, and
-- reckon_apply_security() on every table. The work takes well under a second, but while it waits behind a long
-- transaction every later query on those tables waits behind it. So it gives up after 5 seconds: the whole migration run
-- is one transaction, nothing is left half done, and running db:migrate again is safe. Run it in a quiet hour, not during
-- a Notion sync or the 00:30 snapshots; if it stops with "canceling statement due to lock timeout", end or wait for the
-- long transaction (pg_stat_activity, oldest xact_start) and run it again.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "task_start_inputs" (
	"workspace_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"started_on" date NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"title" text,
	"description" text,
	"facts" jsonb NOT NULL,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"inputs" jsonb,
	"ai_type" text,
	"rule_type" text,
	"source" text,
	"version" text,
	"model" text,
	"fallback_reason" text,
	"shadow" jsonb,
	"filled_at" timestamp with time zone,
	CONSTRAINT "task_start_inputs_pk" PRIMARY KEY("workspace_id","task_id"),
	CONSTRAINT "task_start_inputs_source_check" CHECK ("task_start_inputs"."source" is null or "task_start_inputs"."source" in ('ai', 'rule')),
	CONSTRAINT "task_start_inputs_filled_check" CHECK (("task_start_inputs"."inputs" is null) = ("task_start_inputs"."filled_at" is null) and ("task_start_inputs"."inputs" is null) = ("task_start_inputs"."source" is null)),
	CONSTRAINT "task_start_inputs_text_erased_check" CHECK ("task_start_inputs"."inputs" is null or ("task_start_inputs"."title" is null and "task_start_inputs"."description" is null))
);
--> statement-breakpoint
ALTER TABLE "task_start_inputs" ADD CONSTRAINT "task_start_inputs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_start_inputs" ADD CONSTRAINT "task_start_inputs_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_start_inputs" ADD CONSTRAINT "task_start_inputs_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_start_inputs_pending_idx" ON "task_start_inputs" USING btree ("workspace_id","project_id") WHERE "task_start_inputs"."inputs" is null;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.reckon_capture_task_start()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  t public.tasks%ROWTYPE;
  tz text;
  day date;
  origin text;
  by_hand boolean;
  ai_on boolean;
  scope text;
  review text;
BEGIN
  SELECT * INTO t FROM public.tasks WHERE workspace_id = NEW.workspace_id AND id = NEW.id;
  -- Work items only, still under way at commit (a task created and finished in one step has no start to forecast from).
  IF NOT FOUND OR t.parent_id IS NOT NULL OR t.deleted_at IS NOT NULL OR t.started_at IS NULL
     OR t.status NOT IN ('in_progress', 'in_review') THEN
    RETURN NULL;
  END IF;

  SELECT e.source::text INTO origin FROM public.task_events e
   WHERE e.workspace_id = t.workspace_id AND e.task_id = t.id AND e.kind = 'created' ORDER BY e.occurred_at, e.id LIMIT 1;
  by_hand := t.external_source IS NULL AND origin = 'manual';
  -- A row that arrives already started from an import: the real start day is unknown.
  IF TG_OP = 'INSERT' AND NOT coalesce(by_hand, false) THEN RETURN NULL; END IF;

  SELECT coalesce(nullif(btrim(w.settings ->> 'timezone'), ''), 'UTC'), coalesce(w.settings -> 'startDayAi' = 'true'::jsonb, false)
    INTO tz, ai_on FROM public.workspaces w WHERE w.id = t.workspace_id;
  BEGIN
    day := (t.started_at AT TIME ZONE tz)::date;
  EXCEPTION WHEN invalid_parameter_value THEN
    tz := 'UTC'; -- as safeTimeZone() in the app
    day := (t.started_at AT TIME ZONE tz)::date;
  END;
  -- A backdated start: the text of that day is gone.
  IF day IS DISTINCT FROM (clock_timestamp() AT TIME ZONE tz)::date THEN RETURN NULL; END IF;

  -- Whether the project uses a review status is the same for every task that starts in one transaction (this runs at
  -- commit), so it is looked up once per project and kept until the transaction ends. A bulk start of thousands of tasks
  -- would otherwise read all events of the project for each of them.
  scope := t.workspace_id::text || '/' || t.project_id::text || '/';
  review := current_setting('reckon.review_used', true);
  IF review IS NULL OR NOT starts_with(review, scope) THEN
    review := scope || (
         EXISTS (SELECT 1 FROM public.tasks r WHERE r.workspace_id = t.workspace_id AND r.project_id = t.project_id AND r.status = 'in_review')
      OR EXISTS (SELECT 1 FROM public.task_events e WHERE e.workspace_id = t.workspace_id AND e.project_id = t.project_id
                   AND e.kind = 'status_changed' AND e.to_value = '"in_review"'::jsonb))::text;
    PERFORM set_config('reckon.review_used', review, true);
  END IF;

  INSERT INTO public.task_start_inputs (workspace_id, task_id, project_id, started_on, captured_at, title, description, facts)
  VALUES (t.workspace_id, t.id, t.project_id, day, clock_timestamp(), t.title, t.description, jsonb_build_object(
    'priority', t.priority,
    'category', (SELECT c.name FROM public.task_categories c WHERE c.workspace_id = t.workspace_id AND c.id = t.category_id),
    'module', nullif(btrim(t.module), ''),
    'uat_criteria', coalesce(btrim(t.uat_criteria), '') <> '',
    'desc_len', char_length(coalesce(t.description, '')),
    'by_hand', coalesce(by_hand, false),
    'synced', t.external_source IS NOT NULL,
    'depends_on', (SELECT count(*) FROM public.task_dependencies d WHERE d.workspace_id = t.workspace_id AND d.task_id = t.id),
    'blocks', (SELECT count(*) FROM public.task_dependencies d WHERE d.workspace_id = t.workspace_id AND d.depends_on_task_id = t.id),
    'comments', (SELECT count(*) FROM public.comments c WHERE c.workspace_id = t.workspace_id AND c.task_id = t.id
                  AND c.deleted_at IS NULL AND c.created_at <= t.started_at),
    'has_blocked_reason', t.blocked_reason IS NOT NULL,
    'review_used', substr(review, length(scope) + 1)::boolean,
    -- The workspace's consent on the start day; the job needs it as well as the switch of the moment.
    'ai_allowed', coalesce(ai_on, false),
    'assignee_is_creator', CASE WHEN by_hand THEN (
        SELECT bool_or(a.person_id = p.id)
          FROM public.people p
          JOIN public.task_assignees a ON a.workspace_id = p.workspace_id AND a.task_id = t.id
         WHERE p.workspace_id = t.workspace_id AND p.user_id = t.created_by_user_id) END
  ))
  ON CONFLICT DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Starting a task must never fail because of this. The code only: a message could quote a value.
  RAISE WARNING 'reckon_capture_task_start skipped a task (%)', SQLSTATE;
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.reckon_start_inputs_frozen()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF OLD.inputs IS NOT NULL THEN
    RAISE EXCEPTION 'task_start_inputs: a filled row is frozen';
  END IF;
  IF NEW.started_on IS DISTINCT FROM OLD.started_on OR NEW.captured_at IS DISTINCT FROM OLD.captured_at
     OR NEW.facts IS DISTINCT FROM OLD.facts
     OR (OLD.sent_at IS NOT NULL AND NEW.sent_at IS DISTINCT FROM OLD.sent_at)
     OR (NEW.title IS NOT NULL AND NEW.title IS DISTINCT FROM OLD.title)
     OR (NEW.description IS NOT NULL AND NEW.description IS DISTINCT FROM OLD.description) THEN
    RAISE EXCEPTION 'task_start_inputs: start-day values cannot change';
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reckon_capture_task_start() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reckon_start_inputs_frozen() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER tasks_capture_start_insert
AFTER INSERT ON public.tasks DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.started_at IS NOT NULL AND NEW.parent_id IS NULL AND NEW.status IN ('in_progress', 'in_review'))
EXECUTE FUNCTION public.reckon_capture_task_start();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER tasks_capture_start_update
AFTER UPDATE OF started_at ON public.tasks DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (OLD.started_at IS NULL AND NEW.started_at IS NOT NULL)
EXECUTE FUNCTION public.reckon_capture_task_start();
--> statement-breakpoint
CREATE TRIGGER task_start_inputs_frozen
BEFORE UPDATE ON public.task_start_inputs
FOR EACH ROW EXECUTE FUNCTION public.reckon_start_inputs_frozen();
--> statement-breakpoint
CALL public.reckon_apply_security();
--> statement-breakpoint
SET LOCAL lock_timeout TO DEFAULT;
