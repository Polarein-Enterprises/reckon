# Reckon → Polarein Business Suite mapping

Brief §12: the Suite has no built-in project manager or time tracker; firms build trackers from blocks. This file shows how far Reckon can be rebuilt from Suite blocks, field by field, and where it needs Reckon's own code (`packages/metrics`, jobs).

**Source caveat.** The Suite PRD is not in this repo or the connected workspace. Section numbers (7.4 My day, 7.9 alert rules) and block names come from BRIEF §12. Formula syntax below is a neutral spreadsheet-style notation (`if`, `sum`, `prop("…")`, `today()`). The PRD owner must confirm it against the Suite's formula reference, along with the three capability assumptions marked **[A1]–[A3]**:
- **[A1]** Rollups can aggregate a formula field of the related rows, with `sum`, `count` and `median`.
- **[A2]** Formulas can read rollups on the same row and use `today()`.
- **[A3]** Alert rules (7.9) can trigger on "field changed to value" and on a date condition.

Effort is entered data (estimates, statuses, dates), never activity tracking. Nothing here watches keystrokes or time on task.

## 1. Tables

| Reckon table | Suite block | Notes |
|---|---|---|
| `projects` | **Projects** table, one row per project | |
| `milestones` | **Milestones** table, related to Projects | |
| `tasks` | **Tasks** table, related to Projects (and Milestones, parent Task) | Subtasks are a self-relation |
| `status_updates` | **Check-ins** table, related to Projects | |
| `project_baselines` | **Baselines** table (frozen copy) or locked "Baseline due" / "Baseline points" fields on Tasks | Suite has no snapshot versioning; see §6 |
| `share_links`, `comments`, `activity_log` | Suite's own sharing, comments and audit | Not rebuilt |
| `task_events`, `progress_snapshots`, scores | No clean mapping | §6 |

## 2. Projects table (project → row)

| Reckon field | Suite field type | Value / formula |
|---|---|---|
| `name` | Title | |
| `description` | Long text | |
| `owner_id` | Person | |
| `status` | Select: Planning, Active, Paused, Done, Cancelled | |
| `start_date`, `target_date` | Date | |
| `source` | Select: Manual, PRD, Notion | |
| `progress_method` | Select: Effort, Milestone, Task count, Manual | Drives the `Progress %` formula |
| `colour`, `icon` | Select / icon | |
| `archived_at` | Checkbox "Archived" + Date | |
| Tasks | Relation → Tasks | |
| `points_total` | Rollup(Tasks → `Effective points`, sum) **[A1]** | |
| `points_done` | Rollup(Tasks → `Earned points`, sum) | |
| `points_planned_today` | Rollup(Tasks → `Planned points today`, sum) | |
| `median_estimate` | Rollup(Tasks → `Estimate points`, median, ignoring empty) **[A1]** | If there is no median, use average and label it "average estimate" |
| `unestimated_count` | Rollup(Tasks → `Is unestimated`, sum) | UI shows "N tasks unestimated" |
| `task_count`, `done_count` | Rollup(Tasks, count) / Rollup(Tasks → `Is done`, sum) | |
| `manual_percent`, `manual_set_at` | Number, Date | Filled from the latest check-in |
| **`Progress %`** | Formula **[A2]** | see below |
| `Planned %` | Formula | `if(prop("points_total") = 0, 0, 100 * prop("points_planned_today") / prop("points_total"))` |
| `SPI` | Formula | `if(prop("points_planned_today") = 0, empty, prop("points_done") / prop("points_planned_today"))` |
| `Health` | Formula → text | see below |
| `Last activity` | Rollup(Tasks → last edited, max) | Feeds the stale flag |
| `Stale` | Formula | `dateBetween(today(), prop("Last activity"), "days") >= 5` |

**Progress % (effort-weighted, the default):**
```
if(prop("progress_method") = "Manual", prop("manual_percent"),
 if(prop("progress_method") = "Task count",
    if(prop("task_count") = 0, 0, 100 * prop("done_count") / prop("task_count")),
 if(prop("progress_method") = "Milestone",
    prop("Milestone-weighted %"),
    if(prop("points_total") = 0, 0, 100 * prop("points_done") / prop("points_total")))))
```
`Milestone-weighted %` = `sum(milestone.weight × milestone.progress) / sum(milestone.weight)`, done as two rollups over Milestones (`Weighted progress`, `weight`) and a division.

