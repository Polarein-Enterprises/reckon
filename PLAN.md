# Plan

Vertical slices from brief section 13. Each slice ships database → server → UI → tests before the next starts.
Gate per slice: senior-engineer review · mathematician sign-off on numbers · ui-ux screenshot review · physicist motion check (if animated).

## Phase 0: research and specs
- [x] Research notes per role (`research/*.md` → `RESEARCH.md`)
- [x] `MATH_SPEC.md` + `math-ref/` golden values + backtest
- [x] `DESIGN.md` + tokens
- [x] `MOTION_SPEC.md` + motion tokens
- [x] `ARCHITECTURE.md` + `SUITE_MAPPING.md`
- [x] `MODEL_CARD.md` plan + eval set

## Slices
1. [x] Foundation: monorepo, strict TS, lint, DB + migrations + RLS, auth, tokens, app shell (sidebar, ⌘K; single black theme since 11 Dec), Dockerfile
2. [x] Projects, tasks, manual check-ins, event log
3. [x] Progress engine + dial on dashboard
4. [x] Detail view: header, burn-up, milestones, tasks (list + board), contributors, activity
5. [x] Forecast engine: Monte Carlo + SPI + fallback, health, daily snapshots job
6. [x] PRD import: parsing, AI plan, review screen, coverage/traceability
7. [x] Notion: connect, map, import, webhooks + polling, sync log
8. [x] Sharing: links, invites, public page
9. [x] My score
10. [x] Phase 2 behind flag: roles, assignment, founders' view, monthly leaderboard
11. [x] Polish: motion, empty states, copy, mobile, a11y, performance, demo seed

## Slice 12 (added 12 Dec, owner request): complete work analysis for any kind of work
12. [ ] Maths (M4, M5) → services (M4-SVC, A5-SVC) → Work analysis UI (A5-UI) → templates for non-software work (TPL) → review
