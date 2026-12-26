# Round 7: a model that keeps working when variables are missing (25 Dec 2026)

Brief from the owner: train on at least 40 variables. When only 10 or 5 are known, the model must still work, with
the result normalised for how much is known. In real use an AI will fill the variables from messy tools; for this
round Claude played that AI on Polarein's Notion (read-only).

Everything below uses REAL labels. There is no synthetic data in this round. The score unit tests in
`ml/score/test_missing.py` use a few hand-made rows, but they only test the arithmetic.

## 1. What was built

| Piece | File | What it does |
|---|---|---|
| 46 variables | `ml/r7/50_features.py` | The 35 round-1 variables (calendar year dropped) plus 11 new ones, all known on the start day. The new ones are: assignee and team pace on this issue type, team pace at this priority, assignee pace over the last 60 days, tenure, days since last finish, team size, project WIP, fix version set, and month (sin/cos). |
| Masked training | `ml/r7/51_train_eval.py` | One LightGBM model (L1, log days). Every training row appears twice: once whole, and once with variables hidden. The hidden copies use four patterns: 50% random keep-k with k from 3 to 46, 10% Notion+AI pattern, 10% engine-18 pattern, 30% none hidden. The model learns where to send a missing value instead of reading it as 0. |
| Normalisation | same | The conformal P50/P85 shifts are fitted per availability bucket (≥30, 15–29, 8–14, ≤7 known variables) on a masked calibration slice. With fewer variables, P85 moves out: the ln shift grows from +1.06 to +1.66, roughly 2.9× to 5.2× the centre. |
| Service ("the app") | `ml/r7/predict.py` | Accepts any subset of the 46 variables. Returns P50/P85 in working days, `n_used`, `coverage` (= used / 46), `confidence` (high / medium / low / very low), names it ignored, and names still missing. |
| AI step | `ml/r7/ai_fill.py` | The input schema: all 46 fields with units and who fills each (source, AI or app), plus the production LLM prompt. Claude read all 801 Notion task titles and wrote its reading down as ordered rules, so the reading can be re-run and checked. Result: issue type (bug 62, story 106, improvement 55, task 207, epic 7, other 128 over the 565 finished rows). Priority maps P0..P3 → 5..2. Acceptance comes from the UAT field. A field the source cannot support is left out, not guessed. |
| Notion test | `ml/r7/53_notion_test.py` | Runs the Jira-trained model on Notion with the AI-filled fields and compares it with round 6's rows. |
| Score: missing ≠ zero | `math-ref/score.py`, `packages/metrics/src/score.ts`, MATH_SPEC 11.2 (spec 1.8.0) | Collaboration is null when there is no source, and the other components renormalise. A `coverage` field is added, and confidence is low when coverage is below ½. In `ml/score/score.py` the NaN handling is fixed: denominators count only tasks that have the signal, and an unrated factor is neutral. |

## 2. Pre-registered test on Jira (REAL labels, `ml/out/r7/r7_eval.json`)

The rules were written in `ml/r7/PREREG.md` before scoring. The test set is 6,502 tasks started 1 Oct – 30 Nov 2021,
of which 5,351 had finished by 5 Jan 2022. No earlier round had scored this window. The model was fitted on tasks
started before 2021, with 151,200 rows. P85 coverage counts open tasks that are already older than P85 as misses.

P50 MAE (working days) and P85 coverage. The 20, 10 and 5 rows are means over 5 random subsets each:

