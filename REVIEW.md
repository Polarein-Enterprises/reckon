# Review

Owner: senior-engineer. Every slice gets a log entry below before merge. The release checklist must be all green (or have a dated, owned waiver) before a release.

## Release checklist

Mark each `[x]` with the command or evidence. A box without evidence counts as unchecked.

### Types and code
- [ ] `pnpm -r typecheck` clean. TS `strict` on. No `any`, `as unknown as` or `!` outside tests (lint enforces).
- [ ] `pnpm -r lint` clean with the type-aware rules (no floating promises, no misused promises, exhaustive switches).
- [ ] `apps/web` tsconfig has `noUncheckedIndexedAccess` (as `packages/metrics` does).
- [ ] No dead code, no commented-out blocks, no TODO without an issue in `TASKS.md`.

### Correctness of numbers
- [ ] `packages/metrics` has no I/O, no `Date.now()` and no `Math.random()` without an injected seed.
- [ ] Golden check passes: `python3 -I math-ref/run_all.py && git diff --exit-code packages/metrics/test/golden`.
- [ ] Property tests (fast-check) cover every invariant in BRIEF §0B.
- [ ] Displayed numbers are rounded only by the `format*` helpers (no `toFixed`). Every number shows "as of".

### Error handling
- [ ] Every server action returns `Result` for expected failures and throws only for bugs.
- [ ] `error.tsx` / `global-error.tsx` exist, and every data island sits inside a `<Suspense>` with a designed fallback.
- [ ] External calls (Notion, Anthropic, Resend, Slack) have timeouts, bounded retries, and a recorded failure state the UI shows.
- [ ] Jobs are idempotent (re-running yields the same rows) and failures land in the dead-letter queue.

### Data access
- [ ] No N+1: each page render runs ≤ 6 queries (dev query log attached for the dashboard and detail pages).
- [ ] Every `WHERE`/`ORDER BY`/join used by a page or job has a matching index (list the `EXPLAIN` output for the dashboard, detail, poll and snapshot queries). Composite indexes lead with `workspace_id`.
- [ ] Every query goes through `withWorkspace` / `withShareLink`. `sql.raw` appears nowhere in `src/`.
- [ ] Migrations apply from empty and are expand-only for this release.

### Security
- [ ] RLS integration tests: for **every** workspace table, a user in workspace A can't select, insert, update or delete rows of workspace B, including via crafted IDs and composite FKs. A query with no context returns zero rows.
- [ ] The app connects as `reckon_app` (owns nothing, `NOBYPASSRLS`). `FORCE ROW LEVEL SECURITY` is on for every workspace table (verified with `pg_class.relforcerowsecurity`).
- [ ] Share links: a revoked, expired, wrong-password or unknown token returns the same 404 (tested). Only the token hash is stored. Hidden fields never reach the RSC payload (checked in the e2e response body).
- [ ] Secrets encrypted at rest (AES-256-GCM, versioned). Tokens never appear in DTOs, logs, job payloads or cache keys (grep plus a test).
- [ ] Zod at every boundary: actions, route handlers, webhook bodies, job data, env, Notion and Anthropic responses, CSV/JSON imports.
- [ ] Notion webhook: the signature is verified over the raw body; an unsigned or tampered body → 401; replayed `event.id` → no-op (tested).
- [ ] Authorization is checked in every action and route handler, not only in the UI (permission matrix test per role).
- [ ] Security headers present (CSP, HSTS, nosniff, referrer, permissions, frame-ancestors). Public endpoints are rate-limited.
- [ ] `pnpm audit --prod --audit-level high` clean. Dependencies are on current minors (`pnpm outdated` reviewed). No new dependency without a note in `DECISIONS.md`.
- [ ] `/security-review` run on the release diff, with findings resolved.

### Accessibility
- [ ] WCAG 2.2 AA: axe check on every e2e page with 0 violations. Keyboard path through ⌘K, the dial, the board (drag has a keyboard alternative) and the check-in form.
- [ ] The dial has screen-reader text ("62 percent done, 8 points behind plan"). Health is shown with icon + text, never colour alone.
- [ ] `prefers-reduced-motion` swaps motion for fades. Focus is visible in both themes. Contrast is checked in light and dark.

### Performance
- [ ] Lighthouse ≥ 90 (performance, a11y, best practices) on dashboard and share page.
- [ ] Dashboard LCP < 1.5 s cold. Cached navigation < 100 ms. First-load JS within the per-route budgets in ARCHITECTURE §9.
- [ ] No layout shift from fonts or skeletons (CLS < 0.05).

### Runtime hygiene
- [ ] No console errors, warnings or unhandled rejections in any e2e run (a fixture fails the test).
- [ ] Screenshots: light/dark × desktop/phone for dashboard, detail, PRD review, share page, settings.
- [ ] `docker compose up` from a clean checkout serves the app, and `/api/health` returns 200.

## Per-slice review log

Template:
```
### Slice N: <name> (<date>, reviewer)
Diff: <commit range>
Checklist items touched: …
Findings: [severity] file:line, what, fix
Verdict: approved / changes requested
```

<!-- entries below, newest last -->

### Slices 1–2 + Notion: T1, F1 (server side), N1, B2 (11 Dec, senior-engineer)
Diff: `75fe0af..f4b3947` (data layer, Notion, app shell server parts, services/actions/jobs/seed). Scope: `src/db/**`, `drizzle/**`, `src/server/**`, `src/app/api/**`, `src/proxy.ts`, `src/app/(auth)/**`, `src/app/(app)/layout.tsx`, `scripts/**`, tests. UI files not reviewed here.

Evidence: `tsc --noEmit` clean; `vitest run` 299/299 (296 before + 3 new); `eslint` 0 errors, 102 warnings (mostly `no-unnecessary-condition` from the missing `noUncheckedIndexedAccess`); `pnpm audit --prod` 1 moderate (esbuild ≤0.24 via better-auth → drizzle-kit, dev server only), no high; fresh DB `reckon_review`: 0000–0003 + pg-boss apply clean, 35 `workspace_isolation` policies, every `workspace_id` table forced, Notion `definer_functions` policies still present after 0003 redefined `reckon_apply_security()`, 0 SECURITY DEFINER functions in `pgboss`, `reckon_app` has no CREATE anywhere and no grants on `notion_webhook_handshakes`. The `/security-review` skill could not run (no `origin/HEAD`); its categories were applied by hand.

