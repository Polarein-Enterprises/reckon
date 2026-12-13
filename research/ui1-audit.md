# UI1 audit: every route, 13 Dec 2026

Before screenshots: `research/screens/ui1/before/` (founder and member, 1440×900 and 390×844, plus signed-out sign-in and the share lab). Ranked by how much each problem costs the people using Reckon every day: developers, companies and designers who read numbers fast.

## Ranked problems

1. **The project header eats the first screen.** At 1440 the tabs start at y = 754: breadcrumb, a 56 px name, a 120 px dial, a status row, the seed description, three 40 px figures with two lines each, an as-of line, a forecasts toggle with a calibration sentence, then a check-in banner. Every tab (Tasks, Team, Risks…) repeats all of it, so the actual tab content is below the fold on every visit. On the phone the tabs start at y ≈ 1130.
2. **Explanatory sentences everywhere** (owner: "I don't need any explanation under any tab"). Found on: dashboard summary sentence and org line ("This month so far: not enough people to rank yet (0 have enough data, 5 needed)…"); project check-in banner ("A two-line update keeps the forecast honest"); calibration line ("Not enough finished projects yet. In testing on synthetic data…"); the project description shown under the header (demo seed prose); Overview "Burn-up" section intro sentence; Milestones intro paragraph (P85 explanation); Team tab "Ring: earned share. Tick: expected share", "23 rated tasks, 25.19 units of the delivered effort", Load footnote; Leaderboard and Team page descriptions; Team page "People" and "Assign projects" paragraphs; Score page "Too early…", "Counted so far…", "In flight" sentence, "What is measured, and why" essay, trend-chart footnote; Settings hints under every section (Working days, Health thresholds, Stale after, Score weights, Data retention, Privacy, Phase 2, Members) and the GitHub numbered how-to lists; New Notion, PRD import, Notion sync and team-scores page descriptions; empty states with two-sentence bodies (Portfolio, Workload, dashboard).
3. **Page titles and figures are display-sized.** 40 px page titles, a 56 px project name, 48 px stat figures and a 120 px dial in a tool that people scan. Body is 15 px. It reads like a landing page, not a work tool; density is about half of what a professional tracker shows.
4. **Dashboard is one row and two sentences.** No stat tiles, no owner column, health hidden under the name, rows 120 px tall with an 88 px dial; the founder org summary is a sentence; "Waiting on you" is a full-width list with no count strip.
5. **Leaderboards are prose lists, not ranked tables.** "Not ranked: fewer than 5 counted tasks. 4 tasks counted, 9 available days." per row, no rank, score, interval or columns; org and project boards look the same as a paragraph.
6. **Team tab mixes three layouts** (ring rows with a sentence each, a bar per row, then a second table with a prose "Load" column "About 38 working days of work at their usual pace"). Needs one grid of rings plus one table.
7. **Settings is a single 3,300 px column** of forms, each with a paragraph. No navigation; GitHub setup steps are a numbered essay. Needs a two-pane layout (section nav left, panel right), labels only.
8. **Controls are oversized and inconsistent.** Buttons 36 px default, inputs 36 px, filter selects 28 px; tabs 40 px with 15 px labels; tasks toolbar has its own sizes. One control height system is missing.
9. **Tables differ page to page**: task list, score tables, Team load table and milestones each use their own header style, padding and number alignment; none has a sticky header.
10. **Full-page capture glitch.** In full-page screenshots the phone bottom bar and the check-in bar appear mid-page, and on desktop the sticky sidebar appears only at the top. Cause: `position: fixed/sticky` elements are painted at the first viewport when Chromium stitches a full-page capture. Not a real layout bug (scrolling in a browser is correct); after-screenshots resize the viewport to the page height instead.
11. **Task row click in the task list can land on the blocker link** (popover opens instead of the task sheet) because the blocker text sits inline in the title cell. Minor.
12. **Workload says "No open work to compare yet"** while the Team tab shows 16 open tasks for three people. Data rule (needs completed-work pace per person), not a layout issue; filed as a Request.
13. **Command palette lacks** Team, Requests, Leaderboard, raise blocker, notifications and GitHub commands.
14. **Empty states** use a heading plus a two-line explanation and a large button; should be one line plus an action.

## Options removed (system decides)

- Dashboard **Sort** select: sort is health then due date (the only order a founder needs); column headers do not need a second control. Health and owner filters stay.
- Project header **"All three forecasts" disclosure** moves behind the (?) of the forecast number; it was a second explanation surface.
- Check-in reminder **dismiss (×) banner** becomes a quiet "Last check-in 7 days ago" chip in the header with the Log check-in button already present.
- Score page **"Show as table"** stays (accessibility), the explanatory footnote goes.

## Copy removed or cut to values (done)

Team page People and Assign projects paragraphs and per-person sentences (now table rows, full load sentence in a tooltip); Milestones intro (now "Milestone forecasts at 85%" with a (?)); Requests intro and empty-state second line; composer notify sentence (now "Notifies the project leads. @ to tag"); Activity, Risks, PRD, timeline and filter empty-state bodies; activity page empty body; "That is everything since the project started"; CSV import description (now the column list); shortcut-help and share-dialog descriptions; team-scores footnote (now "Scale 0–100 · hollow: fewer than 5 tasks"); project-settings "Only founders and admins can delete projects" (now "Founders and admins only").

Also removed: the full-width phone **Check in** bar (the header button now shows at every width, icon-only on phones).

Not cut: the Notion mapping and webhook setup paragraphs (procedural steps for an external tool), destructive confirm texts, and the risk and activity detail lines (they are data). `components/team/Leaderboard.tsx` is no longer imported anywhere; deleting it was blocked in this session.

## Kept on purpose

- Sign-in statement and its one line (the only marketing surface, signed out).
- Validation errors, confirm-dialog text for destructive actions, one-line empty states, the (?) popovers on numbers.