| Variables known | Trained on all 46 only | **Masked (new)** | Separate model per subset | Team median |
|---|---|---|---|---|
| 46 | 6.60 / 0.81 | **6.44 / 0.81** | 6.57 / 0.81 | 7.30 / 0.79 |
| 33 (Notion + AI fields) | 6.93 / 0.81 | **6.53 / 0.80** | 6.77 / 0.80 | 7.30 / 0.79 |
| 20 | 9.65 / 0.77 | **6.50 / 0.81** | 7.18 / 0.82 | 6.69 / 0.79 |
| 18 (today's engine inputs) | 21.19 / 0.95 | **6.51 / 0.81** | 7.06 / 0.80 | 7.30 / 0.79 |
| 10 | 6.26 / 0.64 | **6.35 / 0.82** | 7.57 / 0.81 | 6.28 / 0.79 |
| 5 | 7.05 / 0.75 | **6.39 / 0.85** | 7.43 / 0.80 | 6.28 / 0.79 |

What this shows:
- The masked model's error is flat, between 6.35 and 6.53 days, from 46 variables down to 5. Its worst subset is
  6.69.
- The plain model collapses on some subsets: 21.2 days with the engine's 18 inputs, and 22.7 on one 20-subset. Its
  P85 coverage swings from 0.53 to 0.96.
- The masked model also beats a separate model trained on each subset (R2 passed). One model for every pattern
  generalises better than many small ones.
- With all 46 known, masked is not worse than plain: 6.44 vs 6.60 (R4 passed).

Rules (pre-registered):

| Rule | Result |
|---|---|
| R1 masked beats plain at k = 10 and 5 (CI upper < 0) | **Failed at k = 10**: +0.09 days, CI [−0.08, +0.25], a tie. Passed at k = 5: −0.66, CI [−0.85, −0.43]. |
| R2 within 3% of the per-subset models | Passed (better at every k). |
| R3 P85 coverage 0.85 ± 0.03 everywhere | **Failed**: 0.80–0.85. The per-subset models (0.80–0.82) and plain at 46 (0.81) miss it too, so this is the calibration slice's fault, not the masking's (see 3). |
| R4 no loss with all 46 known | Passed (−0.16 days). |
| R5 beats the team median at every k | **Failed at k = 10 and 5**: a constant median scores 6.28, masked 6.35 / 6.39. In working days, MAE barely separates models on this window (a constant median and the full model differ by 0.16 days). |

So by its own rules the masked model is **not declared the new default**. It is still clearly the safest model to
put behind an AI that fills an unknown subset. It never collapses, its coverage stays in a 0.80–0.85 band, and it is
never meaningfully worse than any alternative.

## 3. Post-hoc check: calibration (labelled post-hoc, `ml/out/r7/r7_eval_posthoc.json`)

Every model, including the per-subset models, covered about 0.80 instead of 0.85. The pre-registered calibration
slice kept only tasks that had finished by 1 Oct 2021, which favours short tasks. Adding back the slice's open tasks
(a miss when their age already exceeds P85) gives coverage of 0.88–0.95 and P50 0.3–0.5 days worse. The two
calibrations bracket the target. The shipped service keeps the pre-registered shifts. A coverage of 0.80–0.85 is what
was measured, and the gap closes only with a calibration slice that has the same follow-up as live use.

## 4. Polarein Notion with the AI step (REAL data, small, `ml/out/r7/r7_notion.json`)

The model has never seen a Notion task. Claude filled 29–34 of the 46 fields per task (mean 31). Test set: tier-A
tasks (real start evidence) started on or after 1 Nov 2026, n = 88. 89% of them took 1 day.

| Method | P50 MAE | P85 coverage | vs engine 1.7.0 (95% CI) |
|---|---|---|---|
| ai_all: Jira shifts, raw transfer | 1.57 | 1.00 | +1.06 [+0.56, +1.66] worse |
| ai_all_team: shifts re-fitted on the company's past tasks | 0.53 | 0.99 | +0.02 [−0.26, +0.34] tie |
| ai_text_team: only the 11 fields the AI reads from the text | **0.136** | 0.98 | −0.38 [−0.53, −0.23] better |
| ai_5_team: 5 fields | **0.136** | 0.98 | −0.38 [−0.53, −0.23] better |
| engine 1.7.0 (round 6) | 0.511 | 0.91 | — |
| naive "1 day" (round 6) | 0.136 | 0.90 | −0.38 |
| notion_gbm (round 6) | 0.125 | 0.94 | −0.39 |

- The raw Jira scale does not fit Polarein. A Jira task's median is 5 days; a Polarein task's is 1.
- Normalising to the team (shifts re-fitted each day on the company's earlier finished tasks) is what makes it work.
  With 5 or 11 fields it ties the best simple rule, beats the shipped engine on these 88 tasks, and keeps P85 coverage
  at 0.98.
- More fields made it worse here (33 fields: 0.53). The Jira-learned effects of the history and WIP fields do not
  carry over to a team whose tasks are almost all 1 day; round 6's ridge also gave the Jira centre weight 0. On
  Polarein the gain comes from the team calibration, not from more variables.
- On the 10 multi-day tier-A tasks, ai_text_team gets MAE 1.2 with coverage 0.8, against the engine's 1.1 with 0.2.
- n = 88 and most tasks take 1 day, so this is reported, not used to decide.

## 5. What ships and what does not (state after 7a; sections 6-9 supersede the duration part)

- **Shipped to the engine (spec 1.8.0)**: score 11.2. Missing collaboration is null, not 0. The `coverage` field is
  added, and confidence is low below half coverage.
  - Both engines are changed. Goldens were regenerated: 210 cases, 3 new. Crosscheck: 8,599 cases deep-equal. vitest
    325 passed. selfcheck passed.
  - Live scores do not move, because the app always sends the collaboration counts. A workspace can now send
    `available: false`.
- **Not shipped to the engine**: the masked duration model. The pre-registered rules R1 (k = 10), R3 and R5 failed.
  It lives as a research service (`ml/r7/predict.py`, model in `ml/out/r7/model/`) for the AI-fed pipeline. Before
  it replaces 27.2, three things are needed:
  1. A calibration slice with live-like follow-up.
  2. A TS port of the NaN routes (the tree walk already supports missing type 2, `learned/index.ts`).
  3. A fresh window to confirm.
- **Not done**: wiring `available: false` in the app (it needs a workspace-level "has any review / blocker / check-in
  source" flag), and the board-side (contribution.ts) collaboration null.

# Rounds 7b and 7c: calibration fix and engine port (25 Dec 2026)

REAL labels (Public Jira Dataset) unless a line says otherwise. **No untouched Jira window was left.** W1 (started
2021-01-01..02-28) and W2 (2021-04-01..05-31) had been scored for older models; W3 (2021-10-01..11-30) motivated the fix and decides
nothing. "Unseen" = workspaces never in the tree fit: 864 tasks (803 finished, 26 workspaces) in W1, 861 (782, 25) in W2,
1,073 (842, 26) in W3. MAE is on finished tasks, in working days; coverage is a Kaplan-Meier estimate over all tasks. CIs are 90%,
resampling workspaces.

## 6. Round 7b: the calibration is fixed, the accuracy rules failed (`ml/out/r7/r7b_calibration.json`)

The shifts are now Kaplan-Meier quantiles on unseen workspaces, with open tasks censored at their age.

| Rule | Result |
|---|---|
| S1 P85 coverage near 0.85 on W1 and W2 | **Passed.** engine25 0.881 / 0.826, engine_ai 0.865 / 0.810, k10 mean 0.870 / 0.800, k5 mean 0.871 / 0.807. The engine_ai and k10 W2 values sit on the edge of the band. |
| S2 engine25 no worse than 1.7.0 by more than 1% (0.16 days) | **Failed.** 17.08 vs 16.26, CI −0.05 to +2.09 |
| S3 engine_ai, same rule | **Failed.** 16.55 vs 16.26, CI −0.45 to +1.29 |

Decision as pre-registered: do not ship as a replacement for 1.7.0. (All 46 known: 16.15, CI −0.59 to +0.43, a tie.)

## 7. Round 7c: 1.7.0 when variables are missing, and why engine25 is worse (`ml/out/r7/r7c_partial.json`)

W1 + W2 pooled, unseen, 1,585 finished tasks. Rule P1 was written before scoring, on windows already seen.

| Known | Masked MAE | 1.7.0 MAE | CI of the difference | Allowed | Masked P85 cover W1 / W2 | 1.7.0 P85 cover W1 / W2 |
|---|---|---|---|---|---|---|
| 10 (mean of 5 subsets) | 16.74 | 16.84 | −0.47 to +0.31 | +0.17 | 0.870 / 0.800 | 0.769 / 0.724 |
| 5 (mean of 5 subsets) | 16.67 | 18.59 | −2.55 to −1.13 | +0.19 | 0.871 / 0.807 | 0.829 / 0.785 |
| engine inputs without title, assignee, created | 16.59 | 16.44 | −0.04 to +0.39 | diagnostic | 0.865 / 0.827 | 0.846 / 0.813 |
| the 18 engine inputs | 16.39 | 16.26 | −0.10 to +0.40 | diagnostic | 0.870 / 0.814 | 0.842 / 0.808 |

- **P1 failed**: it needed both k10 and k5, and k10 is a tie whose upper end is too high. So the function that forecasts from a
  partial set is not exported, and supplying AI inputs does not switch the model on.
- The masked model's real advantage is calibration: with 10 variables 1.7.0's P85 covers 0.72-0.77. P1 did not include
  coverage, which was an oversight in the rule. It is not rewritten after the fact.
- The sparsest task the app can hold does not need the masked model. 1.7.0 is fine there.
- **Kaplan-Meier shifts on 1.7.0 do not help**: MAE 16.76 vs 16.26 (CI +0.05 to +1.09), P85 coverage 0.871 / 0.800 against 0.842 / 0.808.
- **Why engine25 loses on W1: `team_people`.** Alone it takes engine18 from 15.25 to 16.32; without it engine25 falls from 16.66 to
  15.42. One workspace (140 of 803 tasks) carries 818 of the 1,132 extra error days. On W2 the same variable is neutral (17.52 with,
  17.45 without); on W3 it hurts again (8.79 with, 8.23 without). It was **not** dropped: that choice would be made on the test
  windows. It is the first thing to test on new data.

## 8. The port (spec 1.9.0, MATH_SPEC 27.2.5)

- Fit: `ml/r7/57_production.py`, 7b recipe at the dump date. 173,495 tasks in the trees, shifts from 4,508 tasks in 31 held-out
  workspaces (15% open). 800 trees, 0.95 MB of JSON. The exported walk equals LightGBM within 2.6e-11 on 3,000 rows.
- **One change to the recipe.** Fitted on raw doubles, LightGBM split between values that differ only in the last bits, and the engines'
  rounding then moved 1,035 of 3,000 check rows by up to 0.43 in ln(days). The production fit rounds the inputs before training, so
  the engine sees exactly what the model was trained on. Re-scored on W1 / W2 (`ml/out/r7/r7c_parity.json`), engine_ai goes from
  15.97 / 17.15 to 16.25 / 17.28 (pooled 16.76) and full from 15.41 / 16.92 to 15.80 / 17.11; engine25, k10 and k5 move by at most
  0.1. Its engine_ai P85 coverage on W2 is **0.808, just outside the S1 band** (0.81). So the S1 pass is for the 7b research
  model; the served one misses it by 0.002. Both facts support leaving it off.
- Off by default. `settings.mc.duration_model = "masked"` turns it on, and then only for tasks whose `ai_inputs` fill a variable the engine
  lacks. The setting was chosen after P1 failed, to deliver the port the owner asked for without changing any number.
- The 7 extra variables were checked against the training columns on 342 comparable Jira tasks (`ml/r7/58_engine_check.py`): 5 are equal
  everywhere, ws_wip on 98% and person_recent_pace on 94%. In training, a person's history spans workspaces and
  events are ordered by the minute; the engine sees one workspace and whole days. 1.7.0 has the same gap.
- Browser: before this work, the PRD import page already sent `models.json` (1.16 MB) to the browser, through two helpers that imported the
  package index. They now import `@reckon/metrics/rational` and `/calendar`. In a production build neither model file reaches the browser,
  and the static files are 2.3 MB (4.4 MB with the port and without this fix).

## 9. The ported engine on the company's Notion (REAL, small, reported only; `ml/out/r7/r7c_engine_check.json`)

Starts are inferred (round 6). The AI fields come from today's text, not the text on the start day.

| | Tier A (n = 88) P50 MAE / P85 cover | All (n = 417) |
|---|---|---|
| default engine | 0.511 / 0.909 | 0.110 / 0.981 |
| masked model on, AI-filled | 0.693 / 0.909 | 0.151 / 0.981 |
| default, track-record switch disabled | 1.432 / 1.00 | 1.873 / 1.00 |
| masked, track-record switch disabled | 1.943 / 1.00 | 1.547 / 1.00 |

With the masked model on, tier A is worse by 0.18 days (95% CI 0.08 to 0.30). 390 of the 417 answers come from the team's own sample
either way; the masked model answered the other 27.

## 10. What is needed before it can be the default

New labels: a Jira export after January 2022, or enough of the company's own multi-day tasks. Then one pre-registered test with coverage
in the rule, and `team_people` dropped or capped as a named variant.

## 11. Round 7d: the AI step in the app (25 Dec 2026)

The app now records the start-day inputs of every task that starts (ARCHITECTURE.md, "Start-day inputs"). The masked model stays off.
Each `task_start_inputs` row holds what the test in section 10 needs: start day, capture time, inputs, who read the type (AI or not), prompt and
rule version, and the standard and masked P50 / P85 for the start day. The outcome is the task's own completion date.

**The title rules are not good enough to fill the type** (REAL labels, `ml/out/r7/r7d_issue_type_rules.json`; bar in PREREG.md, written before the
score was read). The parquet files hold no titles, but the raw dump does, so the titles were streamed from it for 39,999 random training tasks.

| "New Feature" counted as story | Rules | Always "bug" |
|---|---|---|
| Right, on the 57% of titles the rules answer | 32.4% | 44.8% |
| Right, on all tasks | 18.6% | 52.1% |

Measured again on 26 Dec 2026 after phrases that quoted one or two real task titles were taken out of the rules: the same to one decimal.
The rule needed 5 points more than the baseline and got 12 fewer. So without AI the app leaves the type out.
**This also weakens section 9 and round 7a on Notion:** the type fields there came from these rules. They were written from those titles, so they fit
them better than Jira, but nobody checked them against filed types. The live prompt has not been scored at all (no API key here).

**Definition fixed.** `ai_fill.py` described `has_reviewer` as "a reviewer is named"; the training column is "the project's workflow uses a review
status". The descriptions now say so, and the app uses the training meaning. No model or result changes.

**What a later test must watch.** Rows without a type or with AI off have fewer known variables. The engine reads the current title for
`title_len`; the shadow log uses the start-day title. The shadow is computed when the job runs, normally soon after the start.
A test on tasks that finished first favours short ones: open tasks must be counted as censored.

## 12. Round 8: trained models behind every prediction (26 Dec 2026, spec 2.0.0)

Rules: PREREG.md, round 8, each written before its score. REAL Jira labels. **Not fresh data:** no untouched window is left; "unseen" means workspaces never in the fit.
CIs are 90%, resampling workspaces. Files: `ml/out/r7/r8_*.json`; scripts `60` to `65`.

| Rule | Result | Decision |
|---|---|---|
| 8.1 blend of the two duration models, engine inputs | 16.45 against 16.26 days (CI −0.18 to +0.70) | failed: 18-input model alone |
| 8.1 the same with AI inputs | 16.29 against 16.26 (−0.30 to +0.44), P85 coverage 0.869 / 0.804 (bar 0.81) | failed, a tie; used by the owner's decision |
| 8.1 fewer inputs known | 10 known: masked 16.74, 18-input 16.84; 5 known: 16.67 against 18.59 | masked alone where few are known (`partialDuration`) |
| 8.2 chance within 5 or 20 working days (first called "by the due date") | Brier 0.1260 against 0.1384 (−0.0194 to −0.0068), 16,600 rows | passed for those two horizons only (section 13) |
| 8.3 trained team adjustment | Jira 14.57 against 14.68; Notion (88 tasks) 0.67 against 0.51 | failed: the team's own history stays |
| 8.4 finish where 27.1 does not apply (**withdrawn, section 13**) | P85 pinball 16.8 against 34.9 (Monte Carlo), 16.7 against 64.7 (EWMA); coverage 0.914; **left out at first: on 2019 P85 held only 0.734 and P50 0.418** | passed as registered, but the test was wrong: withdrawn |
| 8.5 milestones (**withdrawn, section 13**) | 18.3 against 41.5; coverage 0.880 (426) | the same wrong test: withdrawn |
| 8.7 no finish dates recorded (**withdrawn, section 13**) | 17.3 against 22.7 (−6.27 to −4.36); coverage 0.868 (2020 0.818, 2021 0.927); no worse than with the history (17.6) | the same wrong test: withdrawn |
| 8.8 too wide after a quiet spell? | 44 origins of 34 releases (100 needed): coverage 0.864; actual median 60 and P85 189 working days | no evidence of overshoot: 27.1 left alone |
| 8.9 releases of 3-7 tasks | any stage 0.964 (above 0.95), no history 0.935 | minimum 8 and 3 tasks |

**Limits.** A 2021 release had to finish before January 2022 to be in the data, so 2021 coverage reads high. Earned-value pace and the critical path could not be tested: Jira
holds no plan and no usable dependencies. The live AI reading has still not been scored.

## 13. Round 9: the finish models refitted after an independent review (26 Dec 2026, spec 2.1.0; replaced in section 14)

An independent review found the finish models of section 12 unsound. Its claims were reproduced before anything was changed.

| Claim | Reproduced |
|---|---|
| A window of 84 days on "tasks added lately" makes dates jump on an untouched sheet | yes: 60 tasks, 30 done, P50/P85 went from 52/140 to 234/272 working days between day 81 and 84 |
| More open work often gives an earlier date | yes: P85 earlier in 83% of 122 cases, P50 in 69% |
| Tested only on releases that finished, on days chosen from a span known afterwards | yes: on calendar days, unfinished releases counted, P85 held in 0.69 (any stage) and 0.60 (no history), not 0.91 and 0.87 |
| Changing model moves the date | yes: P50 by a median of 18 working days |
| Inputs came from the final task list | yes; lists are now rebuilt from the changelog as they stood on each day |
| The due-date chance was never tested on due dates | yes: every row was 5 or 20 days ahead |

**Design.** Rules: PREREG.md, rounds 9 and 9b, with a timestamped hash in `ml/out/r7/r9_prereg_hash.json` before scoring. REAL Jira labels: 98,632 forecast days of 18,216 releases in 871 workspaces, one day in 28, active projects,
unfinished and abandoned releases right-censored. Censored quantile regression with every sign fixed. Scripts `70` to `73`; results `ml/out/r7/r9*.json`. Intervals are 90%, resampling workspaces. Loss = censored pinball of P50 and P85, days.

**Choice on 2019 and 2020** (18,879 forecasts, 4,201 releases, 535 workspaces, loss capped at 250): constant 31.95, age and open count 28.87, counts and age 28.49, first model 25.54, **chosen model 24.71** (P50 0.517, P85 0.861 [0.839, 0.883]).

**2021** (8,423 forecasts, 2,151 releases, 427 workspaces, loss capped at 130). **Seen before:** in earlier rounds, and twice in this one. The first model missed (quiet projects 0.521, over 60 tasks 0.673), so round 9b was registered and scored on the same year.

| | P50 held | P85 held | Loss | Decision |
|---|---|---|---|---|
| One model for every stage | 0.494 [0.457, 0.533] | 0.854 [0.822, 0.884] | 10.66 (constant 12.87, two inputs 12.25; both gaps outside chance) | ships |
| Counts and age only | 0.471 | 0.818 [0.760, 0.865] | 12.08 (constant 12.87) | ships as a "rough estimate" |
| Nothing finished for 60 working days | 0.411 | **0.523** | 5.7 (constant 5.7) | **failed: no date** |
| Counts and age, work older than a year | 0.491 | **0.635** | 11.4 (constant 11.4) | **failed: no date** |
| Nothing finished yet | 0.557 | 0.850 | 9.41 (constant 9.49) | ships, but hardly better than a constant |
| 27.1 on the same days (2,942) | – | **0.594** [0.533, 0.647] | – | **failed: only with trained predictions off** |
| Simulation × 9/8 (6,014) | – | **0.460** | – | **failed: only with trained predictions off** |
| Simulation × 19/10 (old milestones) | – | **0.552** | – | **failed: only with trained predictions off** |

**Failures and limits, plainly.**
- **The smoothness rule was missed.** One untouched day may move P50 by at most 3 working days; on 5,067 real days 2.9% moved more (median 1, 99% within 5, at most 7). The old jumps were over 170 days. More open work never gave an earlier date in about 21,690 comparisons.
- **The due-date chance has no test on real due dates.** 32 and 12 tasks had one in the two windows; 300 were needed. It is now described as tested 5 and 20 working days ahead.
- **P85 is very wide.** The median P50 of the model is 146 working days (a prediction, not an observed length), the median P85 about 1,000.
- What counts as finished matters: no open task for 20 working days, or published. If publication does not count, P85 held in 0.683. Without abandoned releases P50/P85 held in 0.539/0.896.
- Of the forecasts followed long enough to see the P85 date itself (467), it held in 0.842. Nothing beyond P85 is tested.
- No untouched year is left. A fresh test needs new data.

## 14. Round 10: a date that comes closer as work is finished (26 Dec 2026, spec 2.2.0)

A second review showed that the model of section 13 does not converge: 60 tasks at a steady 2.5 a week gave P50/P85 37/244 working days with 30 done and 38/267 with 58 done. Reproduced. It predicted the end of a release, however it grows.

**Design.** PREREG.md, round 10 (hash in `ml/out/r7/r9_prereg_hash.json` before scoring); scripts `74`, `75`, `73`; results `ml/out/r7/r10_*.json`. REAL Jira labels. Two outcomes: all of today's tasks closed or taken off (`list`), and as many tasks closed as are open today (`work`).
On 2019 and 2020 (16,454 forecasts, 4,009 releases, 506 workspaces) no candidate converged on `list`; on `work` B2 and B3 passed and B3 was chosen: loss 23.34 against 31.39 (constant), 28.86 (open / pace) and 24.64 (scaled pace).

**Scored once on 2021** (7,436 forecasts, 2,011 releases, 396 workspaces; not fresh). **B3 failed two of the registered rules: the groups by stage and size, and the untouched day.**

| Check, set before the score | Limit | Result | |
|---|---|---|---|
| All forecasts of 2021: even-chance date held | 0.42-0.58 | 0.518 [0.490, 0.546] | pass |
| All forecasts of 2021: 17-in-20 date held | 0.80-0.92 | 0.868 [0.849, 0.887] | pass |
| Nothing finished yet: even-chance date held | 0.42-0.58 | **0.679** | **fail**; no date is shown there |
| Under 50% done: 17-in-20 date held | 0.80-0.92 | **0.945** | **fail**, too cautious |
| Over 90% done: 17-in-20 date held | 0.80-0.92 | **0.799** | **fail**, just below |
| 50-90% done, and all three size groups | both ranges | 0.431-0.548 / 0.818-0.877 | pass |
| Better than a constant, open / pace, scaled pace and the simulation | interval below 0 (simulation: lower) | loss 12.48 against 16.63, 15.62, 13.11; 12.49 against 14.47 | pass |
| The date comes closer as work is finished (synthetic, steady pace) | see 28.2 | in the engine, all three projects | pass |
| One more open task never gives an earlier date | never | never, for a task no older than the list | pass |
| An untouched day moves the even-chance date by at most 3 working days | 99% of days | **98.6%** (at most 6) | **fail** |
| 2016 and 2017, followed for years, all forecasts | both ranges | 0.512 / 0.837 | pass |
| The same, over 60 tasks (no limit was set) | – | **0.393 / 0.720** | too early on large lists |
| The same, over 90% done (no limit was set) | – | 0.426 / 0.783 | slightly too early |

**What it does not say.** Post hoc: exactly the tasks open on the day were all finished by the 17-in-20 date in 58% of forecasts, and in **27%** where over 90% was done.

**Health.** The registered rule for replacing the old one was **not met**: balanced error 0.163 against 0.181 on 2021, interval of the difference -0.045 to +0.018 (includes 0); equal on 2019 and 2020. On-time projects called off track: 6% against 32%. Late ones called on track: 12% against 1%.

**Decision (coordinator, after the failure was reported).** B3 replaces the model of section 13 because that one does not converge, not because B3 passed. Rule B ships because red on a third of on-time projects makes the signal useless; it misses 12% of late ones.
No further round on the same years. The shipped coefficients are refitted on all years (85,407 forecast days, 17,891 releases, 850 workspaces) and are themselves not scored. Convergence in the engine: MATH_SPEC 28.2.
**Open.** A fresh test needs new data. Large lists were predicted too early in 2016 and 2017.

### 14.1 After a review: one more finish must not move the date later (2.2.1)

On large lists one more finish could move the date later (SYNTHETIC: 1,000 tasks, 120 days old, one finished: 567 to 660 working days; 162 of 889 cases, none at 50 to 100 tasks). Cause: the interaction turns the slope of `regular` positive on a high load. Three fixes without a refit (`76_finish_cap.py`,
`ml/out/r7/r10_cap.json`), scored on the same REAL panels only to see that nothing got worse; the choice follows from that, so it is not fresh evidence:

| | 2.2.0 | load capped | slope capped | earliest answer (shipped) |
|---|---|---|---|---|
| 2021, all: P50 / P85 held | 0.518 / 0.868 | 0.488 / 0.868 | 0.533 / 0.869 | 0.518 / 0.868 |
| 2021, all: loss | 12.484 | 12.555 | 12.551 | 12.484 |
| 2021, over 60 tasks: P50 / P85 held | 0.431 / 0.818 | **0.378** / 0.818 | 0.428 / 0.819 | 0.431 / 0.818 |
| 2016-17, all: P50 / P85 held | 0.512 / 0.837 | 0.495 / 0.835 | 0.536 / 0.840 | 0.512 / 0.837 |
| 2016-17, over 60 tasks: P50 / P85 held | 0.393 / 0.720 | 0.361 / 0.716 | 0.407 / 0.732 | 0.392 / 0.720 |
| Untouched day moves P50 by over 3 days (limit 1%) | 1.4% | 0% | **4.3%** | 1.25% |
| One more finish today, later P50 (with a finish before) | 0.25%, up to 67 days | 0 | 0 | 0 |

The cap was the simplest, but it makes lists over 60 tasks fail their limit (0.42) and moves the even-chance date up to 3.6 times sooner than open / pace (SYNTHETIC, 500 tasks). The earliest answer changes 0.8% of the dates. Rules and the health comparison are otherwise unchanged; the failures above remain.