Checklist:
- ✅ Strict types: `strict` on, typecheck clean, no `any` in server code.
- ⚠️ `noUncheckedIndexedAccess` off in `apps/web` (RF9). Notion adapter casts SDK responses with `as unknown as` (RF8).
- ✅ Errors across action boundaries: `runAction` turns `ServiceError` into `Result`, rethrows redirects, logs and hides the rest. Notion actions use their own `Result` shape (RF8).
- ✅ Swallowed errors: fixed the Notion OAuth callback, which hid unexpected errors without a log line. Webhook `after()` failures are logged and kept on the event row.
- ⚠️ N+1: dashboard is one statement; detail is 5 queries; `loadTaskDtos` is 3. Fixed `processPendingEventsTx` marking up to 500 events one UPDATE each. Open: bulk status moves and check-in task moves call `updateTask` per task; Notion `applyPage` ~5 queries per page (RF5).
- ⚠️ Indexes (query → index): dashboard tasks agg/contributors → `tasks_project_status_idx`; latest snapshot → `progress_snapshots_project_date_key`; latest forecast → **none** (PK is `(ws, project, input_hash)`, RF4); last event → `task_events_project_time_idx`; last check-in / detail check-in → `status_updates_project_time_idx`; milestones → `milestones_project_position_idx`; assignees / deps → their PKs; Notion task lookup → `tasks_external_key`; sync link → `sync_mappings_connection_task_key`; pending webhook events → `notion_webhook_events_pending_idx`; webhook resolve → `notion_connections_data_source_idx`; people by external id / email → `people_external_key` / `people_email_idx`; memberships by user → `memberships_user_id_idx`; share token → `share_links_token_hash_unique`; sync log → `sync_runs_connection_time_idx`.
- ✅ RLS: every `workspace_id` table forced with one policy on `nullif(current_setting('app.workspace_id', true), '')::uuid`; app role owns nothing, NOBYPASSRLS; composite FKs; no-context and leaked-setting cases tested. ⚠️ cross-workspace CRUD test covers `tasks` only (RF7).
- ✅ Definer functions: owner-owned, pinned `search_path`, all names schema-qualified, EXECUTE only for `reckon_app`. Who can call / what leaks: `app_user_workspaces` (any user id whose `app.user_id` the caller sets: names + roles), `app_resolve_share_token` (needs a 256-bit token; returns password hash to the server; counts a view per call, also before a password check, RF6), `app_list_workspace_ids` (all workspace ids, unused so far), `app_notion_store_handshake` (**unauthenticated** insert via the webhook route), `app_notion_take_handshake`, `app_notion_claimed_handshakes` (ciphertexts only, global LIMIT 20), `app_notion_resolve_webhook` (ids only, after signature check). The `app.*` checks inside them stop mistakes, not a hostile caller. ⚠️ hygiene: `reckon_apply_security()` executable by PUBLIC (fails for the app role, harmless), `pg_temp` not last in `search_path` (RF4).
- ❌→⚠️ Notion handshake can be squatted by an unauthenticated POST, and the 20-claim cap breaks verification for older workspaces (RF1, Medium).
- ✅ Webhook signature: Notion SDK `verifyWebhookSignature` (WebCrypto HMAC verify, constant time) over the raw body; unsigned/tampered → 401; replays deduped on `(connection_id, event_id)`. Fixed: a chunked body with no Content-Length was buffered without a cap (now 413 past 1 MB, tested).
- ✅ Fixed: a signed webhook naming any page the integration can read (a standalone page, another database's row) was imported as a task, because only a *different* data source id was rejected. Now only rows of the connected data source are imported (tested).
- ✅ Secrets: Notion tokens AES-256-GCM with the integration id as AAD; handshake tokens encrypted; grep shows no encrypted column in any DTO or action result; logger redacts secret-like keys. ⚠️ OTP codes stored in plain text by Better Auth (RF3).
- ✅ Zod: actions (`runAction`), Notion actions, export route ids, webhook event, cron job data, env. ⚠️ Notion responses and OAuth state cast (RF8).
- ✅ Env: parsed once, fails with a readable list, lazy so `next build` needs none.
- ✅ Fixed (auth): `ALLOWED_EMAILS` was only checked at sign-up, so a removed address kept signing in; now checked on every new session (tested). Production no longer writes sign-in codes to the log when `RESEND_API_KEY` is missing. Resend call has a 10 s timeout.
- ⚠️ OTP brute force: 6 digits, 3 guesses per code, 3 sends/min/IP, but the limiter is in-memory, production-only and keys on a client-supplied IP header (RF3).
- ✅ CSRF / origin: Server Actions (Next origin check), Better Auth (trusted origin = base URL), cron (Bearer, constant time), webhook (HMAC), export routes are GET-only reads. Fixed: Notion OAuth callback now re-checks that the caller is still an admin of the workspace in the signed state.
- ✅ `proxy.ts`: optimistic cookie redirect for all `(app)` routes; real check in `(app)/layout.tsx` → `requireWorkspace()`. ARCHITECTURE corrected (it claimed `/app/*`, headers and rate limits in proxy).
- ⚠️ Public endpoints have no rate limit (`/api/webhooks/notion`, `/api/health`) (RF3, RF11).
- ✅ Migrations: 0000–0003 apply in order on an empty DB; `reckon_apply_security()` re-run after migrate and after pg-boss install.
- ⚠️ Background work: `notion.poll` and other jobs are stubs, webhook processing runs in `after()`, long transactions span Notion HTTP calls, write-back is not wired (RF2). No dead-letter queue (RF11).
- ⚠️ Read access is not role-scoped (guests read every project) (RF6). Notion OAuth returns to a route that does not exist (RF10).
- ✅ Test flake fixed: `notion-sync.test.ts` assumed rows come back in insertion order (`slice(before)`); it failed 2–4 tests per run on a reused database. It now compares by id.

Findings fixed in this review (files): `src/server/notion/sync.ts` (targeted refresh imports only rows of the connected data source), `src/server/notion/webhook.ts` (batched `markDone`, capped body read, structured logger), `src/server/auth.ts` (allowlist on session create, no codes in production logs, mail timeout, `server-only`), `src/app/api/notion/oauth/callback/route.ts` (role/workspace re-check, log unexpected errors), `src/server/actions/notion.ts` (structured logger), `server-only` on Notion server modules; tests in `test/integration/{auth,notion-sync,notion-webhook}.test.ts`.

Verdict: approved for Slices 1–2 with follow-ups. RF1, RF2, RF3 must be closed before Notion webhooks or public sign-up are enabled in a deployment; RF6's share-scoped RLS is a precondition for SH1.

### R2: B3/B4, SH1/SH2, SC1/SCX, A2, PH2/PERM, U4, N2, migrations 0004–0011 (12 Dec, senior-engineer)
Diff: `a7d5366..3c64367` (everything merged since R1, N2 included), reviewed in worktree `worktree-agent-a6bc2b0e8f7e76d7d`. Test DB `reckon_test_r2` (fresh, owner `reckon_owner`).

Evidence: before review, `vitest run` 506/506 on the R1→main tree; after merging N2 (510 on main) and the fixes: `vitest run` 52 files, 524/524; `tsc --noEmit` clean (after `next typegen`); `@reckon/metrics` 6 files, 138/138; `eslint` on every changed file 0 errors. New tests: `test/integration/review-r2.test.ts` (9 tests; 8 failed on main before the fixes, outputs quoted below), 4 new cases in `test/integration/notion-webhook.test.ts`, 2 in `src/server/prd/extract.test.ts`. Fresh-DB audit (psql on `reckon_test_r2` after 0000–0011): every table with `workspace_id` has `relrowsecurity` and `relforcerowsecurity`; the only public tables without RLS are `rate_limits` (no grant to `reckon_app`) and the four Better Auth tables (documented exception); all 10 SECURITY DEFINER functions are owned by `reckon_owner`, pin `search_path = pg_catalog, public, pg_temp`, are not executable by PUBLIC and are executable by `reckon_app`; `reckon_app` owns 0 relations and has NOBYPASSRLS.

Findings, highest first:

| # | Severity | Area | Finding | Evidence | Status |
|---|---|---|---|---|---|
| R2-1 | High | SH1 invites | Accepting a **project** invitation gave a workspace role: viewer invite → `viewer` (reads every project in the workspace), editor invite → `member` (edits tasks in every project, creates projects). An outside client invited to one project saw the whole portfolio, against DECISIONS "guests see only projects they were invited to". | `review-r2.test.ts` "a viewer invite does not let the invitee read…": `expected [ 'Board-only project', … ] to deeply equal [ 'Client project' ]`; "an editor invite edits the invited project only": `expected 'ok' not to be 'ok'` (status change on the other project succeeded). | Fixed: `acceptInvitation` adds a `guest` membership (existing memberships unchanged) + the project grant; `sharing.test.ts` updated. Existing accepted invitees keep their old role: ticket RV1. |
| R2-2 | High | N2 / RF1 | `app_notion_store_handshake` wrote an unauthenticated verification token into **every** pending slot of **every** workspace. Workspace A's admin could reveal the token Notion sent for workspace B; anyone could plant a token in any pending slot. | Repro (before 0011): A and B both start setup, one handshake POST with B's token, `revealWebhookToken` as A returns B's token (`expect(seenByA).toBe(bToken)` passed). | Fixed: migration 0011 replaces it with `app_notion_store_handshake(p_integration_id uuid, …)` (one pending slot of that integration, `FOR UPDATE`); handshakes are accepted only on `/api/webhooks/notion/{integrationId}.{hmac}` (`webhook-url.ts`, HMAC under `BETTER_AUTH_SECRET`), the bare URL drops them; events on the keyed URL verify only with that integration's token (or the env token). Settings show the keyed URL; `docs/NOTION_SETUP.md` and `e2e/notion.spec.ts` updated. Last-4 confirmation kept. Tests: "a handshake reaches only the pending slot of the integration its URL names", "…on the shared URL is dropped", "route answers 404 for a key it did not issue". |
| R2-3 | Medium | A2 upload | DOCX decompression bomb: mammoth inflates every part in memory before the 400k-character limit applies. A 355 KB `.docx` (150 MB of XML) cost 5.6 s and 1.4 GB RSS before being refused; the 10 MB upload cap allows ~30× that (OOM for any member who can upload). | Scratch measurement with `extractText`: before `{"upload":363009,"ms":5649,"peakRssMb":1439}`, after `{"ms":40,"peakRssMb":123,"outcome":"…expands to more than 64 MB…"}`. | Fixed: `src/server/prd/zip-limit.ts` walks the ZIP central directory and inflates each entry with zlib `maxOutputLength` (64 MB total, 2,000 entries; declared sizes not trusted) before mammoth; tests in `extract.test.ts`. PDF streams not checked: ticket RV4. |
| R2-4 | Medium | A2 plan | `POST /api/prd/{id}/plan` ran the planner (a paid Claude call, up to `AI_MAX_COST_USD_PER_IMPORT` each) before any permission check; only the draft save checked `project.create`. A viewer could spend the AI budget on any workspace PRD, and nobody's plan calls were limited, so the per-import cap did not cap cost. | "a viewer cannot start planning": `expected 200 to be 403`; "planning is rate limited per person": `expected 200 to be 429` on the 21st call. | Fixed: `project.create` checked first (403); 20 plans per person per hour (`rateLimitHit('prdplan:'+userId)`, 429 with Retry-After). |
| R2-5 | Medium | B4 / N2 numbers | A Notion sync changed tasks without moving `projects.updated_at`, the dashboard's freshness key, so the dashboard card kept the forecast cached before the sync while the project page showed the new numbers. | "the dashboard dial agrees with the project page after a sync": card `22%`, project page `100%` (`expected '22%' to be '100%'`). | Fixed: `syncCore` touches the project when the run created, updated or deleted tasks. The sync still does not enqueue a recompute (health alerts wait for the next recompute): ticket RV5. |
| R2-6 | Medium | RF6 / RLS | Guest scope in RLS covered only tables with a `project_id` column. `task_assignees`, `task_dependencies`, `sync_mappings`, `prd_sections`, `prd_questions`, `sync_runs`, `notion_webhook_events` were readable by a guest for every project (services check first, so this is the defence-in-depth layer the RF6 decision relies on). | "a guest cannot read assignees, dependencies or PRD sections…": `expected { assignees: 1, deps: 1, … }` (sections and questions 1 each) `to deeply equal { …0 }`. | Fixed: 0011 adds RESTRICTIVE `guest_parent_scope` SELECT policies that go through the parent row (whose own RLS applies the guest scope). |
| R2-7 | Low | A2 routes | No CSRF check on the mutating PRD route handlers (ARCHITECTURE §8 requires one; Better Auth's SameSite=Lax cookie is the only layer, which a sibling subdomain bypasses); the plan and draft routes buffered the whole body (`request.text()`) before checking its size. | "mutating PRD routes refuse a cross-site Origin": `expected 201 to be 403`; "bodies are capped while reading": `expected 200 to be 413` (2 MB of whitespace around `{"mode":"rules"}` was accepted). | Fixed: `crossSiteRefusal` (Origin / Sec-Fetch-Site) on upload, plan, draft; `readTextCapped` (16 KB plan, 5 MB draft, counted while streaming). |
| R2-8 | Low | SH1 rate limits | With `TRUST_PROXY` unset (the default, also in `docker-compose.yml`), every visitor shares one bucket: 60 share-page loads/min and 10 password tries/min for the whole deployment, so one client can lock every share page or every password form. | `share-support.ts` returns `"unknown"` for all visitors; `public-share.ts` keys `share:${ip}` / `sharepw:${ip}`. | Ticket RV2. |
| R2-9 | Low | SC1 / RLS | `guest_project_scope` requires `project_id IS NOT NULL`, so a guest cannot read their own frozen `score_entries` (project_id null) or workspace-level notifications; their frozen months are recomputed live and can drift from the frozen value. | Policy text in `reckon_apply_security()` (0007). | Ticket RV3. |
| R2-10 | Low | SPECV (open) | `SPEC_VERSION` is still "1.1" while MATH_SPEC is 1.2.1, so snapshots record the wrong spec version and the forecast cache key did not change with M3/LOAD. Already ticketed as SPECV; raised here because it breaks the snapshot reproducibility claim. | `packages/metrics/src/index.ts`. | Existing ticket SPECV. |

Checked and fine (no finding): `public-share` and `shared-view` copy fields by hand, honour hide-names / hide-details / dial-only, and read only the link's project; revoked, expired and unknown tokens give the same `not_found`; `ShareLinkDTO` carries no hash; invitation tokens hashed, single use, email-bound; `p_at` in 0010 is bounded to ±1 day and production never passes it (`setRateLimitClock` throws in production); PERM matrix: `score.viewOthers` founder only, Phase 2 services check role and flag, `guardPage` maps forbidden/not-found; `scores.monthly` is idempotent (frozen period skipped; a concurrent second run hits the `score_entries` unique key and rolls back that workspace only); forecast cache upserts on its PK; Notion SSRF: the pasted URL is parsed for an id only and the API base is fixed (`NOTION_API_BASE` refused in production by env parsing); OAuth callback redirects to a fixed path with error codes only; U4 terrain worker is a same-origin module worker, allowed by `worker-src 'self'` (the `blob:` source is unused, RV7); reveal of the webhook token is repeatable after a reload until the token is confirmed, then refused (tested). That is acceptable: only founders/admins of the workspace can call it, for their own integration, and the token verifies nothing until confirmed; reveals are not in the activity log (RV6).

Process note: one early run of the R2 test file went to the shared `reckon_test` database (env not exported in that shell); its global setup failed on migration 0007 against that DB's older schema and its teardown truncates workspace tables, as every integration run does. No other database was touched.

Verdict: approved with the fixes above; RV1–RV7 filed in TASKS.md.

## Numeric sign-off: packages/metrics

Reviewer: mathematician, 2026-12-11. Spec: MATH_SPEC.md 1.1. Scope: `packages/metrics/src/**` read section by section
against the spec and against `math-ref/`. Verdict: **approved for numbers**, with the follow-ups marked ⚠️.

Evidence (all run on 2026-12-11):
- `pnpm --filter @reckon/metrics test`: 5 files, 117 tests pass (66 golden cases deep-equal, Monte Carlo included).
- `python3 -I math-ref/run_all.py` twice: identical golden bytes (selfcheck ok, 66 cases).
- `python3 -I math-ref/crosscheck.py 300`: 1,200 random cases (analyzeProject, effortUnits, scorePerson,
  leaderboard/calibration) deep-equal; also 3 x 1,000 projects with other seeds.
- `python3 -I math-ref/mc_review.py`: numbers in MATH_SPEC 7.9.

| Area | Checked | Verdict |
|---|---|---|
| Exact arithmetic | Every ratio is a reduced `bigint` `Rational`; `toNumber()` is used for nothing displayed. The two places that touch JS numbers are exact: `correctDurations` (`n x raw < 2^51`, integer floor division) and the workspace-factor index `ceil((n+1) x 17/20)` | ✅ |
| Rounding only at display | All text goes through `percentDisplay`, `probabilityDisplay`, `fmt1/fmt2`, `roundHalfEven`; no `toFixed`, no early rounding; medians half-even exactly where 3.2 says | ✅ |
| Progress display (spec fix 1.1) | x = 1 with an open work item now shows 99% / bp 9999; open parent with all subtasks done earns credit 1 (justified in 3.1); goldens `progress_open_zero_point_item`, `progress_open_parent_subtasks_done`; property test: the report shows 100 only when every work item is done, and completing an item never lowers the displayed number | ✅ |
| Dial component | `apps/web/src/components/dial/Dial.tsx` floors a float itself and enters the done state at `value >= 100`, so an exact 1 with open work would read "100" and "Done". It must render `progress.text`, draw the arc from `bp`, and take the done state from `health.level === "done"` | ⚠️ request to frontend |
| Quantiles | Type 1 everywhere (cycle time, P50/P85/P95), beyond-horizon as +infinity | ✅ |
| Calendar | O(log holidays) counting checked against day-by-day counting; holidays on non-working weekdays are ignored (no double subtraction); integer UTC day numbers, so DST and time zones cannot move a date; impossible dates and years < 100 rejected | ✅ |
| PV / EV / ES | Window grouping of PV is an exact regrouping; ES = clamp(AT, lo, hi) as 4.3 | ✅ |
| Forecast horizon | Found by the cross-check: EWMA after a long idle stretch (and EV pace with a tiny ES) gave a date past year 9999 (Python crash; TS would throw past 2^53). Spec 7.7/7.8 now null the date beyond the horizon; EWMA health uses horizon + 1; goldens `forecast_ewma_beyond_horizon`, `forecast_ev_pace_beyond_horizon` | ✅ fixed |
| Monte Carlo | Draw order, seeding, conformal correction and chance match 7.2-7.6 exactly; review against the physicist checklist in 7.9 (MCSE ≤ 0.51 working days at 10,000 runs, chance SE ≤ 0.5 points) | ✅ |
| Replay (`src/replay.ts`) | Semantics adopted as MATH_SPEC 2.2.1, plus what is not replayed and the fixed instant format | ✅ |
| Snapshot reproducibility | The seed has no algorithm version: `progress_snapshots` should store `spec_version` | ⚠️ request to backend |
| Ordering of strings | Events sort by `at` as strings and ids by UTF-16 order (Python: code points); both are equal only for one fixed instant format and ASCII ids, now required by 2.2 | ⚠️ backend must emit `toISOString()` instants |
| Milestone method | All items done but a weighted milestone with no tasks still `active` gives progress < 1 while health is done (dial done, number below 100) | ⚠️ open, spec decision next release |
| Zero remaining points | Open items all at 0 points: EWMA says 0 days, Monte Carlo at least 1 day. Harmless (display is 99%, never "done") | ⚠️ noted |

### Polish: slice 11 (12 Dec, frontend + QA)
Scope: e2e stability (E2ESESS, E2EW), console, accessibility, phone layout, performance, BU2, CSEED, NAV, SH3, theme stubs, empty states, copy. Worktree `worktree-agent-ad514a4aea1822f73`, databases `reckon_e2e_pol` (seeded, `SEED_TODAY=2026-12-11`) and `reckon_test_pol`.

**E2E.** E2EW cause: the Turbopack dev server grew to ~5.6 GB RSS in one run with 2 workers on a 4-core, 15 GB, no-swap box shared with other agents, and was killed without a log line. Playwright now builds and serves a production bundle (`next build && next start`, `NEXT_DIST_DIR=.next-e2e`, `RECKON_E2E_BUILD=1` inlined at build so the e2e-only sign-in-code file and `NOTION_API_BASE` work in that build and nowhere else), 3 workers (`E2E_WORKERS`), `E2E_SERVER=dev` for the old way. E2ESESS: a `setup` project signs in founder, member and guest once and saves storage state; specs reuse it. Full suite (setup + desktop + phone, 211 tests) twice in a row on the final tree: 193 passed, 18 skipped, 0 failed, both times (4.1 and 4.2 min); the skips are desktop-only keyboard and pointer tests on the phone project. Fixed flakes: a board drag that reloaded before the server action answered, and keyboard moves sent before dnd-kit picked the card up. SH3: `/share-lab` answers 404 in the production build; dialog screenshots re-taken (`screenshots/sh3-share-dialog-*`).

**Audit spec (`e2e/audit.spec.ts`).** Every main route as founder, member, guest, logged out (sign-in, share page) and a first-run founder, at desktop and 390×844: console errors/warnings, page errors, Next overlay, axe (WCAG 2.2 A/AA, serious + critical), and on phone horizontal overflow and 44 px tap targets (probe-based; inline links exempt; dense task rows marked `data-tap-dense` use 24 px, the WCAG 2.5.8 minimum).

| | Before | After |
|---|---|---|
| Console errors / overlays | 0 / 0 | 0 / 0 |
| axe serious + critical | 79 (label-content-name-mismatch 58, list 6, aria-allowed-attr 6, scrollable-region-focusable 6, target-size 3) | 0 |
| Phone tap targets under 44 px | 1,504 (235 distinct) | 0 |
| Phone horizontal overflow | 1 route (forecast "not enough history" text) | 0 |

**Keyboard (`e2e/keyboard.spec.ts`).** Palette and `g t` / `g l` reach team and leaderboard; focus ring present on every Tab stop of the project page (the 12 forecast-dot stacks were 12 tab stops with a 1 px ring: now one stop, arrow keys, 2 px ring); share dialog traps focus and returns it; account menu; board card moved between columns with Space and arrows; Notion wizard completed with keys only. Reduced motion: no running animation over 250 ms or infinite on dashboard, project and board.

**Lighthouse 12** (production build, headless Chromium, default throttling; authenticated pages with the founder's cookie):

| Page | Mobile perf / a11y / BP | Mobile LCP, TBT, CLS | Desktop perf / a11y / BP | Desktop LCP, TBT, CLS |
|---|---|---|---|---|
| Sign-in | 92 / 100 / 100 | 3.3 s, 80 ms, 0 | 100 / 100 / 100 | 0.7 s, 0 ms, 0 |
| Dashboard | 80 / 100 / 100 | 4.1 s, 300 ms, 0 | 99 / 100 / 100 | 1.0 s, 10 ms, 0 |
| Project detail | 73 / 100 / 100 | 4.7 s, 400 ms, 0 | 98 / 100 / 100 | 1.1 s, 40 ms, 0.007 |
| Score | 79 / 100 / 100 | 4.4 s, 290 ms, 0 | 99 / 100 / 100 | 0.9 s, 30 ms, 0 |
| Share page | 86 / 100 / 100 | 3.9 s, 170 ms, 0 | 99 / 100 / 100 | 0.9 s, 0 ms, 0.003 |

Mobile performance misses the 90 target on four pages. Observed (unthrottled) LCP is 0.45–0.9 s; the simulated 4–5 s is render delay: the LCP text is in the streamed (dynamic) part of the page and paints after the main chunks run, which Lantern scales by the 4× CPU slowdown. Fixed on the way: section entrances (`Stagger`) rendered `opacity: 0` in server HTML and waited for hydration; they now animate only after client navigation (project page mobile 67 → 73). The terrain covers render in a worker and do not show in TBT. Left: ticket for moving the LCP text into the static shell (or a smaller main bundle; Lighthouse flags ~55–69 KiB unused JS). CLS is under 0.05 everywhere.

Verdict: self-check only; needs ui-ux and senior-engineer review.

### R4 (polish review): e2e build switch, coverSeed, phone CSS (12 Dec, senior-engineer)
Diff reviewed: the polish slice's changes outside its own area, `07e7a53` (e2e production build, `e2e-build.ts`, auth hooks, `NOTION_API_BASE`) and `a67ebab` (CSEED, `globals.css`, `StatBlock`), on main at `4e81af7`. Ticket RVPOL. Worktree `worktree-agent-a1e87281280fe7146`, test DB `reckon_test_r4` (fresh, owner `reckon_owner`).

Evidence: `scripts/check-e2e-build.ts` (new) builds the app twice from a shell with no Reckon env, as the Dockerfile does, and as Playwright does (`RECKON_E2E_BUILD=1`), then starts each in production mode with `RECKON_E2E_BUILD=1`, `E2E_OTP_FILE` and `TRUST_PROXY=1` set at runtime. Result: 11/11 checks pass. Normal build: `__RECKON_E2E_BUILD__` inlined in all 420 server files, no code file written, 4th sign-in code request from one address in a minute is 429, refuses to boot with `NOTION_API_BASE`. E2E build: 4 of 4 codes written, all 200, boots with `NOTION_API_BASE`. Before the fix, the compiled normal build already folded `testHooksAllowed()` to `false` (the OTP-limit lift and the file write were dead code). `vitest run` 63 files, 599/599 on `reckon_test_r4`; `@reckon/metrics` 238 passed, 3 skipped; `python3 -I math-ref/run_all.py` selfcheck ok, 155 goldens, no existing golden changed; `next typegen && tsc --noEmit` clean in `apps/web` and `packages/metrics`; eslint clean on the changed files. Dockerfile, `docker-compose.yml` and `.github/workflows/ci.yml` never set `RECKON_E2E_BUILD` (grep: only `playwright.config.ts`).

| # | Severity | Area | Finding | Evidence | Status |
|---|---|---|---|---|---|
| R4-1 | Medium | e2e switch | The worker is not built by Next. It runs `NODE_ENV=production` under tsx, so `process.env.RECKON_E2E_BUILD` was a runtime read there. With `RECKON_E2E_BUILD=1` in its env (for example in a `.env` shared through `env_file` by app and worker), `testHooksAllowed()` was true and `env.ts` accepted `NOTION_API_BASE`, so Notion sync and write-back jobs would send integration tokens to that host. The claim "setting the variable on a normal production server does nothing" held for the web server only. | `NODE_ENV=production RECKON_E2E_BUILD=1 tsx -e …`: `testHooksAllowed (worker-like process, old code): true`, `NOTION_API_BASE accepted in production: https://evil.example`. | Fixed. The flag is now a build-time constant (`compiler.defineServer: { __RECKON_E2E_BUILD__ }` in `next.config.ts`), read by `builtForE2E()` in `e2e-build.ts`, which fails closed (ReferenceError → false) in anything Next did not compile. `env.ts` uses it too. The `env` inlining of `RECKON_E2E_BUILD` was removed. Tests: `src/server/e2e-build.test.ts` (4). |
| R4-2 | Medium | Docker / build | `docker build` from a clean checkout failed. `getSession` evaluated `getAuth()` (env validation) before `await headers()`, so prerendering every `(app)` route at build time threw "Invalid environment configuration" (first `/workload`). Local builds passed only because `next build` loaded `apps/web/.env.local`. The CI `docker` job runs on push only, which is why nobody saw it. | `env -u … next build` (no `.env.local`): `Export encountered an error on /(app)/workload/page`, exit 1; after the fix the build completes with no env (the check script's builds). | Fixed in `src/server/session.ts` (read the headers first). |
| R4-3 | Medium | Docker | `.dockerignore` excluded `.env`/`.env.*` at the context root only (patterns without `**/` are root-anchored), so `apps/web/.env.local` (database URLs, `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`) entered the build context: the build stage loaded it, and the worker image (`COPY . .`) shipped it. | Pattern semantics per Docker's `.dockerignore` reference; not run here (no Docker daemon in this sandbox). | Fixed: `**/.env`, `**/.env.*`, `!**/.env.example`, `**/.next-*`. Builder to confirm with `docker build --target worker` and `ls -a apps/web` in the image. |
| R4-4 | Low | coverSeed | The share page's comment said the project name seeds the cover. | `SharedProjectPage.tsx:86`. | Fixed (comment). |
| R4-5 | Low | CSS `table-stack` | `display: block` on table parts below 640 px drops table semantics in WebKit (VoiceOver on iPhone, the target of this layout), and the `data-label` pseudo-content is read on top of the column header. axe does not see this. | Five tables (TeamScores, ScoreView). | Ticket TBLA11Y. |
| R4-6 | Low | CSS tap areas | The coarse-pointer 44 px `::after` also applies to links and buttons in running text (the audit probe exempts them, the CSS does not). Their areas overlap the lines above and below, and a wrapped link's box spans both lines. | `globals.css` touch-target rule. | Ticket TAP2. |

coverSeed (`cover-seed.ts`, `project-view.ts`, `shared-view.ts`), all four points confirmed:
- **HMAC with a server secret:** HMAC-SHA256 under `BETTER_AUTH_SECRET` with its own prefix `project-cover:`. Other uses of that secret carry different prefixes (`notion-webhook-url:`, `share-access:`), and the OAuth state signs base64url text with no `:`, so no seed equals another signature. New `src/server/cover-seed.test.ts` checks the exact construction and that the seed differs from an unkeyed hash and from another key.
- **Not reversible:** 22 base64url characters (132 bits) of an HMAC. Without the secret a guessed id cannot even be tested, and ids are random UUIDs. The test checks that no id fragment appears in 200 seeds.
- **No cross-workspace link:** the seed depends on the project id only, with no workspace part. Different projects get unrelated seeds (the test checks 200 distinct seeds, and ids one character apart share no prefix). The one link is intended: every share link of the same project shows the same seed, so the share page draws the same picture as the app.
- **Redaction test:** `test/integration/share-view.test.ts` serializes the whole share view (`buildSharedView` output) for all five option combinations, asserts the project id never appears and `coverSeed` equals `coverSeed(projectId)`, and checks that the app header uses the same seed. Not covered: the e2e response body (the release checklist item for hidden fields stays open).
- Note: rotating `BETTER_AUTH_SECRET` changes every cover picture (cosmetic).

CSS and `StatBlock`, checked for regressions only:
- Tap areas: zero specificity in `@layer base`. A static scan of every `<button>`, `<a>`, `<Link>` and `<summary>` found no control that relied on staying `position: static` (the only one with absolute children, `Toggle`, is already `relative`) and no nested controls whose outer `::after` could cover an inner one. dnd-kit cards (`role="button"`) hold no controls. No `after:` utilities on controls.
- `table-stack`: applies below 640 px only. Wide layouts are unchanged. See R4-5.
- `StatBlock` `muted`: defaults to false, and the non-muted classes are identical to before. The only caller (`ProjectHeader` `Stat`) drops `unit` when muted. No regression.

PROP1 (covered for the mathematician): the property test was wrong. With no work items, "every work item is done" is vacuously true, and a manual 100% check-in shows 100% while health stays `unknown`. MATH_SPEC 1.1 and 3.3 now say this (3.3 also covers the milestone method with no work items, which both engines already gave a value). Three new goldens; no existing value changed. Seed 42 path `1677:1:1` (manual, no tasks, 100%) is pinned in `properties.test.ts`. 3 × 20,000 runs pass, 28 of them showing 100% with no work items.

Verdict: approved after the fixes above. TBLA11Y and TAP2 are open (frontend). Review gate: the backend-developer should check the Dockerfile-adjacent changes (`.dockerignore`, `session.ts`).

### R5 (Slice 13 backend): E1-E3, E5, E8, E9 server side, migrations 0016-0017 (13 Dec, senior-engineer)
Scope: `packages/metrics/src/contribution.ts` against MATH_SPEC 25-26 (1.5.0), migrations 0016/0017 and their policies on `reckon_test`, `server/github/*`, `server/ai/difficulty.ts`, the Slice 13 services and actions, and the auto-suggest at the end of `recomputeProject`. Ticket E7 (backend half). Not a git tree, so reviewed by reading every file listed in the ticket.

Evidence: `npx pnpm --filter @reckon/metrics test` 287 passed, 3 skipped; `python3 -I math-ref/run_all.py` selfcheck ok, 195 goldens, no value changed; web `vitest run` 73 files, 713/713; `npx pnpm --filter @reckon/web typecheck` clean. `pg_policies` on `reckon_test`: every new table has RLS forced, `workspace_isolation`, the guest policies listed in 0016/0017, `own_row` on `github_user_connections`, `recipient_only_*` on `notifications`; `reckon_app` has no TRUNCATE on any of them.

| # | Severity | Area | Finding | Fix and test | Status |
|---|---|---|---|---|---|
| R5-1 | High | GitHub, integrity | A member could connect their own token, link a personal repo to a project they edit, and name other projects' task keys (`RK-n`) in PR titles or commits: `applyPull`/`applyCommit` looked tasks up workspace-wide, so the member wrote evidence onto tasks of projects they cannot edit (raising those tasks' effort and baselines). | `poll.ts` `findTask`: a repo read with a member's token only reaches tasks of its linked project (none when unlinked). Test `github.test.ts` "R5: keys in a member-token repo never credit tasks of another project". | Fixed |
| R5-2 | Medium | GitHub (GH2) | Rebase-merged PRs counted twice (PR pass + default-branch pass: rewritten commits have new shas). | `commitFingerprint` (sha256 of author email, author date, message) stored in `github_seen_commits` with the PR's shas; the commit pass skips a matching fingerprint. No migration. Test `github-commits.test.ts` "R5/GH2". | Fixed, GH2 closed |
| R5-3 | Medium | AI cost | Auto-suggest runs after every recompute: with a key set, a workspace that keeps adding tasks spent up to the $1 batch cap per recompute with no daily bound. Manual suggest actions had no rate limit (each call can reach Claude; a project call up to $1). | `autoSuggestDifficulty`: at most 24 Claude-capable runs per workspace per day (`difficulty-auto:{ws}`), then rules; runs with nothing unrated are not counted. `suggestDifficultyForTask/Project`: 30 per person per hour. Confirmed: only `difficulty is null` rows are loaded, the UPDATE skips `lead` rows, no task event is written (no loop). Tests in `contribution.test.ts` "R5: auto-suggest …", "R5: a person's suggestion requests are rate limited". | Fixed |
| R5-4 | Low | AI robustness | One unrated task with a blank title made `suggestDifficultyBatch` throw, so no task of that project was ever auto-rated. | Blank titles filtered before the batch. Same test as R5-3. | Fixed |
| R5-5 | Low | GitHub input | Repo names accepted `.`/`..` segments (`../..`), resolving to other `api.github.com` paths requested with the workspace token. Origin check held, so no token left GitHub. | `repoName` refine in `github/actions.ts`. | Fixed |
| R5-6 | Low | Requests UI data | `createdByName` / `authorName` empty for accounts without a name (coordinator item 1). | `shownName`: person display name, else account name, else email local part (`blockers.ts`). Test `tracker-requests.test.ts` "R5 follow-ups". | Fixed |
| R5-7 | Medium | Blockers | A blocker stayed open (and the task blocked) after the task was done (RK-2 in the dev DB; coordinator item 4). | `resolveBlockersOfDoneTasks` in `updateTask` and bulk moves: resolves open blockers with "Resolved because the task was completed." and ends the blocked interval with an `unblocked` event. Test as R5-6. Existing rows in the dev DB are not migrated. | Fixed (Reckon edits); Notion-synced completions open |
| R5-8 | Info | Task DTO / page data | Coordinator items 2 and 3. | `TaskDTO.code {commits, prs, linesHand}` (task totals only, one grouped query; statement budget in `bulk-moves.test.ts` 13 → 14); `viewer.isLead` and `viewer.canConfirmDifficulty` in `getProjectPage`; `BoardWeights` exported from `contribution-types`. Test `canConfirmDifficulty` in `contribution.test.ts`. | Done |

Checked and fine: token never in a DTO, log or error text (fixed messages; URL origin pinned; fine-grained PAT shape; AAD = row id); member token rows own-row only; admins see connections through a definer function with pinned `search_path` and no token or email; identity claims on member connect come from GitHub-verified login and emails, auto-match needs exactly one person; pagination bounded (10 list pages, 200 PRs and 200 commits per run, 3000 files per PR); per-PR transactions with a compare-and-set cursor; generated-path classification. §26.7: services cut the DTO after the viewer-free cache; `getProjectBoard` refuses a lead of another project, admins and members; guests get no standing; actions call only services. Engine: TS matches 25.3-25.7 and 26.1 formula by formula (clamps, `lg`, code and unlinked bonus, rework max); no division by zero reachable (cycle >= 1, priors > 0, baselines > 0, eligibility needs days); loops bounded; deterministic (sorted ids, seeded draws). Indexes cover the new queries (tasks number, task_code_stats task/person, seen commits PK, notifications user/time, requests project/task, mentions person).

Open (not fixed, owners in the report): any task editor can set `revisions` on another person's task and lower its rework score (with OWN1); a member may link any repo the workspace token can read to a project they edit (admin-scoped token, project-level evidence only); `github_integrations` (encrypted token) and `notifications` INSERT are open to every non-guest member at the RLS level, the services are the only path; the public share context (no user) passes `own_row`/`recipient_only_*` like jobs, share services never read those tables; with project totals and their own share, a member of a two-person project can infer the other's share (inherent); Notion-synced completions do not auto-resolve blockers.

Verdict: approved after the fixes above. Review gate: the backend-developer should check `poll.ts` (R5-1/R5-2), `difficulty.ts` (R5-3) and `tasks.ts` (R5-7).

#### R5 open items: outcome (13 Dec, backend-developer, manager decisions in DECISIONS.md)
Migration `0018_slice13_ownership_hardening` applied to `reckon` and `reckon_test`. Tests: `test/integration/r5-hardening.test.ts` (new), plus `notion-sync.test.ts` "R5-7: a completion synced from Notion …".

| Open item | Outcome |
|---|---|
| Any task editor could set `revisions` on another person's task (OWN1) | Fixed. OWN1 in `services/tasks.ts` (`assertCanEditTask`, `assertCanEditTasks`): non-leads edit only tasks they created or are assigned to; bulk/check-in moves refuse the whole batch naming the tasks; reorders check tasks whose status/milestone changes. Rework fields: reviewer (not an assignee) or lead only. Tests: ownership matrix, bulk and check-in refusal, board drag, rework permission. Four older tests now assign the member first (`permissions-api`, `read-scope`, `tracker-requests`). |
| A member may link any repo the workspace token can read | Fixed by the token policy: members cannot read the token, so `linkRepo` uses their own connection; unlinking needs no token. |
| `github_integrations` open to every non-guest member | Fixed. RESTRICTIVE `admins_and_jobs_only` (founders, admins, jobs). Test: member and team lead see 0 rows and cannot insert; founder, admin, job see it. |
| `notifications` INSERT open to every member | Fixed. RESTRICTIVE `actor_is_caller_insert`: actor = `app.user_id` and recipient a workspace member, or a job. Test: forged actor, missing actor, outsider refused; the service's shape and a job insert pass. `forecast.test.ts` health alert and `guest-own-rows.test.ts` fixtures now insert as the job, as production does. |
| Public share context passes `own_row` / `recipient_only_*` | Fixed. `withPublicShare` sets `app.public_share`; `no_public_share` on `github_user_connections`, `person_identities`, `notifications`, and the token policy excludes it. Test: the share context reads 0 rows from those four tables and the same tasks as a job. |
| Notion-synced completions do not auto-resolve blockers | Fixed. `applyBatch` calls `resolveBlockersOfDoneTasks` (system actor, source `notion`). |
| Dev DB: RK-2 open blocker on a done task | Resolved once as superuser with the standard note, resolver = the user who moved it to done, plus an `unblocked` event (source `system`) and `blocked_reason` cleared. SQL below. |
| Two-person inference of the other's share | Inherent, unchanged. |

One-off SQL run on `reckon` (1 row): select open `blocker` requests on `done` tasks into a temp table with the last done-mover; `update task_requests set status='resolved', resolved_by_user_id=done_by, resolved_at=now(), resolution_note='Resolved because the task was completed.'`; insert one `unblocked` task event per task that still had `blocked_reason`; `update tasks set blocked_reason=null`. Re-running it changes nothing.

Evidence: web `vitest run` 74 files, 725/725; `npx pnpm --filter @reckon/web typecheck` clean.

### R6: Slice 13 frontend and the UI1 pass (13 Dec, senior-engineer, ticket E7)
Scope: `components/ui/Stat.tsx`, `app/globals.css`, `components/projects/{ProjectDashboard,ProjectPage}.tsx`, `components/{tasks,contribution,requests,team}/*`, `components/app/{NotificationBell,CommandPalette,ShortcutListener,Logo,AppFrame}.tsx`, `lib/{shortcuts,commands}.ts`, `app/(app)/{score,leaderboard,projects}/**`. Not touched: `packages/metrics`, `math-ref`, the workload service (other agents at work).

Evidence: `tsc --noEmit` clean; `pnpm lint` 0 errors, 333 warnings (it was linting `.next-e2e` build output: 1,334 errors before the ignore below); web `vitest run` (TEST_DATABASE envs) 79 files, 736/736; Playwright full suite on the production e2e build, port 3100 (`E2E_SKIP_BUILD=1 E2E_PORT=3100 E2E_ADMIN_URL=postgres://aman@localhost:5433/reckon E2E_CHROMIUM=…/chromium_headless_shell-1248/…`): first run 120 passed / 73 failed, final run **186 passed, 18 skipped, 7 failed** (all 7 are phone tap-target audits, R6-9).

Privacy, checked live on :3000 as e2e-member@example.com: every HTML, RSC and server-action response of `/projects`, the demo project (all tabs, bell), `/score`, `/score?month=2026-11`, `/leaderboard` (redirects to `/score`), `/team`, `/team/scores`, `/team/scores/<Ben>`, `/workload`, `/portfolio`, `/activity` (33 responses) was saved and searched for Ben's and Chen's person ids and names. They appear only as task assignees, in `people` lists and in the Team tab's `members` (id + name, no figures); the Team action returns `access:"own"`, `rows:[]` and the member's own standing; no score, rank, output, share or unit figure of anyone else is in any payload. Pass.

| # | Severity | Area | Finding | Fix |
|---|---|---|---|---|
| R6-1 | High (suite) | e2e / React 19.3 | 40+ specs failed with strict-mode violations: after a full load the page briefly holds two copies of streamed content, the live one and React's throttled `<div hidden id="S:…">` (measured: both present 100–300 ms after load; the client renders the boundary from the RSC payload before `$RC` reveals the HTML). Not visible to users. | `e2e/helpers/test.ts`: `goto`/`reload` wait until no hidden `S:` segment is left (Page prototype, so pages from `browser.newContext()` get it); every spec imports `test`/`expect` from it. |
| R6-2 | Medium | Stale numbers | Team tab figures (`useProjectContribution`) loaded once per visit: tasks finished on the Tasks tab left Delivered and shares stale until reload. | `ProjectPage` reloads them each time the Team tab is opened again. |
| R6-3 | Medium | Race | Bell: switching filters quickly, or "Show older" then a switch, let an older response overwrite or append to the newer list. Mark read / unread / all had no rollback on failure. | Load sequence guard; failed marks restore the rows; failed "Mark all read" reloads list and count. |
| R6-4 | Medium | A11y (phone) | UI1 regressed 44 px targets: tabs 40 px, inputs 40 px, phone search button 40 px with its widened hit area over the bell, project header lines 4 px apart. | `Tabs` h-11, `Input` h-11 (phone only), search `size-11`, header `gap-y-5` on phones. |
| R6-5 | Medium | Performance | Project page first load: ~170 KB gz beyond the sign-in baseline (ARCHITECTURE §9 budget 140 KB excl. framework); board (@dnd-kit) and timeline loaded on every visit. Task rows were not memoised, so each focus move (j/k) re-rendered every row. | Board and timeline via `next/dynamic` (now ~152 KB, total 439 → 422 KB gz); `TaskRow` memoised. Still over budget: R6-10. |
| R6-6 | Low | Shortcuts | Global single-key shortcuts fired while a dropdown menu or listbox was open (`c` in a menu's typeahead focused "Add a task"). | Listener also pauses on `[role=menu]`/`[role=listbox]`. |
| R6-7 | Low | Rollback | `useSettingsSave` restored the whole settings object on failure, undoing another save that had succeeded meanwhile. | Rolls back only the failed patch's keys. |
| R6-8 | Low | A11y / copy | Request "Kind" switch used `role=radio` without roving focus or arrow keys. "Add a task" showed a hint sentence on focus; palette empty state said "Try a project name…" (DESIGN §0). | `aria-pressed` toggle group; hint and "Try…" removed. |
| R6-9 | Medium | A11y (phone), open | Phone tap-target audit still fails on 7 routes: `(?)` buttons and row toggles inside `overflow-x-auto` tables are clipped (leaderboard, Team tab, dashboard confidence); dashboard and workload project links sit within 21 px of a `(?)`/text; Stat `sub` links ("My score", "0 of 5 needed") 15 px under the value; team Owner/Lead selects 28 px and stacked; project-settings export links 18 px apart; Team tab scrolls sideways at 390 px. | Request to ui-ux-engineer + frontend (exact list in `test-results`, run 5). |
| R6-10 | Low | Performance, open | Project page still ships every tab's code in one 58 KB gz chunk (Team, difficulty, CSV import, requests). | Request: lazy-load tabs not on screen. |
| R6-11 | Info | Tests | Stale copy expectations after UI1 ("December 2026 so far" header, "October 2026. Based on…"), "Account" heading now also matches "Your GitHub account", board drag started below the fold, dnd-kit drops an arrow key sent in the same tick as the pick-up. | Specs updated (`detail`, `score`, `phase2`, `projects`, `keyboard`). |
| R6-12 | Info | Tooling | Playwright 1.63.0 expects Chromium 1243; the cache holds 1248. `adminSql` defaults to user `postgres`, which does not exist here. `eslint` linted `.next-e2e`. | `E2E_CHROMIUM` (launch `executablePath`) in `playwright.config.ts`; run with `E2E_ADMIN_URL`; `.next-e2e/**` ignored. |

Checked and fine: optimistic task store rolls back by ending the transition; Chromium fires `blur` when a focused input is removed, but React does not call `onBlur` on the unmounting input (probed: Enter in the points editor sends 1 action, Escape 0); row shortcuts stop at fields and preventDefault so the global listener skips them; dialogs (Radix) trap focus; reduced motion stops CSS animation and Motion (`MotionConfig reducedMotion="user"`); ink-3 on black is about 6.4:1.

Dead code: `components/team/Leaderboard.tsx` is imported by nothing (delete the file); `getLeaderboardView` is then used only by two integration tests.

Verdict: changes requested for R6-9 (phone touch targets); the rest is fixed.
