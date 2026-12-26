# Round 5: tested on Polarein's own task lists, and two fixes to task duration (25 Dec 2026)

Spec 1.7.0 (MATH_SPEC.md 27.2.4). Scripts in `ml/r5/`, results in `ml/out/r5/`. Real data throughout: public Jira
(CC BY 4.0) and Polarein's own Notion task databases. Nothing synthetic.

## 1. Polarein's Notion data

9 task databases in Polarein's standard format (Task, Status, Owner, Priority, Planned Start, Planned End, Actual
Completion, ...), read through the Notion connector: 529 tasks, 318 with an Actual Completion date. The raw rows stay in
`data/notion/` (git-ignored; client names and owners are not written anywhere in the repo).

Mapping to Reckon's input (`31_notion.py`): Done with a completion date → done; In Progress / In Review / Blocked as is;
Not Started → todo; Cancelled dropped. Notion has no actual start date, so start = Planned Start when it is set and not
after completion, otherwise the earlier of creation and completion. Planned End → due date. Each database is a project;
all 9 together are the workspace. Calendar Monday-Saturday.

What the data looks like: **89% of finished tasks took one working day** (start = finish). Many rows were entered after
the work (created after their completion date), and even rows with a real Planned Start finish that day (99% of 104).
So the labels mostly say "this team logs tasks that close in a day"; they are real, but weak for anything longer.

## 2. Replay on Notion with the shipped model (1.6.1)

Each finished task forecast on its start day from what Reckon would have known that morning (309 tasks, 48 start days).

| Task duration P50 (working days, [start, finish]) | Mean abs. error | P50 exact | P85 covers |
|---|---|---|---|
| Size-class sample (19.2, Reckon before 1.6) | **0.24** (302 with a sample) | 89% | 89% |
| Learned model 1.6.1 | 2.10 | 3% | 100% |

The learned model never says less than 2 days (it was fitted on Jira's `[start, finish)` count and adds 1), and its
inputs cannot tell it that this team closes tasks the same day. Its P85 averaged 16 days against a typical actual of 1.

Finish date (16 replay origins across the 4 databases with 15+ completions; the tasks finished later are the remaining
work): learned correction P85 pinball 8.3 vs 20.3 for Monte Carlo × 9/8, P85 coverage 75% vs 38%, P50 error 20.9 vs 28.6
days. Small sample, same direction as Jira; no change made.

## 3. What was tried (pre-registered rules in each script's docstring)

| Try | Jira test | Result | Shipped |
|---|---|---|---|
| Residual adaptation, weight n/(n+k) (`30_adapt.py`) | 2021 H1 unseen | MAE 15.73 vs 15.64, CI [−0.13, +0.40] | no |
| Refit on the engine's `[start, finish]` count (`32_label.py`) | 2021 H1 unseen | MAE 15.77 vs 15.84, CI [−0.16, +0.01]; P50 coverage 0.49 vs 0.53 | not then (CI not below 0); see `36` |
| Refit + variance-aware adaptation (`33_combined.py`) | 2021 H1 unseen | MAE 15.90 vs 15.84, CI [−0.19, +0.42] | no |
| Track-record switch, any lower error (`34_switch.py`) | 2021 Q3 unseen | MAE 13.09 vs 12.87, CI [−0.10, +0.55]; Notion 0.71 vs 2.10 | no (Jira margin +0.25 broken) |
| **Track-record switch, clear evidence (`35_switch_margin.py`)** | **2021 Q3 seen (untouched)** | **MAE 9.22 vs 9.21, CI [−0.16, +0.19]; Notion 0.92 vs 2.10, CI [−1.47, −0.89]** | **yes** |
| **`[start, finish]` refit, confirmatory (`36_label_confirm.py`)** | **2021 Q3 all workspaces (never scored with the refit)** | **MAE 9.71 vs 9.86, CI [−0.20, −0.09]; P85 coverage 0.884 vs 0.890** | **yes** |

The Jira test windows: 2021 H1 had already been scored in round 4, so it was not untouched for the first three tries
(said in each script). 2021 Q3 had never been scored; the unseen workspaces of Q3 were used by `34_switch.py`, so the
final rule was judged on the Q3 workspaces that were fitted (7,076 finished tasks, 125 workspaces), with the unseen ones
as a check (12.90 vs 12.87, CI [0.00, +0.06]).

## 4a. What shipped: the duration model refitted on the chart's day count (27.2.2)

Jira's label counted working days in [start, finish) (a task closed the day it started and one closed the next day
both counted 1); the engine added 1 to convert, so its P50 and P85 were never below 2 days. Refitted on working days
in [start, finish] (same day = 1) with the same inputs and settings, P85 offset re-chosen on 2020 (0.57), no "+ 1".

