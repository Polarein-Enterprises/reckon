# Reckon architecture

Owner: senior-engineer. Research and sources: `research/engineering.md`. Decisions: `DECISIONS.md`.
Keep this file short. When the code disagrees with it, fix one of them in the same PR.

## 1. System

```
                       ┌──────────────────────── browser (PWA) ────────────────────────┐
                       │ RSC pages + client islands · useOptimistic · ⌘K · Web Worker   │
                       │ (Monte Carlo preview)                                          │
                       └───────────────┬───────────────────────────────┬────────────────┘
                     HTML/RSC, actions │                               │ GET /s/{token} (public)
                                       ▼                               ▼
┌──────────────────────────── apps/web (Next 16.5, Node) ───────────────────────────────────┐
│ proxy.ts ─ optimistic auth redirect (cookie only); headers come from next.config.ts       │
│ app/(app)/**      pages: static shell + <Suspense> data islands                           │
│ app/s/[token]     public share page (own layout, no session)                              │
│ app/api/auth/*    Better Auth handler                                                     │
│ app/api/webhooks/notion/{key}  rate limit → verify → dedupe → queue notion.webhook        │
│ app/api/cron/[job] POST, Bearer CRON_SECRET → run one job handler inline (serverless)     │
│ app/api/import/*  PRD upload (> 1 MB, streamed), AI plan stream                           │
│        │ server actions / route handlers (Zod-validated)                                  │
│        ▼                                                                                  │
│ src/server/*  services/ (projects, tasks, milestones, checkins, csv, export, …), actions/, │
│               notion/, prd/, jobs/ (pg-boss), auth, session, dal, crypto, env, log        │
│        │ withWorkspace(ctx, tx => …)        │ pure calls                                  │
│        ▼                                    ▼                                             │
│ src/db  Drizzle schema, RLS tx helper   packages/metrics (pure TS: progress, PV/EV, SPI,  │
│                                          Monte Carlo, health, scores; no I/O)             │
└────────┬──────────────────────────────────────────────────────────────────────────────────┘
         │ postgres.js (role reckon_app, NOBYPASSRLS)
         ▼
┌──────────── PostgreSQL 16 ────────────┐        ┌──────── worker (same image) ─────────┐
│ public.*  workspace tables, FORCED RLS│◀──────▶│ scripts/worker.ts, pg-boss work():    │
│ auth tables (user/session/…)          │        │ project.recompute, snapshots.daily,   │
│ pgboss.*  queue (no workspace data)   │        │ notion.poll, digest.weekly            │
└───────────────────────────────────────┘        │ (see §6 for what is still a stub)     │
                                                 └──────┬───────────────┬───────────────┘
                                                        ▼               ▼
                                          Notion API 2026-12-01   Resend · Slack webhook · Anthropic
```

## 2. Module boundaries

| Module | May import | Must not import | Notes |
|---|---|---|---|
| `packages/metrics` | nothing at runtime (date math is injected) | DB, Next, React, `Date.now()` | Pure and deterministic, reusable in the Suite. Integer/decimal arithmetic, rounding only in `format*` helpers. Golden tests come from `math-ref/`. |
| `apps/web/src/db` | `drizzle-orm`, `postgres`, `pg-boss` (migrate only), `src/server/env` | Next, React | Schema, `client.ts`, `rls.ts` (`withWorkspace`, `listUserWorkspaces`, `withPublicShare`), `migrate.ts` + `pgboss.ts` (owner-only install of pg-boss and its queues), `queues.ts` (queue names and options, pure). |
| `apps/web/src/server/*` | `src/db`, `@reckon/metrics`, SDKs | React components | Files that Next or the worker load start with `import "server-only"`; `env.ts`, `crypto.ts` and `log.ts` don't, because plain `tsx` scripts import them. Folders: `services/` (take a `Ctx` `{ userId, workspaceId, role }` and authorize through `services/authz.ts`), `actions/` (Server Actions via `runAction`), `notion/`, `prd/`, `ai/`, `auth/permissions.ts`, `jobs/`. |
| `apps/web/src/server/notion` | `@notionhq/client`, `src/db` | Next APIs except in route glue | Notion adapter and sync engine (connect, mapping, sync, webhook, write-back). Talks to the DB through the caller's `Tx`. Responses are still cast, not Zod-parsed (TASKS RF8). |
| `apps/web/src/server/jobs` | `src/server/services`, `src/db/queues` | Next APIs (`next/cache`, `headers`) | `boss.ts` (pg-boss singleton as the app role, `enqueueRecompute`), `handlers.ts` (Zod-parsed job data), `queues.ts` (re-exports names, cron `SCHEDULES`). Run by `scripts/worker.ts` (long-lived) or `POST /api/cron/[job]` (serverless). |
| `apps/web/src/app` | `src/server/*` (server files), components | `src/db` | Pages read through the service layer (DAL), never through Drizzle. |
| `apps/web/src/components` | `@reckon/metrics` (formatting), UI libs | `src/server`, `src/db` | Client components get plain serialisable props. |

