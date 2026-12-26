# Round 7 pre-registration (written 25 Dec 2026, before any round-7 model was scored)

Goal (owner): train on at least 40 variables; when only 10 or 5 variables are known at prediction time the model must
still work well, and its intervals must stay calibrated ("normalised" for how much is known). An AI step will fill
the variables from messy sources (Notion, Slack, ...); for this round Claude plays that AI on Polarein's Notion.

## Data and windows (REAL labels, Public Jira Dataset)
- Label: working days in [start, finish] (Mon-Fri, same day = 1), the engine's 1.7.0 count.
- Fit: tasks started before 2021-07-01 in the workspaces that are not in the round-2 unseen set, labels as known at
  2021-10-01 (tasks still open then are dropped from the fit; stated bias).
- Calibration slice for the conformal shifts: started 2021-01-01..2021-06-30, finished by 2021-10-01 (held out of the
  tree fit).
- Test: tasks started 2021-10-01..2021-11-30, ALL workspaces. No earlier round scored this window. MAE / pinball on
  tasks finished by 2022-01-05; P85 coverage also counts open tasks whose observed age already exceeds P85 as misses.
- CIs: 90% cluster bootstrap over workspaces (ml/r2/common.cluster_boot_diff), paired.

## Variable sets scored (fixed now; random subsets drawn with seed 7 before scoring)
full (46), k = 20, 10, 5 (5 random subsets each, drawn from the 46), `engine18` (the 18 inputs of the 1.7.0 engine),
`notion_ai` (what the AI step can give for Polarein Notion: type, priority, title length, description length, has
acceptance, has_due, due_slack, people paces/WIP, wait, workspace counts).

## Models
A `plain`: LightGBM on all 46, trained with no masking, missing inputs NaN at test.
B `masked`: same features, training rows duplicated with availability masks (30% full, 50% random keep-k with
  k ~ U{3..46}, 10% notion_ai pattern, 10% engine18 pattern); conformal P50/P85 shifts per availability bucket
  (number of known variables: >= 30, 15-29, 8-14, <= 7), fitted on the masked calibration slice.
C `oracle`: a separate LightGBM trained on exactly the subset (upper bound; not shippable for every subset).
D `team_median`: shrunk team pace only (baseline).

