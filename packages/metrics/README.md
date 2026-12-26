# @reckon/metrics

Reckon's calculation engine: pure, framework-free TypeScript that implements [MATH_SPEC.md](../../MATH_SPEC.md) v1.0
and reproduces the Python reference in `math-ref/` exactly. The 62 golden cases in `test/golden` (Monte Carlo
included) must deep-equal. Ratios are exact `bigint` rationals and are rounded only when they become text. The package
targets ES2022 and uses no DOM or Node API, so it runs in the browser, in a Web Worker, or on the server.

```sh
pnpm --filter @reckon/metrics typecheck
pnpm --filter @reckon/metrics test     # golden, property, edge-case, unit tests and the performance budget
pnpm --filter @reckon/metrics bench    # performance test only
```

Exact values are serialised as `"num/den"` strings in lowest terms (spec [§1](../../MATH_SPEC.md#1-numeric-representation-and-rounding)).
Points and effort units are integer hundredths (`points_c`, `units_cu`). Dates are ISO local dates. The engine never
converts time zones.

## Project report

**`computeProjectMetrics(input: ProjectInput): ProjectMetrics`** returns everything a project page needs. That is
every section of `analyzeProject` plus `explain`, the data behind "How is this calculated?" (as-of date, inputs used,
which tasks were done, partly credited, unestimated, cancelled, descoped or unplannable, the window completions, the
Monte Carlo seed and calibration factor, the health thresholds and both health signals, one-sentence explanations),
and `snapshot`, the `progress_snapshots` row. See spec [§14](../../MATH_SPEC.md#14-output-format-reckonreportv1).

**`analyzeProject(input: ProjectInput): ProjectReport`** builds the `reckon.report.v1` report (progress, schedule,
throughput, cycle_time, scope, forecast, health, stale) for one project as of `input.as_of`, with field names exactly
as in the golden files. The caller passes state as of `as_of`. Dates after it are rejected
([§2.2](../../MATH_SPEC.md#22-canonical-project-input-reckonprojectv1), [§14](../../MATH_SPEC.md#14-output-format-reckonreportv1)).

**`toSnapshot(report): SnapshotRow`** extracts the daily snapshot row: progress bp, done/total points, planned bp,
corrected P50/P85 days and dates, raw P85, health level, primary forecast and calibration factor
([§14](../../MATH_SPEC.md#14-output-format-reckonreportv1)).

## Numbers and display ([§1](../../MATH_SPEC.md#1-numeric-representation-and-rounding))

**`Rational`** (and the shorthand **`R`**) is an immutable bigint rational, always reduced with a positive
denominator. It provides `add/sub/mul/div`, comparisons, `floor`, `ceil`, `roundHalfEven`, `toString()` → `"n/d"`, and
`Rational.from("19/20" | "0.95" | 3)`. Non-integer JS numbers are rejected because they are not exact.

**`percentDisplay(x)`** is the progress display rule. It floors to a whole percent, shows `<1%` for 0 < x < 1%, shows
100% only when x = 1, and also gives basis points `floor(10000 x)` ([§1.1](../../MATH_SPEC.md#11-display-rules)).

**`probabilityDisplay(count, n, down?)`** gives the chance of finishing by the target. It rounds to a whole percent, half to
even (`down`, used for trained dates: rounded down), clamps to 1..99 unless the count is 0 or every run, and uses `<1%` / `>99%` in those bands
([§1.1](../../MATH_SPEC.md#11-display-rules)).

**`fmt2(x)`**, **`fmt1(x)`** and **`roundHalfEven(x)`** round half to even to two decimals (SPI), one decimal
(throughput per week) and a whole number (scores, days ahead). **`daysText(n)`** renders "9 working days behind" or
"on plan" ([§1.1](../../MATH_SPEC.md#11-display-rules)).

**`medianHalfEven(values)`**, **`medianExact(values)`** and **`quantileType1(sorted, p)`** are the median rules of
[§3.2](../../MATH_SPEC.md#32-effective-points-and-median-imputation) and the type-1 quantile of
[§7.3](../../MATH_SPEC.md#73-quantiles-p50-p85-p95).

## Calendar ([§2.1](../../MATH_SPEC.md#21-working-day-calendar))

**`new Calendar({ working_weekdays, holidays })`** implements `between`, `index`, `add`, `dateOfIndex`, `prev` and
`lastN` on integer day numbers. Counting is O(log holidays) and is checked against day-by-day counting. **`dayNum`**
and **`isoDate`** convert between ISO dates and day numbers through `Date.UTC`, so there is no time-zone drift.
**`isoWeekday`** and **`isoWeek`** follow ISO 8601. **`addCalendarDays`** adds calendar (not working) days.

## PRNG ([§2.3](../../MATH_SPEC.md#23-seeded-prng-bit-identical-in-ts-and-python))

**`cyrb128(seed)`** and **`new Sfc32(seed)`** form the seeded generator shared bit-for-bit with Python: UTF-8 bytes
(**`utf8`**), cyrb128, then sfc32 with 12 warm-up outputs. `index(n) = floor(u32 · n / 2^32)`. **`mcSeed(projectId,
asOf)`** builds `"{project.id}|{as_of}|mc"`.

## Progress, plan and schedule

**`new Project(input)`** parses canonical input. It holds the work items, live subtasks, median imputation and resolved
settings (**`resolveSettings`**, **`DEFAULT_SETTINGS`**) ([§2.2](../../MATH_SPEC.md#22-canonical-project-input-reckonprojectv1),
[§3.1–3.2](../../MATH_SPEC.md#31-work-items)).

**`computeProgress(project)`** produces the progress section. **`progressEffort`**, **`progressMilestone`**,
**`progressCount`** and **`progressManual`** are the four methods: effort-weighted with subtask partial credit,
milestone-weighted with fallback to effort, task count, and the latest manual check-in
([§3.3](../../MATH_SPEC.md#33-methods)).

**`planCurve(project)`** builds the baseline planned-value curve: a task due-date step, then the milestone window, then
the project window, otherwise unplannable. It also reports descoped baseline tasks, BAC and planned duration
([§4.1](../../MATH_SPEC.md#41-planned-value-curve)).

**`computeSchedule(project, curve?)`** produces the schedule section: AT, EV, planned progress, classic SPI, earned
schedule, SPI(t) and days ahead or behind. **`earnedValue`**, **`actualTime`** and **`earnedSchedule`** are the parts.
ES is AT clamped into the interval where PV equals EV, with Lipke's formula as its upper end
([§4.2–4.3](../../MATH_SPEC.md#42-actual-time-ev-planned-progress)).

## Throughput, cycle time, scope

**`history(project)`** builds the throughput window (up to 60 working days) with daily completed points and items and
daily added scope. Completions on non-working days count on the previous working day. **`computeThroughput`** and
**`computeScope`** produce the throughput and scope-growth sections ([§5](../../MATH_SPEC.md#5-throughput),
[§8](../../MATH_SPEC.md#8-scope-growth)).

**`computeCycleTime(project, history)`** and **`cycleTimeDays(cal, started, completed)`** measure working days from the
first start to the latest completion, at least 1, with P50/P85 as type-1 quantiles ([§6](../../MATH_SPEC.md#6-cycle-time)).

## Forecasts ([§7](../../MATH_SPEC.md#7-forecasts))

**`computeForecast(project, history, schedule, remainingC, doneItems)`** computes all three forecasts and picks the
primary one: the first available of Monte Carlo, earned-value pace and EWMA. It returns `done` or `none` when they
apply ([§7.1](../../MATH_SPEC.md#71-which-forecast-is-shown)).

**`forecastMonteCarlo(...)`**, **`simulate(params)`**, **`correctDurations(raw, factor)`** and **`mcEligibility`** run
the integer-only throughput simulation, with the normative draw order, the conformal correction `ceil(f · raw)`,
P50/P85/P95, the chance by target and the histogram ([§7.2–7.6](../../MATH_SPEC.md#72-monte-carlo-on-throughput)).
`simulate` returns an `Int32Array`, with `BEYOND_HORIZON` (-1) for runs that did not finish.

**`forecastEvPace(project, schedule)`** gives Lipke's IEAC(t): `D = PD · AT / ES`
([§7.7](../../MATH_SPEC.md#77-earned-value-pace-forecast)). **`forecastEwma(project, history, remainingC)`** and
**`ewmaRate(xs, alpha)`** give the exact-rational EWMA fallback, labelled "rough estimate"
([§7.8](../../MATH_SPEC.md#78-ewma-velocity-fallback)).

**`calibration(input)`**, **`sampleForecasts`** and **`workspaceFactor`** produce the calibration display ("Our 85%
forecasts were right x% of the time across N past forecasts"). They keep one forecast per project per ISO week and
compute the workspace split-conformal factor ([§13](../../MATH_SPEC.md#13-calibration-display),
[§7.6](../../MATH_SPEC.md#76-calibration-conformal-correction)).

**Web Worker.** `@reckon/metrics/worker` installs a message handler when it loads inside a worker:
`new Worker(new URL("@reckon/metrics/worker", import.meta.url), { type: "module" })`, then post
`{ id, kind: "analyze", input }` or `{ id, kind: "simulate", params }`. **`handleWorkerRequest(req)`** is the same
handler as a pure function. Checked in Chromium with both classic and module workers; the output matches the 10,000-run
golden case.

## Health ([§9](../../MATH_SPEC.md#9-health-and-stale))

**`computeHealth(project, progress, schedule, forecast, stale)`** applies one signal, in order: the finish forecast against
the target, then SPI(t), then EWMA against the target. For the trained date **`classifyChance`** says on track at 7 chances in 10 or more by the
target and off track below an even chance (9.2); with prediction "classic" **`classifyOverrun`** compares the P85. That and **`classifySpiT`** use thresholds from the settings. **`computeStale`** and **`lastActivity`** set the stale flag after `stale_days` idle working days.

## Scoring ([§10–12](../../MATH_SPEC.md#10-effort-units-scoring-only))

**`effortUnits(project)`** returns centiunits per work item, calibrated so the project's median task is 3 units and
capped at 13. The basis is points, then size, then none ([§10.1–10.2](../../MATH_SPEC.md#101-raw-size)).
**`sizeClass(cu)`** maps units to XS–XL.

**`earnsNow(project, task, asOfAt)`** applies the 24-hour stay-done rule for re-opened and quick-closed items.
**`wasReopened`** reports whether a task was re-opened. **`effectiveDue(project, task, leadRoles)`** counts a due-date
move only when a lead makes it before the date passes. **`shareOf(units, assignees, person)`** splits units across
assignees ([§10.3–10.4](../../MATH_SPEC.md#103-stay-done-rule), [§11](../../MATH_SPEC.md#11-personal-score-phase-1-absolute-0-100)).

**`scorePerson(input)`** computes the personal score: delivery, reliability, estimate accuracy, quality and
collaboration, with weights renormalised over non-null components. It also returns the thin-data confidence and the
breakdown (counted tasks, late tasks with reasons, items waiting 24 h). **`collaborationScore`** and
**`weightedScore`** are the parts ([§11](../../MATH_SPEC.md#11-personal-score-phase-1-absolute-0-100)).

**`midRankPercentile(values, x)`** and **`band(p)`** compute the Hazen mid-rank percentile and its band.
**`leaderboard(input)`** produces the Phase 2 board: component percentiles, weighted score, standard competition rank,
eligibility (`min_tasks`) and visibility (`min_people`) ([§12](../../MATH_SPEC.md#12-phase-2-percentile-ranks-and-leaderboard)).

## Snapshot backfill ([§2.2](../../MATH_SPEC.md#22-canonical-project-input-reckonprojectv1))

**`projectAsOf(input, date, { baselines? })`** rebuilds the canonical input as of an earlier day so `analyzeProject`
can backfill a daily snapshot. **`replayTasks(tasks, events, date)`** rebuilds each task. **`baselineAsOf`** picks the
baseline in force on that day. The rules are:

- Status, estimate, due date and assignees are rebuilt by undoing later events, newest first.
- `started_*` is the first move into in progress up to that day.
- `completed_*` is the latest move into done up to that day, and is set only while the task is done.
- Tasks created later are dropped.

The full rules are in the header of `src/replay.ts`.