Dependency direction: `app → server → db`, and `server → metrics`. Nothing points back up.

**Reckon in other apps (`packages/connect`).** A host passes a table (`SheetInput`) and gets a report (`ReckonReport`): `recognise` finds the columns, `project.ts` turns the rows into `reckon.project.v1`, `report.ts` words the engine's results, `src/react` draws them. It imports only `@reckon/metrics`, through its public exports, and has no database, network, AI, clock or Node API. `types.ts` is the contract and the only file a page needs besides `src/react`; the engine and its models stay on the server. For a member `guard.ts` leaves out every block whose labels are people, whatever the column is called, and takes other people's names out of titles and reasons. `node scripts/export-connect.mjs <folder>` builds one folder with no dependencies for the host to copy in. See `packages/connect/README.md`.

## 3. Request flow and RLS context

1. `proxy.ts`: for the signed-in routes (`/projects`, `/score`, `/portfolio`, `/workload`, `/activity`, `/settings`, all under the `(app)` route group, no `/app` prefix) with no session cookie (`getSessionCookie`), redirect to `/sign-in`. This is an optimistic check only. Security headers are set in `next.config.ts`. Rate limits live in the route handlers and services (§8); `x-request-id` is not built yet.
2. A page renders its static shell. Inside `<Suspense>`, a server component calls `getCtx()`, which is `React.cache`-deduped: `auth.api.getSession({ headers })` → membership lookup → `{ userId, workspaceId, role }`. With no session it calls `redirect('/sign-in')`, and with no membership it calls `forbidden()`.
3. The service function calls `withWorkspace(ctx, async (tx) => …)`:
   ```ts
   db.transaction(async (tx) => {
     await tx.execute(sql`select set_config('app.workspace_id', ${ctx.workspaceId}, true),
                                set_config('app.user_id', ${ctx.userId}, true),
                                set_config('app.role', ${ctx.role}, true)`);
     return fn(tx);
   });
   ```
   Policies compare `workspace_id = current_setting('app.workspace_id', true)::uuid`. If the setting is missing, `current_setting(..., true)` returns null, so a query without context sees zero rows instead of everything.
4. Role checks (can edit, can share, Phase 2 founder views) happen in the service **and** in RLS write policies for the highest-risk tables (memberships, share_links, score_adjustments).
5. Server Actions repeat steps 2–3 themselves. They never trust IDs from the client beyond "which row", and the row is re-read under RLS.
6. Public share page: `/s/[token]` → `withPublicShare(tokenHash, …)` (src/db/rls.ts) calls the definer function `app_resolve_share_token` (counts a view), then runs a **read-only** `withWorkspace` transaction for the link's workspace with no user. Today RLS scopes that transaction to the whole workspace; the service must restrict itself to `share.projectId` and the link's hide options (no `select *` on the share path). SH1 adds a project-scoped share context in RLS (TASKS RF6). A revoked or expired link → `notFound()`, the same response as an unknown token.
7. The worker runs jobs with a system context per workspace (`withWorkspace({ workspaceId, userId: SYSTEM_USER_ID, role: 'system' })`). It never runs with BYPASSRLS.

## 4. Data fetching and caching (Next 16, Cache Components on)

Rules:
- Every route renders a static shell: app frame, nav and skeletons that match the layout. All session and data reads sit inside `<Suspense>`. Don't `await` the session in a layout; pass the promise down.
- **`'use cache'` is only for workspace-scoped reads that are the same for every member with the same role.** The cached function is not exported. It takes `(workspaceId, role, …ids)` as arguments, sets `cacheTag('ws:' + workspaceId, 'project:' + projectId)` and `cacheLife('minutes')`, and runs inside `withWorkspace` with a system-reader context built from those arguments. The exported DAL wrapper derives `workspaceId`/`role` from the session, so a caller can't pass someone else's.
- Never cache share-link pages, anything filtered per user (My day, my score), anything with secrets, or anything read in a Route Handler for a webhook. Cache keys and tags are stored in plain text: IDs only.
- `'use cache: private'` (browser-only) is used for the current-user object so authenticated navigations can be prefetched.
- On Vercel, server-side `'use cache'` is per-instance memory, so treat it as a hit-rate bonus, not a correctness tool. Correctness comes from tags plus short lifetimes.

