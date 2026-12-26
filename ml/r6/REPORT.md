# Round 6: every Notion teamspace, inferred start dates, trained on Polarein's own tasks (25 Dec 2026)

All numbers here come from REAL Polarein data. Nothing was written to Notion. Raw rows are kept in `data/notion/v2/`, which git ignores. Only aggregates are in `ml/out/r6/`, and no table, client or person names appear there.

## 1. What was read

We searched every teamspace we can reach (eight, client and internal). CRM is not open to us. We also checked the pages outside teamspaces.

Ten task tables have task rows:
- 9 tables in the standard Performance OS format;
- the PBS operations log, which has one Date per item, a Module, Commits and no owner.

We also read two supporting tables:
- People & Roles, for each owner's role;
- the Team activity log, which has one row per task per work day but covers only 16–24 Dec.

Three delivery hubs cannot be opened with our access.

| | Rows |
|---|---|
| Rows in total | 789 (525 task rows + 264 PBS) |
| Finished, with a date | 565 |
| Open and started | 63 |

The factors you asked for, checked against every row:
- **Role** is present: Owner maps to People & Roles. Role and level are features. No role has 5 people, so no figure per role is given anywhere.
- **Rating** is not present. Client acceptance (CA 1–5) is empty on all 525 rows.
- **Rework** is not present. Rework (#) and Rework Confirmed are empty on all rows.
- **KPI link** is empty on all rows.
- **Complexity** has no field. These proxies are used: title words, description length, UAT length, blocker note, priority, delivery phase, origin, and planned working days to the due date.
- **Contribution**: Reckon's contribution units (D·Q·C·share) need size, rubric levels, reopens, bugs, review rounds and lines. None of these is in Notion. Contribution enters the model as the owner's open-task load (WIP) and the owner's and project's past pace. A performance score cannot be computed honestly from this data.
- **Comments / Evidence** is written after delivery, so it is left out to avoid leakage.

## 2. Start dates (inferred: `ml/r6/41_infer_start.py`)

Each finished task takes the first rule that applies:

| Rule | Start | Tier | Tasks |
|---|---|---|---|
| Planned Start on or before completion | Planned Start | A | 104 |
| Row created on or before completion (logged live) | Creation day (later of that and first activity-log day) | A | 114 |
| Row entered after the work was done (backfill) | Completion day (same day; for Git rows this is what the commit says) | B | 347 |

- Tier A has real start evidence. Tier B is imputed.
- Open tasks start at Planned Start, else at the later of creation and first activity.

## 3. Task duration: walk-forward test (`ml/r6/42_train_eval.py`)

How the test works:
- For every start day, each model is refitted on the tasks finished before that day.
- Test tasks are those that started from 1 Nov onward.
- The label is working days in [start, finish], Mon–Sat, with the same day counted as 1.

Tier A results, 88 test tasks (the honest ones). 89% of them took 1 day.

| Method | P50 MAE | Exact | P85 coverage | Mean P85 |
|---|---|---|---|---|
| notion_gbm (trained on Polarein, LightGBM quantile) | **0.125** | 0.875 | 0.94 | 1.6 |
| engine size-class sample (factor) | 0.136 | 0.886 | 0.89 | 1.2 |
| naive "1 day" | 0.136 | 0.886 | 0.90 | 1.3 |
| notion_ridge | 0.170 | 0.830 | 1.00 | 1.95 |
| owner history (shrunk) | 0.170 | 0.830 | 0.93 | 1.53 |
| notion_stack (ridge + Jira model as a feature) | 0.182 | 0.818 | 1.00 | 1.95 |
| engine 1.7.0 (as shipped) | 0.511 | 0.614 | 0.91 | 5.1 |
| engine learned model alone | 1.432 | 0.023 | 1.00 | 14.9 |

- notion_gbm vs engine 1.7.0: −0.386 working days, 95% CI [−0.53, −0.25].
- notion_gbm vs naive "1 day": −0.011, CI [−0.07, +0.03]. That is a tie.
- On all test tasks including the imputed ones (417), every model except the engine is at 0.03–0.04. The engine 1.7.0 is at 0.11.
- On the 10 tier-A tasks that took more than one day:
  - notion_ridge / notion_stack: MAE 0.8, coverage 1.0.
  - engine 1.7.0: MAE 1.1, coverage 0.2.
  - naive: MAE 1.2.
  - notion_ridge beats naive by 0.4 days, CI [−0.7, −0.1]. With only 10 tasks this is a hint, not proof.

Where the engine loses:
- All of its excess error is from one day, 2 Nov. That day 27 tasks started (21 in one table).
- The track-record switch was not on yet. The latest 20 finished tasks then included several 2–4 day items, so the history's error was not at most half the model's.
- From then on the switch is on and the engine gives 1 day, as the other methods do.

What the trained model learned (ridge, last fit, 532 tasks):
- Planned working days to the due date is the strongest signal: +0.20 per log-day.
- Having a due date at all: −0.14.
- Role adds a little.
- Priority, title length and description length add almost nothing.
- The Jira-trained model's centre gets weight 0.00. Jira knowledge adds nothing for Polarein's tasks.

**Ship decision: nothing shipped to the engine.**
- The pre-registered rule passes on paper: it beats engine 1.7.0 with the CI below 0, coverage 0.94, n = 88, and its point estimate beats naive.
- But the margin over "1 day" is one task in 88, with a CI across 0.
- The engine already reaches the same accuracy through its own path (size-class sample / track-record switch) once a team has 10 checked tasks.
- Changing the switch to fix one day's batch would be fitting to that batch.

Keep the Polarein-trained model as a candidate. Retest it once there are about 50 multi-day tasks with real starts.

## 4. Project finish date (`ml/r6/43_finish.py`)

Replay on 5 tables with ≥ 15 completions (18 forecast origins):

| Method | P85 pinball | P85 coverage | P50 MAE (working days) |
|---|---|---|---|
| Learned correction (shipped) | **7.8** | 0.78 | 20.0 |
| Monte Carlo × 9/8 | 18.2 | 0.44 | 26.3 |

This is the same picture as round 5. The shipped finish-date model is the right default for Polarein.

## 5. What would make the next round useful

- **Planned Start on every task when it is assigned.** It is the biggest gap. Today 56% of finished tasks were entered after the work was done.
- **Rework (#) and CA (1–5) filled in.** This turns on the quality and client-feedback parts of the score.
- **Planned End on every task.** Planned days to due is the strongest predictor found.