| 2021 Q3 (pre-registered, `36_label_confirm.py`) | 1.6.1 | Refit | CI of MAE difference |
|---|---|---|---|
| All workspaces (8,590 finished, 151) | 9.86 | **9.71** | −0.20 to −0.09 |
| Fitted workspaces (7,076, 125) | 9.21 | 9.05 | −0.22 to −0.09 |
| Unfitted workspaces (1,514, 26) | 12.87 | 12.80 | −0.18 to +0.02 |
| P50 within 1 day (all) | 15% | 22% | |
| P50 / P85 coverage (all, open counted half) | 0.56 / 0.890 | 0.52 / 0.884 | |

Production refit on every workspace: 1,406 trees (early stopping; 617 before), `models.json` now written compact
(1.2 MB, 0.4 MB gzipped). The finish-date model is byte-for-byte unchanged.

## 4b. What shipped: the track-record switch (27.2.4)

On the workspace's latest 20 finished tasks, Reckon compares the learned P50 and the size-class P50, each as it stood on
the task's start day, with what happened. If at least 10 were checked and the size-class sample's total error is at most
half the learned model's, the ageing chart uses the sample (source "project" or "workspace"); otherwise the learned model.
`ageingWip` returns the comparison as `track_record`.

| | Jira 2021 Q3, fitted workspaces | Notion (Polarein) |
|---|---|---|
| Learned 1.6.1, P50 mean abs. error | 9.21 | 2.10 |
| With the switch | 9.22 (CI of diff. −0.16 to +0.19) | **0.92** (−1.47 to −0.89) |
| Switch fired | 2.4% of tasks | 78% (from 7 Oct, once 10 tasks had finished) |
| P85 coverage | 0.890 vs 0.891 | 0.92 vs 1.00 |

Numbers above are with the 1.6.1 model underneath (how the rule was tested). With the refit underneath (a check of
the combination, `37_final_check.py`; both parts were decided on these windows):

| | Jira 2021 Q3, all workspaces | Notion (Polarein) |
|---|---|---|
| 1.6.1 | 9.86 | 2.10 |
| Refit alone | 9.71 | 1.38 |
| **1.7.0 (refit + switch)** | **9.74** (CI −0.27 to +0.04 vs 1.6.1) | **0.76** |
| Switch fired | 1.4% | most tasks after the first 10 finished |
| P85 coverage | 0.882 | 0.95 |

Engine: Python reference and TypeScript identical (goldens `learned_ageing_track_record`, `_kept`; random cross-check
600 projects, 45 of them switched, deep-equal after the refit); 20,000-task ageing well under the 5 s test limit.

## 5. Limits, honestly

- Notion labels are weak: no real start date; most rows logged after the work. The 0.92 mostly measures "same-day tasks
  are forecast as same-day"; it says nothing about multi-day work at Polarein.
- 309 Notion tasks, one company, 2.5 months. The CI resamples start days, not companies.
- The P85 of a switched workspace is its own sample's 85th percentile: for Polarein that is often 1 day, so any task open
  2 days is flagged as ageing. That is what the history says, but it will feel strict.
- To get better Polarein numbers, Notion needs an "Actual Start" date (or status-change history) on tasks.