| Route | Shell | Data | Cache |
|---|---|---|---|
| `/app` dashboard | frame + card skeletons | project cards (progress, forecast, health), summary strip | `'use cache'` `ws:{id}` + `projects:{ws}`, `minutes` |
| `/app/p/[id]` detail | header skeleton | header, burn-up, milestones: cached by project. Tasks list: cached. Activity: dynamic | `project:{id}` tag. Links use `prefetch={true}` from cards |
| `/app/me` (score, My day) | frame | per-user | dynamic (no server cache) |
| `/app/settings/*` | frame | dynamic | none |
| `/s/[token]` | public layout | dynamic per token | none (cheap query, counted view) |
| `/sign-in` | fully static | none | static |

Paging: the project activity feed (`getActivity` in `services/project-view.ts`, action `loadProjectActivity`) is keyset-paginated on `(time, id)`, newest first. The cursor is the last row's exact Postgres time (microseconds, UTC) plus its id, base64url-encoded; a cursor built from a JS `Date` kept milliseconds and skipped rows sharing the last row's millisecond (ACTR). Only the format we issue is accepted; anything else is a validation error, never a DB error. Each source (task events, check-ins, sync runs, baselines, health changes) is filtered by the cursor, sorted and limited on its own `(project, time)` index before the union, and sources the kind filter excludes are not queried.

Invalidation:
- Server Actions: `updateTag('project:' + id)` plus `updateTag('projects:' + ws)` when list-level fields change (read-your-own-writes, same round trip).
- Jobs and webhooks (outside a request): write to the DB, then `POST /api/internal/revalidate` (shared-secret, same deployment) which calls `revalidateTag(tag, 'max')`. Where that can't reach every instance, `cacheLife('minutes')` bounds staleness to minutes. The UI shows "as of {time}" on every computed number, so staleness is always visible.

## 5. Optimistic updates

