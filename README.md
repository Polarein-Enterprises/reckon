# Reckon

A project tracker that tells you where each project really stands: how much is done, how that compares with the plan, and when it will likely finish. Every number comes from a tested engine, and every forecast comes with a measured range.

The brief called it "Pulse"; the product is named Reckon (see `DECISIONS.md`).

> **Keep this repository private.** It contains the Switzer font files, whose licence (ITF Free Font License 2.0) forbids redistribution. See `DECISIONS.md` → Typeface.

## What it does

- **Start a project three ways:** from a PRD (upload or paste, then review the suggested milestones and tasks before anything is created), from a Notion database (kept in sync, optional write-back), or by hand.
- **Dashboard:** every project as a dial showing work done, with a tick where the plan says it should be, plus health (on track / at risk / off track, always as an icon and a word, not just a colour) and the likely finish range.
- **Project detail:**
  - the three headline numbers, each with "How is this calculated?"
  - all three forecasts: Monte Carlo, SPI(t) and EWMA
  - a burn-up chart with a hatched forecast cone
  - milestones, tasks (list, board and timeline), contributors, risks, PRD coverage and activity
- **My score:** a personal monthly score from five parts, with the reasoning shown. Early in a month it says "too early" instead of guessing.
- **Share links:** read-only links with options to hide names, hide task details or show only the dial and milestones. Links can have a password and an expiry date, and can be revoked. You can also invite people by email.
- **Phase 2** (behind `FEATURE_PHASE2=1` and a workspace switch only a founder can turn on): roles, project leads, the founders' view of everyone's scores, and a monthly leaderboard.

## How the numbers are made

`packages/metrics` is a pure TypeScript engine; `math-ref/` is an independent Python implementation of the same spec (`MATH_SPEC.md`).

- **Exact arithmetic:**
  - Displayed numbers are exact fractions (bigint) and are rounded only for display.
  - Progress never shows 100% while work is left.
- **Golden tests:**
  - 70 hand-built cases must match the Python reference exactly, Monte Carlo included: both use the same seeded random generator.
  - A random cross-check compares 300+ generated projects between the two.
- **Calibrated forecasts:**
  - Monte Carlo runs 10,000 simulations on the last 60 working days of throughput.
  - A conformal correction (×9/8) brought the 85th-percentile forecast from 77.7% to 86.3% held-out coverage in the backtest (`math-ref/BACKTEST.md`).
  - The backtest data is synthetic and labelled as such.
  - Each workspace switches to its own measured correction once it has enough finished forecasts.

## Run it locally

**On a Mac:** open Terminal in this folder and run `./start-mac.sh`. It installs Node 22, pnpm and Postgres 16 with Homebrew if they are missing, sets up the database, adds the labelled demo project and opens http://localhost:3000. Sign-in codes appear in that Terminal window; sign in as `demo@reckon.local` to see the demo. Run the same command to start it again later.

**By hand** (any OS). Requirements: Node 22+, pnpm 10, Postgres 16.

```bash
pnpm install
cp .env.example apps/web/.env.local     # fill in the values marked required
# create roles and databases: see docker/postgres/init.sh (reckon_owner runs migrations, reckon_app serves requests)
pnpm --filter @reckon/web db:migrate
SEED_TODAY=2026-12-11 pnpm --filter @reckon/web db:seed   # demo workspace, clearly labelled "Demo"
pnpm dev                                                   # http://localhost:3000
```

The seed prints the demo sign-in address (`demo@reckon.local`). Add it to `ALLOWED_EMAILS` in development only. Outside production, sign-in codes are written to the server log when no email provider is configured.

Or run everything in containers: `cp .env.example .env`, fill in the secrets, then `docker compose up -d --build` (Postgres, migrations, app and job worker).

### Only the engine, for another app

`pnpm install && pnpm engine` starts Reckon's engine alone at http://127.0.0.1:3300, without a database. Another app sends it a task table and shows the report; see `packages/connect/server/engine.ts` and `connectors/pbs/README.md`.

### Tests

```bash
pnpm --filter @reckon/metrics test        # engine: golden, property, edge cases
python3 math-ref/run_all.py               # reference self-check + golden regeneration check
pnpm --filter @reckon/web test            # unit + integration (needs a test database; see vitest.config.ts)
SEED_TODAY=2026-12-11 pnpm --filter @reckon/web db:seed && pnpm --filter @reckon/web e2e   # Playwright, desktop and phone
pnpm --filter @reckon/web exec next typegen && pnpm --filter @reckon/web typecheck
```

## Security model

- **Workspace isolation:** every tenant table has `workspace_id`, and Postgres row-level security is enabled and forced.
- **Least privilege:** the app connects as a role that cannot bypass row security and owns nothing. Cross-workspace lookups go through a few `SECURITY DEFINER` functions with a pinned `search_path`.
- **Secrets at rest:** Notion tokens are encrypted with AES-256-GCM and never returned by any API.
- **Share tokens and passwords:** only a SHA-256 hash of each share token is stored, and share passwords use scrypt.
- **Sign-in:** email codes are stored hashed, with rate limits held in Postgres. An optional allowlist restricts who can sign in.
- **Background jobs:** they run on pg-boss. Cron endpoints need `CRON_SECRET`, and the public health endpoint shows only `{ok, db}`.

## Documents

| File | What's in it |
|---|---|
| `RESEARCH.md` | Research behind the engineering, maths, design, motion and AI choices |
| `DECISIONS.md` | Every decision made without asking, with the reason |
| `PLAN.md` | The vertical slices and their status |
| `DESIGN.md` | Design system: single black theme, type, hairlines, imagery and effects |
| `MOTION_SPEC.md` | Spring tokens and where each is used |
| `MATH_SPEC.md` | Every formula the app displays |
| `ARCHITECTURE.md` | Data model, request flow, jobs, Notion sync |
| `SUITE_MAPPING.md` | How Reckon fits the wider product suite |
| `MODEL_CARD.md` | PRD planner: method, evaluation, limits |
| `REVIEW.md` | Senior-engineer review log and numeric sign-off |
| `docs/NOTION_SETUP.md` | Connecting a Notion database |
| `TASKS.md` | Tickets and follow-ups |