## Ship rules (all must hold for B to become the default AI-fed model)
R1 B beats A on P50 MAE at k = 10 and at k = 5 (mean over the subsets), 90% CI upper < 0 at both.
R2 B is within 3% of C on P50 MAE at every k (mean over subsets) and on notion_ai.
R3 B's P85 coverage is within 0.85 +- 0.03 at every k, on engine18 and on notion_ai.
R4 With all 46 known, B's MAE is no worse than A's by more than 1% (CI upper <= +1% of A's MAE).
R5 B beats D on P50 MAE at every k (CI upper < 0).
Polarein Notion (AI-filled variables, tier-A real starts, n = 88) is reported, not used to decide (too small).

# Round 7b: calibration fix and engine port (written 25 Dec 2026, before any 7b number was computed)

Why: the 7a calibration slice dropped tasks still open at the cut (P85 too short, 0.80); counting them as misses only
when already older than P85 moved it too far (0.88-0.95 on 2021 Q4). Both handle open tasks ad hoc.

Fix, fixed now: the P50 / P85 shifts are Kaplan-Meier quantiles of the residual ln(days) - centre, open tasks being
right-censored at ln(age on the deploy day) - centre, on tasks of the round-2 UNSEEN workspaces (never in the tree fit,
as a new customer is) started in the 9 months before the deploy day, one shift pair per availability bucket.

Honesty: no untouched Jira window is left. W1 and W2 were scored for OLDER models (rounds 4-5), never for this one.
W3 (2021 Q4) was seen in 7a and motivated this fix, so it is reported and decides nothing.
Windows (deploy day D = first day; labels read to 2022-01-05): W1 2021-01-01..02-28, W2 2021-04-01..05-31,
W3 2021-10-01..11-30. Trees: seen workspaces, started before D - 3 months, finished before D.
Coverage: Kaplan-Meier estimate of P(days <= P85) on the test tasks (open tasks censored). Primary slice: unseen
workspaces. MAE: finished tasks.
Sets: engine25 = the 18 engine inputs + month_sin, month_cos, ws_wip, team_people, person_tenure, person_idle,
person_recent_pace; engine_ai = engine25 + 7 types, prio, log_desc_len, has_acceptance; full 46; k10, k5 (seed 7,
the same 5 draws as 7a).
Comparator: the shipped 1.7.0 recipe (ridge + LightGBM blend, 0.57 offset) refitted at D.
Size: 31 leaves x 800 trees, unless its W1 engine25 MAE is more than 1% above 63 x 1200.

Ship to the engine only if, on unseen workspaces:
S1 KM P85 coverage in 0.85 +- 0.04 for engine25 and engine_ai, and +- 0.05 for the mean of k10 and of k5, in both W1 and W2;
S2 engine25 MAE vs 1.7.0, W1 and W2 pooled: 90% workspace-cluster CI upper end <= +1% of the 1.7.0 MAE;
S3 the same for engine_ai.

# Round 7c: port decisions (written 25 Dec 2026, after the 7b result, before any 7c number was computed)

7b result: S1 passed, S2 and S3 failed, so ship = false. Those rules stand as written. Consequence, fixed now:
**the default for every caller that supplies no AI inputs stays 1.7.0, number for number**, whatever 7c shows. No
untouched Jira window is left, so nothing measured below can change that default; that needs new data.

What 7c is for: the masked model exists for tasks where only some variables are known. 7b never measured what 1.7.0 itself
does there. Windows W1 and W2 of 7b (already seen for the masked model, so this is weaker evidence than a fresh window; W3
is reported only). Unseen workspaces, finished tasks, same trees, seeds and calibration as 7b ("small" size).
1.7.0 on a subset = the 1.7.0 recipe refitted at D with every input outside the subset missing, using the engine's own
missing rule (ridge at the training mean, trees read a missing input as 0) and the engine's clipping.

P1 (support for the "some variables known" entry point): per task, mean error over the 5 subsets; masked minus 1.7.0,
   W1 and W2 pooled, 90% workspace-cluster CI upper end <= +1% of the 1.7.0 MAE, at k10 AND at k5.
   Pass: a function that forecasts from a partial set of variables is exported and answers with the masked model.
   Fail: it is not exported from the package.
P2 (opt-in inside the engine): a task is forecast by the masked model only if the caller supplies AI-filled inputs for it and
   at least one of them fills a variable the engine does not have. This is opt-in, never automatic, because S3 failed: on
   tasks with all 18 engine inputs the AI fields did not show a gain. It ships only if P1 passes.
Diagnostics, no decision attached: (a) Kaplan-Meier shifts on the 1.7.0 blend; (b) engine18 plus or minus each of the 7
   extra engine variables, to see what makes engine25 worse on W1; (c) `bare`: the engine inputs without title, assignee
   and creation date (the sparsest task the app can hold).

## After the 7c result (25 Dec 2026; written with the numbers known, changes no rule above)

P1 failed at k10 (CI upper end +0.31, allowed +0.17); it passed at k5. So `partialDuration` is not exported, and supplying AI
inputs does not turn the masked model on (P2). The owner asked for the port, so the code is in both engines behind
`settings.mc.duration_model = "masked"`, default "standard". That switch is a decision made after seeing the
result, not something the rules granted. P1 looked at error only. Coverage at k10 (1.7.0 0.72-0.77, masked 0.80-0.87)
was not part of it, and it cannot be added now.

## Round 7d: may the title rules fill the issue type? (written 25 Dec 2026, before the Jira score was read)

The app's AI step falls back to the title rules of `ai_fill.py` without a key. A 48-task synthetic set had already been scored
(rules right on 5 of the 17 titles they answered), so a weak result was expected. Rule, on a random 40,000 of the training tasks,
"New Feature" counted as story: the rules may fill `type_*` only if, on the tasks they answer, they are right at least 5 points
more often than always naming the most common filed type. Otherwise the type is left out without AI and the rules' reading is only
logged (`rule_type`). Nothing in the rules is tuned either way.

# Round 8: trained models behind every prediction (written 26 Dec 2026, before any round-8 number was computed)

Owner's decision: predictions come from trained models. Facts (counts, points, progress, SPI, history) stay arithmetic. Classic
behaviour stays available as a setting. The rules below decide *which* trained design serves each prediction, and where a
non-ML answer is clearly better and is kept.

**Data honesty.** REAL labels (Public Jira Dataset). No untouched window is left. W1 (2021-01-01..02-28) and W2 (2021-04-01..05-31)
have been scored for the 1.7.0 recipe and for the masked model, never for a blend. V0 (2020-07-01..08-31) is used to choose; it was
scored for the 1.7.0 inputs in rounds 2-4, never for the masked model. W3 is reported only. Early-stage release origins (below) were never scored, but their
releases were. Every CI is 90%, resampling workspaces. "Unseen" = workspaces never in a fit.

## 8.1 Task duration: how the 18-input model (S) and the masked model (M) share the work
What round 7 already says: at 5 known M wins (16.67 vs 18.59), at 10 a tie (16.74 vs 16.84), with the engine's 25 inputs S wins
(16.26 vs 17.08). In a project the engine always knows at least 16 of its 25 variables, so a router by that count would
almost never use M. Two designs:
- **Router (fallback design).** M when 7 or fewer variables are known (the lowest bucket, where M won), S otherwise. Cut-off fixed here.
- **Blend.** ln P50 = w * (ln P50 of M) + (1 - w) * (ln P50 of S), with M given the engine's 25 inputs plus any start-day AI
  inputs. w is chosen from {0.25, 0.5, 0.75} on V0 (lowest MAE, engine25, unseen). P85 = P50 centre + the Kaplan-Meier 0.85 quantile of the
  residuals on unseen workspaces in the 9 months before the deploy day (as 7b).
The blend ships if on W1 + W2, unseen, for engine25 AND engine_ai (S has only its 18): MAE minus S has CI upper end <= +1% of S's MAE, and
KM P85 coverage is in 0.85 +- 0.04 in each window for both. For fewer known variables (k10, k5) the same MAE test is reported against S on the same
subset; if it fails there, the router's rule applies to the partial entry point. If the blend fails, the router ships.

## 8.2 Chance of finishing by the due date (today: Kaplan-Meier per size class)
Model: P(T <= a + r | T > a) from the residual distribution of 8.1 around the task's centre (KM table, Pareto tail).
Test: tasks open and started on each Monday of W1 and W2, unseen workspaces, r = 5 and 20 working days and the real due date when it is
ahead. Baseline as 19.1 (own workspace, 180 days, 10 completions of the class, 3 longer than the age). Score: Brier.
Ships if on the rows the baseline answers the Brier difference has CI upper end <= +0.005. Reported: rows the baseline cannot answer, against a
constant (the V0 base rate per r), and the calibration by predicted decile. If it fails, the baseline stays where it has an answer and the
model answers the rest.

## 8.3 Team history (27.2.4 switch: the team's own sample replaces the model)
Alternative: the team *adjusts* the model. On the workspace's latest 60 finished tasks (their start-day centres c_j, ln days y_j):
y = a + b c by least squares, b clipped to [0, 1]; then P50 and P85 are the team's residual quantiles around a + b c. Used only
under the same evidence rule as today: over the latest 20 tasks, at least 10 checked, adjusted error at most half the unadjusted one (each
task judged with what was known on its start day, at least 5 earlier finished tasks).
Replaces the own-sample switch if (i) on Polarein's replay its P50 MAE is at most 5% above the current switch's, P85 coverage at least 0.85;
(ii) on Jira W1 + W2 (all workspaces) MAE minus the current switch's has CI upper end <= +1%. Otherwise own history stays where it clearly
wins, and the figures go to the owner.

## 8.4 Project finish
Where 27.1 applies it stays (trained, passed in rounds 2-4). Where it does not (fewer than 5 done, fewer than 3 open, no completion in 60 days: today
factor 9/8, earned-value pace, EWMA or nothing) a second trained model answers: linear quantile regression on ln(1 + days) at 0.05, 0.15, 0.3, 0.5,
0.7, 0.85, 0.95, split-conformal shifts as 27.1, fitted on origins at 2, 5, 10, 15, 25, 50, 75, 90 and 95% of the span of releases of
at least 8 tasks, all finished, at least one task open, 27.1 not applicable. Inputs: those of 27.1 without the simulated B's, plus log1p of the slowest
started task's remaining P50 (duration model). The last one is kept only if it lowers the V-year pinball.
Choice year 2019 (seen workspaces, fit before 2019); test 2020 and 2021 pooled (fit before each year, seen workspaces only), all test workspaces.
Baselines, each where it answers: MC x 9/8, EWMA (item count). Where none answers: a constant (training quantiles).
Ships if pooled P85 pinball is below each baseline's with CI upper end < 0 or, if that fails, no worse than +1% and P85 coverage in 0.75-0.95; and below the constant.
Bias known in advance: a 2021 release had to finish before January 2022, so coverage there looks high.

## 8.5 Milestones
A milestone is a release: 27.1 (or 8.4 when it does not apply) on the milestone's own tasks. Test: releases, 2020 and 2021 origins.
Baseline 19.3: simulation x 19/10 with the slowest-started-task bound, throughput of the release itself and, separately, of the whole workspace; the better one counts.
Ships if P85 pinball CI upper end < 0 against it and P85 coverage is in 0.75-0.95. Rows it cannot answer: 8.4's result.

## 8.6 Critical path
Task lengths become the model's P50 (remaining P50 for started tasks). There is no dependency data in Jira to test the path itself.

Nothing below these rules may be tuned after W1, W2 or 2020-2021 has been scored. A failed rule keeps the non-ML answer where that one is better, and is reported.

## 8.7 A finish when no finish dates are recorded (added 26 Dec, after 8.1-8.3 were scored, before any 8.4-8.8 result was seen)
A table can hold statuses but no change history: tasks are done, but nobody knows since when. Hide the history in Jira releases: the only
inputs are the numbers of done, open, started and unstarted tasks (current status), the share started, working days since the first task was created and
tasks created in the last 84 days. Same recipe, origins and splits as 8.4, but on ALL origins (whether or not 27.1 would apply) with at least 1 done and 1 open.
A forecast is given only if, on 2020 + 2021 pooled: P85 pinball is below the constant's with CI upper end < 0, P85 coverage is in 0.80-0.95 pooled and at least 0.75
in each year, and P50 coverage is in 0.35-0.65. Reported beside it: the same origins with the history (the price of not having it). Otherwise no forecast is shown and the reason is given.

## 8.8 Is 27.1 too wide or too late after a quiet spell? (added at the same time)
Case raised: 40 of 60 done at 5 a week, 2 quiet weeks, 20 open; 27.1 says P50 42 and P85 114 working days. Subgroup, fixed here: 27.1 origins with
10-80 done, 5-40 open and 10 or more working days since the last completion. Reported: coverage and pinball of 27.1 and of the raw simulation x 9/8 in 2020 + 2021.
27.1 overshoots there if, with at least 100 origins, P85 coverage > 0.93 or P50 coverage > 0.65. Only then a second shift is fitted for the subgroup on
training origins, and used if it lowers the P85 pinball on 2020 + 2021 with CI upper end < 0. Otherwise 27.1 is left alone.

## 8.9 Small projects (added after 8.4-8.8 were scored; the releases below were not)
8.4 and 8.7 were fitted and tested on releases of 8 or more tasks. Before the engine answers for smaller projects: releases of 3-7 tasks, 2020 + 2021, same fitted
models. They answer there only if P85 coverage is 0.75-0.95 and P85 pinball is no worse than the training constant's (CI upper end <= 0). Otherwise fewer than 8 tasks = no forecast.
A project or milestone in which nothing has started is never answered by these models: no origin in the data looks like that.

# Round 9: finish dates refitted on the calendar (written 26 Dec 2026, before any round-9 model was fitted or scored)
Why: an independent review showed that rounds 7-8 tested finish models only on releases known to have finished, at fractions of a span known afterwards, with the final task
list. Its numbers (reproduced): P85 coverage 0.69 (any stage) and 0.60 (no history) on calendar days; jumps of months at day 84; more open work often gave an earlier date.
Seen before this was written: the review's numbers and, for the new data, only row counts and median follow-up (71_panel.py). Commits are not possible now; this file's
SHA-256 and the time are in ml/out/r7/r9_prereg_hash.json, written before the first fit.

## 9.1 Data (REAL labels: Public Jira Dataset v7)
- 70_asof.py: every non-subtask issue ever put in a release, replayed from the changelog (membership, status), no task filters. Cancelled issues leave the list when closed.
  A version renamed later is followed when at least 2 issues and more than half of the unmatched ones agree.
- 71_panel.py: one forecast day per release every 28 days (random phase, weekdays), 2011 on. Kept when the project is active as Reckon would see it that day: at least 3 tasks on
  the list, at least 1 open, at least 1 started or done, a sign of life (task added, started, done) in the last 60 working days, not published yet. Nothing known later decides it.
  Lists that are no project (backlog, future, next, unscheduled, ...) are left out by name.
- Outcome: working days to the first day from which the list has no open task for 20 working days, or to the day the version was published, if earlier. Tasks added later count.
- Not finished by 5 January 2022 = right-censored that day. **Abandoned releases** (no sign of life ever again) are treated the same way: they did not finish, so they count as
  "later than every day we saw", never as finished and never dropped. Sensitivity, reported only: drop them; count the published day as censoring instead of a finish.
## 9.2 Candidates
Quantiles .05 .15 .30 .50 .70 .85 .95 of ln(1 + working days), linear, fitted by censored quantile regression (weight of a censored row split as in Portnoy 2003), sign constraints
in the fit, rows before 1 January D with outcomes as known on that day (D = 2019, 2020, 2021).
- C constant (Kaplan-Meier quantiles). K2: age and open count only. Counts: open, started, unstarted, done, with and without age (for projects without finish dates).
- L full: open, started, unstarted (coefficient >= 0), done, decayed finish rates with 20 and 60 days (<= 0), age, days since the last finish, age of the oldest open started task, own
  pace (>= 0). No window with an edge: rates decay exponentially, everything else moves with ln(1 + days).
- each of K2, Counts, L also with a second step: Kaplan-Meier shift per quantile on the forecast days of the last 365 days before D.
- S: the simulation x 9/8 where it can run (safe state of today). R: the 27.1 recipe refitted each year (finished releases, final list), scored where 27.1 answers.
One model covers every stage; there is no switch between models except by the share of dated finishes (blend of L and Counts in log days by that share).
## 9.3 Choice, on forecast days of 2019 and 2020 (outcomes as known on 1 January 2021)
Loss: pinball of min(days, 250) at P50 and P85, averaged; rows censored before 250 days get weight by inverse probability of censoring. Coverage: Kaplan-Meier of ln(actual) - ln(forecast).
Lowest loss among candidates with P85 coverage 0.80-0.92 and P50 coverage 0.42-0.58; within 1% the simpler one (order C, K2, Counts, L; no second step before second step).
## 9.4 Acceptance, on 2021 (outcomes to 5 January 2022; cap 130 days). This window was seen in earlier rounds, though not with these rows
All of: (a) Kaplan-Meier P85 coverage 0.80-0.92 and P50 coverage 0.42-0.58, pooled 2021, and P85 at least 0.78 in 2019 and 2020 each; (b) loss below C's and, for L, below K2's, 90% interval by
workspace (1,000 draws) below 0; (c) the property tests: one more open task (any kind, any day) never makes a quantile earlier; one untouched day moves P50 by at most 3 working days
once the project is 20 working days old. Workspace intervals of every coverage are reported, with releases and workspaces beside rows.
If L fails (b) against K2, K2 ships. If a model fails (a), no date is shown from it. Undated projects: Counts ships only if (a) holds and it beats C; always labelled a rough estimate.
Stages, 2021: nothing finished yet; no finish in 60 working days; the 27.1 case; 3-7 tasks; age over a year. Where P85 coverage is below 0.75 with at least 200 rows, no date is shown at that stage.
27.1 stays only if, where it answers, it passes (a) and its loss is not above the new model's. Milestones are releases: the same model and test.
## 9.5 Due-date chance (28.1)
Scored again on real due dates: Mondays of W1 and W2, open started tasks, the due date as the changelog had it that day, ahead of that day. Claim "chance by the due date" stands with at least 300
tasks in at least 20 workspaces, Brier below the Kaplan-Meier baseline's and calibration error at most 0.05 pooled; otherwise it is renamed "within 5 or 20 days" and the gap stated.

# Round 9b: one amendment (written 26 Dec 2026, after 9.3 and 9.4 were scored; so 2021 is seen a second time by what follows)
Known now: L passes 9.4 (2021: P85 0.806, P50 0.487; loss below C and K2); Counts with age passes for undated projects; 27.1 fails (P85 0.594) and so does the simulation x 9/8 (0.46).
Weak in 2019-2020 already: lists over 60 tasks (P50 0.385) and projects without a finish for 60 working days (P85 0.70). In 2021: 0.67 and 0.52 at P85.
Three candidates more, all smooth, all keeping "more open work is never earlier":
- L2 = L + decayed rate of tasks added (60 days, >= 0). L3 = L2 with the size of the whole list (>= 0) in place of the done count. L4 = L3 + ln(1 + days without a finish beyond 20) (>= 0).
Choice again on 2019 + 2020 only, rule of 9.3; a candidate more complex than L must have a loss at least 1% below L's. Then 2021 once, 9.4 unchanged. If it fails 9.4, L ships.
Stage rule extended to lists over 60 tasks: 2021 P85 coverage below 0.60 = no date; 0.60-0.75 = dates only with the words "rough estimate". The stages named in 9.4 keep "below 0.75 = no date".
No further candidate is fitted after this.

# Round 10: "when is the work now on the list done?" (written 26 Dec 2026, before any forecast day of 2016, 2017 or 2019-2021 was scored on the new outcomes)
Why: a second review showed that the round 9 date does not converge (60 tasks at a steady 2.5 a week: P50/P85 37/244 working days with 30 done, 38/267 with 58 done). It answered "when does
the release end, however it grows, possibly never". Reproduced. Seen before this was written: development runs fitted before 2018 and tested on 2018 with outcomes as known on 1 January 2019
(about 60 input sets, `work` outcome mostly). There the `list` outcome barely converged and the `work` outcome did. 2019-2021 were seen in earlier rounds with other outcomes, so nothing here is fresh.
## 10.1 Two outcomes (74_list_panel.py), forecast days, lists and inputs of round 9
- `list`: working days until none of the tasks open that day is open on the list any more (closed or taken off). - `work`: working days until the tasks closed since (any task of the list, each
once) plus the open tasks taken off reach the number open that day. Tasks added later never delay either. Publishing ends neither. Not reached by 5 January 2022 = right-censored, abandoned releases too.
- `list` is the more literal answer, so it is chosen if one of its candidates passes 10.3 on 2019-2020; otherwise `work`.
## 10.2 Candidates (censored quantile regression of round 9, levels .05 .15 .30 .50 .70 .85, ln(1 + days)); "+" = coefficient held >= 0
pace_t,k = (decayed finishes + 0.5) / (decayed days + k), t = 40 or 60 working days; load = ln(1 + open / pace) +; reg = max(0, 5 + ln((decayed days with a finish + 0.5) / (decayed days + k))) free;
load x reg +; vpace +; q60 = ln(1 + days since the last finish / 60) +. With load +, load x reg + and reg >= 0 more open work can never give an earlier date.
- A: load(60,5). B1: all five (60,5). B2: all five (60,10). B3: all five (40,10). B4: B1 + ln(1 + list size) x (5 - reg) +. B5: B2 + the same. B6: B1 + ln(finishes per day with a finish) free.
Baselines: C constant (Kaplan-Meier quantiles of the training rows). PR open / pace(20,0) as both dates. PS the same times one fitted factor per level. S the simulation x 9/8.
Projects without finish dates (counts only): U1 ln(1 + open x (age + 1) / (done + 0.5)) +. U2 U1 + ln(1 + age) +. U3 ln open +, ln(1 + done) -, ln(1 + age) +.
All scores on days where the engine shows a date (round 9 rules: at least 3 tasks, something started or finished, a finish in the last 60 working days once anything is finished).
## 10.3 Choice on 2019 and 2020 (each fitted on the years before; outcomes as known on 1 January 2021; loss cap 250)
Hard conditions, for the 2019 and the 2020 fit: pooled P50 coverage 0.42-0.58 and P85 0.80-0.92; 10.4 (c), (d), (e). Among those: fewest stage and size cells of 10.4 (a) outside the range;
then lowest loss; within 1% the earlier letter. The undated model: pooled coverage in range, loss below C; lowest loss, within 1% the simpler.
## 10.4 Acceptance: ALL of
(a) 2021 (outcomes to 5 January 2022, cap 130): P50 coverage 0.42-0.58 and P85 0.80-0.92, overall, by share done (none / under 50% / 50-90% / over 90%) and by size (3-7 / 8-60 / over 60 tasks).
(b) 2021: loss below C and below PS and PR, 90% workspace interval of the difference below 0; below S where S can run (point estimate).
(c) Convergence, SYNTHETIC steady projects (20 tasks at 2 a week, 60 at 2.5, 100 at 5; 10, 25, 50, 75, 90, 97% done; 5 in progress, 5 days each): P50 within a factor 2 of open / pace; P50 and P85
never later when more is done; P85 at 97% under 40 working days. For acceptance in the TypeScript engine itself.
(d) One more open task (started or not) never makes a quantile earlier.
(e) One more working day on which nothing happens, for every scored forecast day: the P50 date moves by at most 3 working days in at least 99%.
(f) Tail: fitted before 2016 and before 2017, forecast days of 2016 and 2017 followed to 5 January 2022, pooled: P50 0.42-0.58, P85 0.80-0.92, loss with cap 1,000 below C and below PS (90% interval below 0).
Milestones are releases: the same test. If anything fails it is reported as failed and nothing is ported before the owner's side has answered. No rule changes after a score; no further candidate.
## 10.5 Health
Rule B: on track if the P70 date <= target; off track if the P50 date > target; else at risk; no grace. Rule now: P85 with 10% grace. Targets: the review's design A (project lengths drawn from
finished releases of similar size); on time = `work` (or the chosen outcome) done by the target. Balanced error, 2019-2020, then once on 2021. Rule B replaces the old rule if its balanced error is lower
in 2021 with the 90% workspace interval of the difference below 0.