Pattern (React 19.3 plus Server Actions; see Next's `guides/interactive-apps.md`):
```tsx
const [tasks, apply] = useOptimistic(serverTasks, reduceTaskEdit);
function move(taskId, status) {
  startTransition(async () => {
    apply({ type: 'status', taskId, status });
    const r = await setTaskStatus({ taskId, status, clientMutationId });  // returns Result
    if (!r.ok) toast.error(r.message);              // optimistic value reverts on its own
    else toast.undo(`Moved to ${label(status)}`, () => undoMutation(r.undoToken));
  });
}
```
- Actions return `Result<T> = { ok: true, data } | { ok: false, code, message }` for expected failures, and throw only for bugs, which reach `error.tsx`.
- Actions are dispatched **one at a time per client**. Never `Promise.all` them. Bulk operations (multi-select, paste list) go through one action.
- **Undo:** every mutating action writes `task_events`/`activity_log` and returns an `undoToken` (the event ID). `undoMutation(token)` applies the inverse event if the row hasn't changed since (`updated_at` check), otherwise it reports "Changed since, can't undo". The toast lasts 8 s. No delete is hard within the undo window: we soft-delete with `deleted_at` and a nightly purge after 30 days.
- Progress and the dial: the client recomputes progress optimistically with `@reckon/metrics` (same code as the server), so the dial moves on the same frame. The forecast is recomputed by the job and streamed in on the next render. Until then the dial shows a "recalculating" hint.
- `clientMutationId` (UUID) makes actions idempotent against double-submit and offline replay (`useOffline` is experimental: off for now).

## 6. Jobs (pg-boss 12)

Queue names and options live in `src/db/queues.ts` (so `pnpm db:migrate` can create the queues as the owner); handlers in `src/server/jobs/handlers.ts`; cron in `src/server/jobs/queues.ts` (`SCHEDULES`, UTC). The app role never runs pg-boss DDL (`migrate: false`, `createSchema: false`).

| Queue | Trigger | Policy / key | State |
|---|---|---|---|
| `project.recompute` | `runAction` after commit when `after().recompute` (task/scope/estimate/date change, check-in, baseline), and a Notion sync that created, updated or deleted tasks (RV5) | `stately`, `singletonKey = projectId`; retry 3 with backoff, expire 120 s | `recomputeProject` (forecast, health change). Sent through `scheduleRecompute`: queue when `JOBS_MODE=queue`, inline otherwise or when the enqueue fails; never throws. |
| `snapshots.daily` | `30 * * * *` (UTC); each workspace in its local midnight hour | `singleton`; retry 3 | `runDailySnapshots`: due recurring tasks first (`runRecurrences`), then the snapshots. |
| `notion.poll` | `*/10 * * * *` | `singleton`; retry 2 | `runNotionPoll`. |
| `notion.webhook` | a verified webhook event | `stately`, `singletonKey = connectionId`; retry 3 | `processPendingEvents`: claims the stored events, refetches the pages outside a transaction. |
| `notion.writeback` | task status change with write-back on | `standard`; retry 3 | Pushes one task's status. |
| `scores.monthly` | `0 2 1,2 * *` | `singleton`; retry 3 | `runMonthlyScores` (idempotent). |
| `digest.weekly` | `0 8 * * 1` | `singleton`; retry 3 | Stub. |
| `github.poll` | `5,20,35,50 * * * *` | `singleton`; retry 2, expire 900 s | `runGithubPoll` (Slice 13): per workspace, per repo in `github_repos`, merged PRs since the repo cursor, then default-branch commits outside them. GitHub is called with no transaction open; each PR or commit is applied in its own short transaction that moves the cursor (compare-and-set), so a stopped run resumes without double counting. Stops a token at 50 requests left of its hourly budget. |

Jobs whose retries are exhausted go to `dead-letter` (kept 30 days; nothing consumes it).

**Recompute after a Notion sync (RV5).** `syncCore` sets `result.recompute = { workspaceId, projectId }` when the run created, updated or deleted tasks, and bumps `projects.updated_at` (the dashboard cache key, R2-5). A detached run (poll, webhook, "Sync now") calls `scheduleRecompute` once its short transactions have committed, so the job reads what the sync wrote. The first import runs in the action's single transaction, so `runSync` only returns the payload and the action schedules it after commit. A missed recompute is caught up by `snapshots.daily`.

**Notion parents and Blocked (NPAR).** The mapping has two optional fields. `parent` is a relation to the same data source (Notion's "Parent item"); detection prefers a self-relation named parent and never takes a self-relation for the milestone. Each synced row's parent page id is stored on its `sync_mappings.external_parent_id` (migration 0013). `linkParents` runs after every batch and points `tasks.parent_id` at the task synced from that page, both for the batch's rows and for rows elsewhere that name a page in the batch, so a parent that arrives after its children is still linked. A page that is not a synced row of the connection leaves the task top level, and a link that would make a loop is skipped. A status option can map to Blocked, which is not a task status: the task is stored `in_progress` with `blocked_reason` taken from the mapped `blockedReason` property (text, or a select's option name; whitespace folded, at most 1,000 characters) or, when that is empty or unmapped, "Marked {option} in Notion". Sync owns `blocked_reason` only when some option maps to Blocked (and then writes `blocked`/`unblocked` task events); otherwise a reason set in Reckon stays. Write-back never writes a Blocked option, and moving a blocked task to in progress in Reckon does not unblock it in Notion.

**Automatic difficulty suggestions (Slice 13).** `recomputeProject` ends with `autoSuggestDifficulty`: unrated work items of the project (`tasks.difficulty is null`, not cancelled, top level, non-blank title) are rated by `ai/difficulty.ts` (Claude when `ANTHROPIC_API_KEY` is set, else rules) and stored with one set-based UPDATE that never touches a `lead` row and writes no task event, so it cannot trigger another recompute. Cost: each run spends at most the batch cap (`maxCostUsd`, default $1, reserved before every call); at most 24 runs per workspace per day may call Claude (`difficulty-auto:{workspaceId}`), later runs use rules. A run with nothing unrated returns before any call and is not counted. Manual suggestions: 30 per person per hour (`difficulty:{userId}`). A failure is logged and never fails the recompute.

**Trained predictions (MATH_SPEC 28).** The workspace setting `mlPredictions` (Settings, Predictions; on by default) becomes `settings.mc.prediction` on every engine input: "ml" or "classic" (the numbers of spec 1.9.0). It is part of the input hash and, when off, of the dashboard settings key, so no cached forecast or measure is shared between the two. Each snapshot records `details.prediction` and `details.finishModel`; calibration reads only rows made the way the workspace predicts now (rows from before 2.0.0 have neither and count as "classic"; trained rows count only with `finishModel` "pace" or "counts", because the models before 2.2.0 answered another question). A trained date is judged by the first later snapshot with as many tasks done as were on the list, or with none left open (the rest was cancelled or removed), not by the last finish. No health alert is sent when the previous snapshot has another `spec_version`: a new rule is not news about the project. With "ml" the finish date comes only from the model of 28.2; there is no second model behind it; when it gives none, `forecast.monte_carlo.reason` says why, and `NO_DATE` (engine) holds the sentence for each reason.

**Daily snapshots** handle each workspace on its own: unreadable settings or a failed calibration count as a failure and the next workspace is still processed.

**Start-day inputs (the AI step, MATH_SPEC 27.2.5).** What was known about a task when it started, for the duration model and for a later test on fresh data. Since spec 2.0.0 the stored inputs take part in the ageing P50/P85 and the due-date chance of that task (27.2.6), unless the workspace has switched trained predictions off (`mlPredictions`). The switch `startDayAi` (off by default) controls only whether text goes to Claude; without it the source fields below are still stored and used.
1. *Capture.* `tasks.started_at` is set by the task form, board, bulk moves and Notion sync, so a trigger on that column does the capture (`reckon_capture_task_start`, migration 0020, deferred to commit so assignees and links of the same transaction are there). It writes one `task_start_inputs` row with the title, description and source fields. It skips subtasks, tasks finished in the same step, starts backdated to another workspace-local day, and tasks that arrive already started from an import. It also stores whether the workspace allowed AI reading at that moment (`facts.ai_allowed`). Whether the project uses a review status is looked up once per project and transaction, so a bulk start stays cheap (5,000 starts in a project with 50,000 events: 2.4 s, 74 s before). It never fails the caller's transaction. Tasks that started before 0020 have no row and are not backfilled.
2. *Read.* `recomputeProject` calls `fillStartInputs` (`services/start-inputs.ts`): it claims unread rows (a crashed run's claim lapses after 10 minutes), reads the issue type with `ai/start-inputs.ts` outside any transaction (only if the workspace allows it, below), stores `inputs` once and erases the title and description in the same UPDATE. A row held back by the run's cost limit or the daily limit stays unread, with its text, and the next run takes the oldest first. After 7 days (`START_TEXT_DAYS`) the next run of any project in the workspace, or the daily snapshot job, closes it without a reading. `sent_at` is set in its own transaction just before the call and there is no automatic retry, so a text never goes out twice: a call that failed, timed out or broke off is not repeated. A trigger refuses any later change.
3. *Fields.* Code maps `prio`, `n_components`, `n_deps`, `blocked`, `log_desc_len`, `has_acceptance`, `n_comments_t0`, `has_reviewer` and `assignee_is_reporter` with the training definitions. A blank means "none" only for a task written by hand in Reckon; for a synced or imported task it is left out. Claude reads only the issue type (`type_*`), or nothing when the text does not say. The title rules do not fill the type; their reading is logged. Not supplied: the 25 variables the engine computes; `n_labels` and `has_fixversion` (Reckon has neither); `person_type_pace`, `team_type_pace`, `team_prio_pace` (the start-day type or priority of older finished tasks is unknown, and they can be computed later from the stored rows and dates).
4. *Engine.* `taskMeasures` puts the stored inputs on copies for the ageing and due-date-chance calls only, so the canonical input, its hash and stored forecasts do not change. The row's `inputs` note says which were used; no DTO passes it on.
5. *Shadow log.* Each fill stores the standard and masked P50/P85 on the input replayed to the start day (`shadow`). Nothing in the app reads it.

Migration 0020 waits at most 5 seconds for its locks and then stops with nothing changed. Run it in a quiet hour; if it stops, wait for or end the long transaction and run it again.

Cost: worst case reserved before each call, at most $0.25 per run and 200 tasks per workspace per day (`start-inputs:{workspaceId}`). A task deleted or cancelled before it is read is never sent. Failures are logged without task text and never fail the recompute.

Consent: `workspaces.settings.startDayAi`, off unless it is exactly `true` (missing or malformed is off). It must be on both when the task starts and when it is read, so text written while it was off is never sent. `readIssueTypes` asks for it before each task's call, and `fillStartInputs` reads it from the database each time, so turning it off also stops tasks captured but not read yet. A call already under way finishes. Off uses no daily allowance; capture, the code-read fields, the shadow log and the erasing go on. `fallback_reason` tells apart off, off at the start, no key, sent before, too old, a deleted task, a blank title, the two limits and a failed call (`NOT_SENT` in `ai/start-inputs.ts`). A task read while off is frozen and its text is gone, so turning it on later sends nothing about it. Founders and admins change it in Settings, Privacy; the change is in the activity log like every setting. It covers this step only: difficulty suggestions and PRD import send text whenever `ANTHROPIC_API_KEY` is set.

**GitHub evidence (Slice 13).** `github_integrations` (one workspace token), `github_user_connections` (each member's own token, own-row RLS), `github_repos` (selected or project-linked repos, cursors, ETag), `person_identities` (git login/email to person), `task_code_stats` (per project, task, identity, repo; generated-path lines kept apart), `github_seen_commits` (shas and rebase fingerprints already counted). A task key `RK-<n>` in the branch, PR title or a commit message links code to a task; a repo read with a member's own token only links to tasks of the project it is linked to (R5-1). Commits outside PRs count once by sha; a rebase-merged PR's rewritten commits are recognised by a fingerprint of author email, author date and message (GH2, R5-2).

Rules: handlers are idempotent, take IDs (never tokens) in `data`, and parse `data` with Zod. Serverless mode: `POST /api/cron/[job]` with `Authorization: Bearer $CRON_SECRET` (constant-time compare) runs one handler inline; the job name must be a known queue.

## 7. Errors and logging

- Expected errors → `Result` values, with specific copy in the UI. Unexpected errors → thrown, caught by `error.tsx`/`catchError` with a retry button. A route-level `global-error.tsx` is the last resort.
- Every boundary (actions, route handlers, job inputs, Notion/Anthropic responses, env) parses with Zod. Env is parsed once in `src/server/env.ts` and the server fails fast at boot (not during `next build`).
- Logging: one JSON line per event to stdout (`level, msg, requestId, workspaceId, userId, route|job, durationMs, err`). A `logger` module redacts keys matching `/token|secret|password|authorization|cookie|otp/i`. No `console.log` in `src` (lint). Request IDs (`x-request-id` from proxy) are planned, not built.
- Notion and Anthropic failures are recorded on `sync_runs` / `prd_imports` with a user-facing message and the last successful time.

## 8. Security model

- **Roles:** founder, admin, team_lead, member, viewer, guest. Permissions are a single matrix in `src/server/auth/permissions.ts`, unit-tested per role. Phase 2 screens are also gated by `FEATURE_PHASE2` and the workspace setting.
- **RLS:** forced on every workspace table. The app role owns nothing. Composite FKs `(workspace_id, id)` stop cross-workspace references. Integration tests try to cross workspaces with crafted queries for every table.
- **SECURITY DEFINER functions** (owner `reckon_owner`, `search_path = pg_catalog, public`, every table name schema-qualified, `EXECUTE` revoked from PUBLIC and granted to `reckon_app` only): `app_user_workspaces`, `app_resolve_share_token`, `app_peek_share_token`, `app_resolve_invitation`, `app_list_workspace_ids`, `app_rate_limit_hit`, `app_rate_limit_consume`, `app_notion_store_handshake`, `app_notion_confirmed_tokens`, `app_notion_resolve_webhook` (checked on a fresh DB in review R2: all owner-owned, `search_path = pg_catalog, public, pg_temp`, no PUBLIC execute). Their checks against `app.user_id` / `app.workspace_id` catch mistakes, not attackers: the app role can set those settings itself, so the trust boundary is the app code. They read the tables through `definer_functions` policies (`TO reckon_owner USING (session_user <> current_user)`) on `workspaces`, `memberships`, `share_links` (in `reckon_apply_security()`) and `notion_connections`, `integrations` (SELECT only, created in migration 0002, outside the procedure).
- **Invitations** are to one project: accepting gives a `guest` workspace membership plus a `project_members` row (viewer or editor) and never changes an existing membership (review R2). Guests read only their projects, enforced in services and by the RESTRICTIVE `guest_project_scope` / `guest_parent_scope` policies (the latter for tables reached through a task, PRD document or Notion connection, migration 0011).
- **Notion webhook URL** is per integration: `/api/webhooks/notion/{integrationId}.{hmac}` (HMAC of the id under `BETTER_AUTH_SECRET`). Only that path can deliver a handshake, and only into that integration's pending slot (`app_notion_store_handshake(uuid, …)`, 0011). The bare `/api/webhooks/notion` still accepts signed events and drops handshakes.
- **Route handlers that change data** (`/api/prd/*`) refuse a cross-site `Origin`/`Sec-Fetch-Site` (`crossSiteRefusal`) and read bodies with a byte cap while streaming (`readTextCapped`). PRD planning checks `project.create` before any model call and is limited to 20 plans per person per hour.
- **Share links:** 32-byte random token, only `sha256(token)` stored. Optional password (argon2id/scrypt), expiry, `revoked_at`. Checked on every request, never cached. View count incremented in `after()`. Responses carry `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`.
- **Secrets at rest:** AES-256-GCM with `ENCRYPTION_KEY` (32 bytes, base64), a random 12-byte IV per value, and a key-version prefix for rotation. Notion tokens, refresh tokens and webhook verification tokens are encrypted and never selected into DTOs. The encrypted columns are excluded by type: services return explicit DTOs.
- **Headers** (in `next.config.ts` `headers()`): CSP `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.googleusercontent.com; font-src 'self'; connect-src 'self'; worker-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; upgrade-insecure-requests`. No nonces, because nonces disable PPR. `worker-src 'none'`: the product has no imagery and no workers since Slice 13 (E4). Also HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, mic and geolocation off).
- **Rate limits:** fixed windows in Postgres (`rate_limits`, reached only through `app_rate_limit_hit` / `app_rate_limit_consume`), so they hold across instances and restarts; on in every environment. The client address is known only with `TRUST_PROXY=n` (the n-th `X-Forwarded-For` entry from the right, `server/client-ip.ts`). Without it, no bucket is keyed by anything a client can choose, and no sign-in form, share link or integration shares a bucket with every visitor (DECISIONS RV2; RV9). Narrow buckets are checked first; the deployment-wide ceilings count only what they admitted, so one address, link or integration fills a bounded share of a ceiling. A refused request gets 429 with `Retry-After`. Production logs a warning on the first public request when `TRUST_PROXY` is unset, and the operator view of `/api/health` lists it.

  | What | Address known (`TRUST_PROXY`) | Address unknown | Deployment-wide |
  |---|---|---|---|
  | Share page load `/s/{token}` | `share:ip:{ip}` 60/min, before the token lookup | `share:link:{id}` 60/min; unknown tokens touch no bucket | `share:all` 3,000/min |
  | Share password | `sharepw:{link}:{ip}` 10/min | `sharepw:{link}:unknown` 10/min | per link `sharepw:{link}` 30/min, then `sharepw:all` 300/min |
  | Sign-in code send (`/email-otp/send-verification-otp`, password reset, email change) | Better Auth per IP (3/min per path) and the per-address bucket | per address `otp-send:{email}` 5 per 10 min (trimmed, lower case) | `otp-send-global` 300 per 10 min |
  | Sign-in code check (`/sign-in/email-otp`, verify, check, reset, change) | Better Auth per IP (3/min per path) and the per-address bucket | per address `otp-verify:{email}` 5 per 10 min | `otp-verify-global` 600 per 10 min |
  | Other auth paths (Google sign-in, sign-out, …) | Better Auth per IP (its defaults) | one bucket per path (residual) | none |
  | Notion webhook events | `webhook:notion:ip:{ip}` 300/min | per integration `webhook:notion:int:{id}` 300/min (keyed URL; an unknown key is a 404 before any bucket), bare URL `webhook:notion:bare` | `webhook:notion:all` 3,000/min |
  | Notion handshakes | `webhook:notion:handshake:ip:{ip}` 10 per 10 min | `…:handshake:int:{id}` or `…:handshake:bare`, 10 per 10 min | 100 per 10 min |
  | PRD planning | per person `prdplan:{userId}` 20/hour | same | none |

  Better Auth reads the client address only from `x-reckon-client-ip`, which `handleAuthRequest` (the `/api/auth` route) sets from `TRUST_PROXY` after dropping any copy the client sent. Without an address, its per-IP rule is off for the sign-in code paths (`customRules` returns `false`) and the per-address and global buckets in the `before` hook are the limit; an address longer than 254 characters is refused before any bucket. The e2e lift (`E2E_OTP_FILE`, never in production) raises only the per-IP rule; 5 codes per 10 minutes per address still applies. Residual without `TRUST_PROXY`: someone cycling made-up addresses can fill the sign-in ceilings (300 sends or 600 checks per 10 minutes), someone holding a link or webhook URL can slow down that link or integration, and the other auth paths keep one bucket per path. Behind a proxy, set `TRUST_PROXY`. CSRF: Server Actions check the Origin header; route handlers that mutate require the session plus a same-origin check.
- **Contribution and boards (MATH_SPEC 26.7, Slice 13):** enforced in `services/contribution.ts` and `services/boards.ts`, never in the UI. The engine output (every row) never leaves the service; the DTO is cut per viewer after the cached computation (the measure-cache key is the input hash, so the cache is viewer-free and the cut is not). Founders: every row of every project and the organisation board. A project's leads (`project_leads`): every row of that project and its project board, nothing on other projects. Everyone else: the project's names, progress and totals, plus their own row, own delivered tasks and own standing; guests get no standing. Admins and team leads are not founders here (`score.viewOthers` is founder only). Residual: with project totals and one's own share, a member of a two-person project can infer the other's share.
- **GitHub tokens:** fine-grained PATs only (`github_pat_…`), checked with GitHub before storing, AES-256-GCM with the row id as AAD, never selected into a DTO or a log line; error messages are fixed text. Requests go only to `https://api.github.com` (pagination links are checked against the origin); repo names are `owner/name` with no `.`/`..` segment. The member token row is readable only by its owner (`own_row`), admins list connections through `app_github_user_connections()` (no token, no email). Guests see no GitHub table except evidence of their projects. Identities claimed when a member connects come from GitHub (`/user`, verified `/user/emails`); auto-matching of other identities needs exactly one person with that email.
- **Requests and notifications (E9):** mentions must be people of the project (guests only when on it), at most 20; 60 posts per person per hour; notifications go only to tagged people plus the project's owner, leads and the founders, and a notification row is readable, updatable and deletable only by its recipient (`recipient_only_*`). Completing a task resolves its open blockers.
- **AI:** the API key is server-only. Cost is capped per import (`AI_MAX_COST_USD_PER_IMPORT`) by counting tokens before and during the stream. PRD text is never logged.
- **Dependencies:** `pnpm audit --prod` in CI (fail on high). Lockfile is frozen. No postinstall scripts beyond the allowlist in `pnpm-workspace.yaml`.

## 9. Performance budgets

| Metric | Budget | How it's checked |
|---|---|---|
| Dashboard first load (cold, 4G throttled, mid-range phone) | LCP < 1.5 s, TTFB < 300 ms for the shell | Lighthouse CI on dashboard + share page, score ≥ 90 |
| Cached navigation (dashboard ↔ detail) | < 100 ms to paint | Playwright `performance.now()` around click → `[data-ready]` |
| JS per route (gzip, first load, excluding framework) | dashboard ≤ 90 KB, detail ≤ 140 KB (charts), share ≤ 60 KB, sign-in ≤ 40 KB | `next build` output parsed in CI |
| Server action round trip (p95, local DB) | < 150 ms | integration test timing |
| DB queries per page render | ≤ 6, no N+1 | query counter in dev logs + review |
| Forecast job (10k runs, 500 tasks) | < 500 ms | metrics bench |
| INP | < 200 ms | web-vitals reporter |
| Animation | 60 fps, transform/opacity only | physicist check |

Tactics: lists load in one query with aggregates (no per-card queries). Charts and Motion-heavy components are lazy-loaded below the fold. `next/font/local` with `display: swap` and two families at most. Images go through `next/image`.

## 10. Observability

- Structured logs (above), plus `instrumentation.ts` with OpenTelemetry wired up but off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set.
- `/api/health` (DB ping, queue depth, last snapshot time): used by Docker healthchecks and uptime checks.
- Admin "System" page: last sync per connection, dead-letter jobs, queue depth, forecast calibration stats.
- web-vitals from `useReportWebVitals` go to `/api/vitals` (sampled 10%).

## 11. Testing pyramid

| Layer | Tool | Scope | Where |
|---|---|---|---|
| Unit + property | Vitest 5 + fast-check | `packages/metrics` (every formula, invariants), permissions matrix, Zod schemas, reducers | `packages/metrics/test`, `apps/web/src/**/*.test.ts` |
| Golden | Vitest vs `math-ref` JSON | numbers match the Python reference exactly | CI regenerates golden files and fails on diff |
| Integration | Vitest + real Postgres (`reckon_test`) | RLS cross-workspace attempts, share link revoked/expired, Notion signature + idempotent sync (fake Notion server), job idempotency, migrations up from empty | `apps/web/test/integration` |
| E2E | Playwright 1.63 (Chromium) | manual project → dial moves; PRD import → commit; Notion connect (mocked) → sync; dashboard → detail transition; share link logged out; no console errors | `apps/web/e2e` |
| Visual | Playwright screenshots | light/dark × desktop/phone for key screens | `screenshots/` |
| Perf | Lighthouse CI | dashboard, share page ≥ 90 | CI (main only) |

## 12. Release and deploy

- Trunk-based. Each PR passes CI (typecheck, lint, unit, golden, integration, e2e, audit) and a review entry in `REVIEW.md` before merge.
- Migrations run before the new app version starts (`migrate` one-shot service in compose, or a release command on Vercel/Neon via `DATABASE_OWNER_URL`). They must be backward compatible for one release (expand, then contract).
- **Docker / Vultr:** `docker compose up -d` starts `db`, `migrate`, `app` and `worker` from one image. Put Caddy or nginx in front for TLS with `X-Accel-Buffering: no`. Set `deploymentId` to the git SHA and set `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` once there is more than one app instance.
- **Vercel + Neon:** app on Vercel, `DATABASE_URL` = Neon pooled host (`-pooler`), `DATABASE_OWNER_URL` = direct host (migrations only, never set on the runtime). Vercel Cron → `/api/cron/tick`. There is no separate worker, so the long Notion imports are chunked across ticks.
- Rollback: redeploy the previous image or deployment. Migrations are expand-only within a release, so a rollback needs no down-migration.