Rounding happens only at display (`round(x)` in the view's number format). The stored formula keeps full precision. This matches MATH_SPEC's "round at display time" rule. Floating-point drift in Suite formulas is a known gap: Reckon uses integer/decimal arithmetic, so results can differ in the last decimal. The golden tests are the reference.

**Health (SPI-only fallback):**
```
if(prop("SPI") = empty, "Not enough data",
 if(prop("SPI") >= 0.95, "On track",
  if(prop("SPI") >= 0.85, "At risk", "Off track")))
```
Reckon's real health also uses `P85 ≤ target` from Monte Carlo, which can't be expressed as a formula (§6). The Suite version must be labelled "Based on pace vs plan (SPI) only". Thresholds 0.95 and 0.85 live in a workspace-settings row, read via relation if the Suite allows it, otherwise hard-coded and documented.

## 3. Tasks table (tasks → related rows)

| Reckon field | Suite field | Value / formula |
|---|---|---|
| `title`, `description` | Title, Long text | |
| `status` | Select: To do, In progress, Blocked, Done (+ Cancelled) | Cancelled tasks are excluded from all rollups by formula |
| Project | Relation → Projects | |
| `milestone_id` | Relation → Milestones | |
| `parent_id` | Relation → Tasks (Parent) | Subtasks via the reverse relation |
| `assignees` | Person (multi) | |
| `estimate_points` | Number | |
| `size` | Select XS/S/M/L/XL | |
| `priority` | Select | |
| `start_date`, `due_date` | Date | |
| `started_at`, `completed_at` | Date (set by automation on status change if available, else manual) | |
| `blocked_reason` | Text | |
| `baseline_due`, `baseline_points` | Date, Number (locked after the baseline is frozen) | |
| `external_id`, `external_source` | Text | Notion page ID if synced |
| `Is done` | Formula | `if(prop("status") = "Done", 1, 0)` |
| `Is unestimated` | Formula | `if(empty(prop("estimate_points")), 1, 0)` |
| `Effective points` | Formula | `if(prop("status") = "Cancelled", 0, if(empty(prop("estimate_points")), prop("Project").prop("median_estimate"), prop("estimate_points")))` |
| `Subtask ratio` | Rollups over Subtasks: `done_count / count` | Empty when there are no subtasks |
| `Earned points` | Formula | `if(prop("Is done") = 1, prop("Effective points"), if(prop("status") = "In progress" and not empty(prop("Subtask ratio")), prop("Effective points") * prop("Subtask ratio"), 0))` (never a flat 50%) |
| `Planned points today` | Formula | `if(not empty(prop("baseline_due")) and prop("baseline_due") <= today(), prop("Effective points"), 0)` |
| `Overdue` | Formula | `prop("Is done") = 0 and not empty(prop("due_date")) and prop("due_date") < today()` |

Caveat: `Effective points` reads a rollup on the parent (the project median) that is itself computed from the same tasks. If the Suite forbids that cycle, store `median_estimate` as a number that a nightly automation refreshes.

Planned value when tasks have no dates (linear across milestone dates) needs per-milestone interpolation by date. Model it as a `Planned %` formula on Milestones: `clamp((today() - start) / (due - start), 0, 1) × weight`. Then roll it up. This holds if **[A2]** holds for date arithmetic.

## 4. Views and dashboard

| Reckon screen | Suite block |
|---|---|
| Task board | Board view of Tasks, grouped by Status, filtered to the project |
| Task list | Table view, grouped by Milestone, sorted by Blocked first, then due date |
| Timeline | Timeline view of Tasks (`start_date` → `due_date`); Milestones as a second timeline |
| Calendar | Calendar view of Tasks by `due_date`; Milestones by `due_date` |
| Dashboard (project cards) | **Linked-views page**: a gallery of Projects showing `Progress %` (progress-ring or bar property if the Suite has one), `Health`, `target_date`, Owner. Summary strip: number widgets for active count, `Health = At risk` count, due-this-week count, tasks done this week (Tasks filtered by `completed_at` within the last 7 days) |
| Project detail | Project row page with linked views: Milestones table, Tasks board, Check-ins list |
| Burn-up chart | Chart block over Snapshots, only if snapshots exist (§6). Otherwise not available |
| Contributors | Tasks grouped by Assignee with sum of `Earned points`, count of `Overdue` |

## 5. Automations

**7.9 alert rules** (health alerts, brief §11):
| Rule | Trigger | Action |
|---|---|---|
| Project went off track | Projects.`Health` changes to "Off track" **[A3]** | Notify Owner + project followers: "{Project} is now off track: moving at {SPI}× the planned pace." |
| Project at risk | `Health` changes to "At risk" | Notify Owner |
| Back on track | `Health` changes from Off track/At risk to "On track" | Notify Owner |
| Stale project | `Stale` becomes true | Notify Owner: "No updates on {Project} for 5 days." |
| Task overdue | Tasks.`Overdue` becomes true | Notify assignees |
| Blocked | Tasks.`status` changes to Blocked | Notify Project owner with `blocked_reason` |

Formula fields that depend on `today()` only change when they are re-evaluated. Confirm that 7.9 rules re-check date-driven formulas daily. If they don't, use a scheduled rule: "every weekday 09:00, for Projects where Health = Off track …".

**7.4 My day:**
Tasks where `assignees` contains Me, `status` ≠ Done/Cancelled, and any of: `due_date` ≤ today, `status` = In progress, `status` = Blocked. Sort: Blocked, then overdue, then due today, then in progress. Plus "Check-ins due": Projects where Owner = Me and the last check-in is older than N days.

## 6. What doesn't map cleanly

| Reckon feature | Why it doesn't fit Suite blocks | Options |
|---|---|---|
| **`task_events` history** (every status/assignee/estimate/date change with timestamps) | Suite blocks store current values. Throughput, cycle time, burn-up, scope-change steps and score reliability all need the event log. Row history/audit, if the Suite has it, is usually not queryable by formulas | (a) An automation appends a row to a **Task events** table on every change of status/estimate/due/assignee. (b) Run Reckon's service as a Suite app that owns this table. (a) works if automations can fire on any field change with old and new values. |
| **Daily `progress_snapshots`** | Needs a scheduled job writing one row per project per day | A scheduled automation copying `Progress %`, `points_done`, `points_total`, `Planned %` into a Snapshots table, if 7.9-style scheduled rules can create rows |
| **Monte Carlo forecast (P50/P85/P95, chance on time) and calibration** | Needs 5,000–10,000 seeded simulations over the throughput history. Not expressible as formulas | Call `packages/metrics` (pure TS, no I/O, built to be reused) from a Suite server extension or job, and write `Forecast P50/P85` and `Chance on time` back as fields. Without it, the Suite shows only SPI-based health and the EV forecast (`planned duration ÷ SPI`) as a formula, labelled "rough estimate" |
| **EWMA velocity fallback** | Needs the event history | Same as above |
| **Explainability ("How is this calculated?")** | Formulas show a value, not the contributing tasks with "as of" times | A linked view filtered to the contributing tasks gives part of it |
| **Scores** (Delivery, Reliability, Estimate accuracy, Quality, Collaboration; effort normalisation to median = 3 units; 24 h re-open rule) | Needs event history, per-period windows, per-project calibration and caps. Too much for formulas, and gameable if built from editable fields | `packages/metrics` scoring as a service. Needs a PRD decision first (below) |
| **Notion two-way sync, PRD import with AI** | Integrations, not blocks | Out of scope for the Suite mapping |
| **Share links with field hiding, password and expiry** | Depends on the Suite's sharing model | Use Suite sharing if it supports per-field hiding; otherwise not available |

## 7. Open decision for the PRD owners

**Scores and the leaderboard are not in the Suite PRD.** Before anything is built in the Suite:
1. Should per-person scores exist in the Suite at all? They need an event log (§6) and carry Goodhart and employee-data risks (DECISIONS: personal breakdown visible by default; India's DPDP Act).
2. If yes: Phase 1 only (own score, no leaderboard), or Phase 2 (founder view and monthly percentile leaderboard)?
3. Retention period for per-person score data, and who may see someone else's breakdown.
4. Whether the Suite adds a generic **field-change event log** and **scheduled jobs**. Both unlock burn-up, forecasts and scores without custom code.

Until they decide, the Suite mapping covers projects, tasks, progress, SPI health, views, My day and alerts only.
