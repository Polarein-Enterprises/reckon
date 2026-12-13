# Team rules (every agent reads this first)

- Repo: `/Users/aman/Desktop/reckon` (pnpm monorepo, macOS, **not a git repository**: several agents edit the same tree at once, so stay strictly inside the files your brief gives you). Product name: **Reckon**. Full brief: `BRIEF.md`. Decisions so far: `DECISIONS.md`. Plan: `PLAN.md`.
- Your role file is in `.claude/agents/<role>.md`. Follow its mission, file ownership, definition of done and review gate.
- Stay inside the files you own. If you need a change in someone else's file, write it under "Requests" in your final report instead of editing.
- Do **not** run `git commit` unless your instructions say you work in a worktree. The manager commits the main tree.
- Do **not** add npm dependencies unless your instructions allow it; list what you need in your final report. Already installed in `apps/web`: next 16.5, react 19.3, drizzle-orm 0.45 + postgres (postgres.js), better-auth 1.7, motion 15, zod 4, @anthropic-ai/sdk, @notionhq/client 5, pg-boss 12, cmdk, radix-ui, d3-scale/d3-shape/d3-array, date-fns 4, @dnd-kit, mammoth, unpdf, papaparse, server-only; dev: drizzle-kit, vitest 5, fast-check 4, @playwright/test 1.63 (matches the preinstalled Chromium), tsx, dotenv, typescript 5.9.
- Next.js 16.5 differs from your training data (e.g. `cacheComponents` is on). Before writing Next code, read the relevant guide in `apps/web/node_modules/next/dist/docs/`.
- Local Postgres 16 runs on **port 5433** (port 5432 is someone else's Postgres 14: never touch it). Superuser is the OS user `aman` (trust auth), DBs `reckon` and `reckon_test`, roles `reckon_owner` (password `owner_dev_pw`) and `reckon_app` (password `app_dev_pw`, NOBYPASSRLS). Run web tests with `TEST_DATABASE_URL=postgres://reckon_app:app_dev_pw@localhost:5433/reckon_test TEST_DATABASE_OWNER_URL=postgres://reckon_owner:owner_dev_pw@localhost:5433/reckon_test`. psql: `/opt/homebrew/opt/postgresql@16/bin/psql -h localhost -p 5433`. pnpm: `npx pnpm`.
- The dev server for the owner is running on http://localhost:3000. Do not stop it and do not start another on port 3000; for your own checks use another port (e.g. `npx pnpm --filter @reckon/web exec next dev -p 3100`) and stop it when done.
- Python 3 is installed (check which of numpy/scipy are importable before relying on them; the reference implementation uses exact `fractions` arithmetic). Run with `python3 -I`.
- Research: write findings as short bullets in `research/<your-role>.md`, each with a source link and the decision it led to.
- Writing: all user-facing copy is plain, specific, sentence case, no exclamation marks, no "unlock/seamless/elevate/supercharge/leverage/delve". Use the unslop skill if available.
- Never invent data and present it as real. Demo data is labelled as demo.
- Your final message is read by the manager only: list files changed, what is verified (commands run + results), what is not done, and Requests for other roles. Keep it under 400 words.
