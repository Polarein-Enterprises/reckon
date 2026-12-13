# ML plan: learned forecasts and effort weights (ticket ML1)

Status: plan only. Nothing here has been trained or implemented. Training runs later as a cloud job, after the owner
approves the download. Owner: ai-engineer, with the mathematician reviewing every number. Written 2026-12-13.

## 1. Goal and the shipping rule

Owner's request: "Whichever is the best… training a model for the forecast, etc. ML or DL, whatever it is."

- **A model ships only if it wins the backtest** (section 5) against the method in the product today, out of sample,
  on proper scores. If it loses or ties, the current method stays and the result goes into `math-ref/BACKTEST.md`.
- Standing rules still apply (DECISIONS.md). Scores are computed by `packages/metrics` maths, and a model only supplies
  a parameter or a forecast quantile. There is no customer acceptance input. Members see only their own data.
- Three candidates: **F1** task completion time, **F2** project finish quantiles, **D** difficulty/effort weights. Deep
  learning is only a challenger (2.4).

## 2. Models

Notation: `wd` = working days on the Mon-Fri calendar (MATH_SPEC 2.1). `t0` = the moment the prediction is made. The
quantile grid is `T19 = {0.05, 0.10, …, 0.95}`. CRPS is approximated as `2 x mean pinball over T19`.

### 2.1 F1: task completion time (cycle time quantiles)

- **Target:** `y = ln(cycle_wd)`, where `cycle_wd = max(1, index(started, completed))` (MATH_SPEC 6). The prediction is
  made at the task's first move into in progress. For an open task of age `a`, the conditional quantiles come from the
  predicted distribution truncated at `a`: `F(t | T > a) = (F(t) - F(a)) / (1 - F(a))`. This feeds 19.1 (chance by
  the due date) and 19.2 (ageing).
- **Features**, all computed only from data timestamped before `t0`:
  1. `ln(points)`, using effective points (3.2), or hours (21.2) when there are no points; `has_estimate`.
  2. Rubric: `f_k - 3` for the six factors of 25.2, plus `rated`, plus `ai_partial` and `ai_heavy`. All are 0 when the
     task is unrated.
  3. Category or issue type, one-hot, top 8 plus "other".
  4. The assignee's work in progress at `t0`: open started tasks, `ln(1 + wip)`.
  5. **Person pace (sensitive):** a shrunk mean of the assignee's past residuals,
     `sum(r) / (n + 10)`, over tasks they completed before `t0`. The person-neutral variant sets it to 0 (see 6.5).
  6. Project throughput regime: `ln((done items in the last 10 wd + 1) / (done items in the 30 wd before / 3 + 1))`.
  7. Project rework rate: the share of tasks completed in the last 60 wd with at least one review bounce or re-open
     (25.7).
  8. `ln(1 + project age in wd)` and `ln(1 + open items in the project)`.
- **Families** (both are evaluated):
  - **F1-L (primary):** ridge linear location model plus empirical residual quantiles over T19, taken from out-of-fold
    residuals. This is closed form and trivially portable to TypeScript.
  - **F1-G (challenger):** LightGBM quantile regression, one model per level in T19 (`objective=quantile`,
    `num_leaves=15`, `n_estimators<=150`, `learning_rate=0.05`, `min_data_in_leaf=50`), with monotone constraint +1
    on `ln(points)` and on the six rubric factors. Quantiles are sorted after prediction so they never cross.
- **Conformal layer:** CQR, per level (Romano, Patterson and Candès 2019). On a calibration set (the newest 20% of
  training tasks by `t0`), compute `s_tau = Q_{ceil((n+1) tau)/n}(y_i - q_tau(x_i))` and use
  `q'_tau = q_tau + s_tau`, then sort. The layer is fitted globally in the cloud and refitted per workspace in the app
  (6.2).
- **Baseline:** the current 19.2 rule. Type-1 empirical quantiles of completed cycle times of the same size class over
  180 days, from the project pool if it has at least 10 completions, otherwise the workspace pool. For the
  chance-by-due question, the baseline is the 19.1 Kaplan-Meier estimate (scored by Brier).

### 2.2 F2: project finish quantiles (a post-processor of Monte Carlo)

- **Target:** `ln(actual remaining wd)` from the origin to the last completion, including scope added later (the same
  target as BACKTEST.md).
- **Features** at the origin, all from the engine output for the snapshot as of that day:
  - `ln` of raw MC P50 and `ln(raw P95 / raw P50)`
  - `ln(remaining points / mean daily throughput)`
  - `ln(history_days)` and the share done
  - weekly CV (19.4)
  - the share of remaining work already started, and the share of open items that are ageing (19.2)
  - scope growth (8)
  - `ln(people active in the last 30 wd)`
- **Families:**
  - **F2-L (primary):** linear quantile regression per level in T19 (scikit-learn `QuantileRegressor`, `alpha` chosen
    by grouped cross-validation over `{0, 1e-4, 1e-3, 1e-2}`, `solver=highs`).
  - **F2-G (challenger):** LightGBM quantile regression with the F1-G settings, monotone +1 on `ln` raw P50.
- **Conformal layer:** the existing multiplicative split-conformal factor of MATH_SPEC 7.6, refitted on the F2 output.
  Use the global factor until the workspace has 30 resolved forecasts from 5 projects, then the workspace factor.
- **Baselines:** (a) MC x 9/8, which is the product default; (b) MC x the workspace factor (7.6), with the same
  threshold. MC is run by the **real TypeScript engine** (`computeProjectMetrics` through `tsx`) so the baseline is
  exactly the product, at `runs = 2000` for cost. The MCSE of P85 at 2,000 runs is below 1 wd (BACKTEST.md).

### 2.3 D: difficulty/effort weights (MATH_SPEC 25.3 and 25.4)

- **Model** (the 25.4 model, now fitted), over solo, rated, finished, started tasks:
  `ln cycle_t = a_p + b_s (scope_t - 3) + sum_k th_k (f_tk - 3) + g_P [partial] + g_H [heavy] + e`.
  - `a_p` is a person fixed effect, removed by within-person demeaning. This is the same centring as 25.4, so a
    uniformly slow person gains nothing.
  - The parameter vector is `th = (b_s, th_novelty, th_skill, th_iteration, th_coordination, th_risk, g_P, g_H)`.
  - **Shrinkage:** ridge toward the published prior,
    `th0 = (ln 5/2, ln 6/5, ln 6/5, ln 5/4, ln 11/10, ln 11/10, ln 3/4, ln 1/2)`. Minimise
    `||y~ - X~ th||^2 + lambda ||th - th0||^2`, with `lambda` chosen by time-split CV from
    `{1, 3, 10, 30, 100, 300} x n/100` and a floor of `10 x n/100`. This is closed form: an 8 x 8 solve.
- **Bounds** (applied after fitting, then snapped to the nearest multiple of 1/40 so the engine stays in exact
  rationals):

  | Ratio | Published | Allowed learned range |
  |---|---|---|
  | scope per level | 5/2 | [2, 3] |
  | novelty, skill | 6/5 | [1, 7/5] |
  | iteration | 5/4 | [1, 3/2] |
  | coordination, risk | 11/10 | [1, 6/5] |
  | AI partial | 3/4 | [1/2, 1] |
  | AI heavy | 1/2 | [1/3, partial] |

  Every ratio stays at least 1 and heavy stays at most partial, so the 25.8 properties hold (effort never falls when
  a factor rises). The existing clamps are unchanged: a suggested index lies in [1/2, 2], a suggested prior in
  [1/4, 4], the M bounds of 25.4 and the code cap of 25.5.
- **Superadditivity:** a learned scope ratio of at least 2 keeps `2 S(f) <= S(f+1)` (25.3).
- **Observed effort used for scoring the model:** time against the person's own pace is the target. Rework is used
  only as a check: the Spearman correlation between `th_iteration`-weighted levels and observed rounds (25.7). Code
  evidence is not available in Jira and is not used here.
- **Global prior from public data.** Jira has no rubric, so:
  - Only `b_s` can be pretrained, via a story-point-to-scope map: 1->1, 2->2, 3->3, 5->3, 8->4, 13+->5, with
    {0, 0.5} dropped.
  - Experiment **D-J** rates every Jira issue with the existing rule path (`suggestDifficulty`, no API key and
    therefore no cost) and fits D on those suggestions. It is shipped only if it beats the published weights on Jira
    holdout repositories. Otherwise the global prior stays the published §25 weights.

### 2.4 Deep learning (challenger only)

- **DL-T:** a fine-tuned `distilroberta-base` on title + description -> `ln cycle_wd` (quantile head over T19), plus
  the F1 features concatenated before the head.
- **Literature:**
  - Deep-SE (Choetkiertikul et al., TSE 2018) did not significantly beat the median baseline in at least half of the
    original projects when replicated (Tawosi, Moussa, Sarro, https://arxiv.org/abs/2201.05401).
  - GPT2SP's reported gains came partly from an MAE computation bug. Corrected, it beats the median baseline in 6 of
    16 cases, with only 3 significant (https://arxiv.org/abs/2209.00437).
  - Expectation: no win over F1.
- **Shipping rule:** DL-T ships only if it beats the best of F1-L/F1-G by the section 5 thresholds **and** the owner
  approves a runtime dependency (for example onnxruntime). The artefact rule in 4.3 forbids one by default. Without
  both, the result is recorded only.

## 3. Data

### 3.1 Dataset

- **The Public Jira Dataset, v7** (Montgomery, Lüders, Maalej; MSR 2022, https://arxiv.org/abs/2201.08368).
  - Latest anonymised record: https://zenodo.org/records/15719919, DOI 10.5281/zenodo.15719919. Concept DOI
    10.5281/zenodo.5882881.
  - Record 5901804 is the restricted v3 from 2022 and is not anonymised. Its `/latest` link resolves to v7.
  - Published 2025-06-23. Assignees, creators, reporters, comment and change authors are replaced by UUID4 masks.
  - Contents: 16 public Jira repositories, 1,822 projects, 2.7M issues, 32M changes, 9M comments, 1M links.
- **File:** `2025-06-23 ThePublicJiraDataset.zip`, 5.8 GB. It contains a MongoDB dump plus the authors' download and
  interpretation scripts.
- **Checksum:** md5 `02f85309d966092ea130ca0797aea795`, taken from the Zenodo file listing. The job re-reads it from
  `https://zenodo.org/api/records/15719919` (`files[].checksum`) and aborts on any mismatch.
- **Licence: Creative Commons Attribution 4.0 International (CC BY 4.0)**, as stated on the Zenodo record.
  - **Commercial use is allowed** with attribution. There is no non-commercial or research-only term on the record.
  - Attribution: cite the MSR 2022 paper and the DOI in MODEL_CARD §7 and on the product's about/licences page.
  - Residual risk: the issue text comes from 16 public Jira instances, each with its own terms. We ship only derived
    numeric weights (no text and no issues), which keeps that risk low. A legal sign-off is still open (7.3).
- **TAWOS is excluded.** Its README says it is "for research purposes only", which conflicts with a sold product
  (https://github.com/SOLAR-group/TAWOS). It is never downloaded, used for training, or used for evaluation.

### 3.2 Mapping Jira fields to Reckon features

| Reckon | Jira (as of `t0`, rebuilt from `changelog.histories`) |
|---|---|
| workspace | one Jira project (`fields.project.key`) |
| project (F2) | a fix version (`fields.fixVersions[]`) with at least 30 issues and a `releaseDate` |
| person | `fields.assignee` (masked UUID); only the assignee at `t0` |
| started | first change of `status` into a status whose category is `indeterminate` |
| completed | last change into category `done` with `resolution` in {Fixed, Done, Resolved, Complete, Implemented} |
| cancelled | done with resolution in {Won't Fix, Won't Do, Duplicate, Invalid, Incomplete, Cannot Reproduce, Not A Problem} |
| review bounce | change from a status whose name contains "review" to a non-done status (25.7) |
| re-open | change from category `done` to any other category |
| points | the story points custom field, found per repository by field name ("Story Points", "Story point estimate"); its value at `t0` from the changelog |
| hours | `timeoriginalestimate / 3600` at `t0` |
| category | `fields.issuetype.name` |
| dependencies | `issuelinks` of type "Blocks" |
| due date | `fields.duedate` at `t0` (for the 19.1 Brier score only) |

If a repository's statuses carry no category, map them by name. "Open", "To Do", "Backlog", "New" -> new;
"In Progress", "In Development", "In Review", "Patch Available" -> indeterminate; "Resolved", "Closed", "Done" -> done.
Unmapped names are logged and their issues dropped.

### 3.3 Filtering

- Drop the following:
  - issues created and resolved within 60 seconds (bulk imports)
  - `cycle_wd > 400`, or a completion before the start
  - sub-tasks (their parent is the work item, 3.1)
  - issues never started
  - assignees with more than 30 completions on one day (bots or bulk closes)
- Keep a workspace (Jira project) only if it has at least 200 completed, started issues. Keep a fix version for F2
  only if it has at least 30 issues and at least 3 origins.
- Use UTC dates and a Mon-Fri calendar with no holidays.
- Report the counts removed by each rule.

### 3.4 Leakage rules (enforced in code and tested)

1. Every feature is a function of changelog events with timestamp before `t0`. Field values are replayed from the
   changelog, never read from the final `fields`. This matters because points, resolution and status are often edited
   after completion.
2. Person pace, throughput, rework rate and pools use only tasks **completed before `t0`**.
3. Splits are by time (rolling origin) and, for the global model, also by repository: never random K-fold.
4. Hyperparameters and `lambda` are chosen inside the training window only.
5. Each conformal calibration set is strictly older than its test window.
6. Tasks still open at the dataset's end are censored. They are excluded from scoring and counted. For F1 the 19.1
   baseline gets them as censored observations, as in the product.
7. A unit test builds a feature at `t0` twice, once with and once without all later events, and asserts equality.

## 4. Cloud training environment

### 4.1 Machine and packages

- **CPU job:** Ubuntu 24.04, 16 vCPU, 64 GB RAM, 400 GB SSD. The restored Mongo database is several times the zip.
- **Optional GPU job, for DL-T only:** 1 x L4 or A10 (24 GB).
- MongoDB 7.0 server and `mongodb-database-tools` 100.10, Node 22 with `npx pnpm`, Python 3.12.
- `ml/requirements.txt`, pinned:

  ```
  numpy==2.2.6
  pandas==2.2.3
  scipy==1.15.3
  scikit-learn==1.6.1
  lightgbm==4.6.0
  pymongo==4.13.0
  pyarrow==20.0.0
  ```

- `ml/requirements-dl.txt`: `torch==2.7.0` and `transformers==4.52.4`.

### 4.2 Steps

Scripts go in a new `ml/` directory. It is cloud only and never imported by the app.

```
python3.12 -m venv .venv && . .venv/bin/activate && pip install -r ml/requirements.txt
bash ml/00_fetch.sh            # curl -L "https://zenodo.org/records/15719919/files/2025-06-23%20ThePublicJiraDataset.zip?download=1"; md5 check vs API
bash ml/01_restore.sh          # unzip to data/raw (own dir); mongorestore into a local mongod (dump format and DB name logged; paper: DB "JiraRepos", one collection per repository)
python -I ml/02_extract.py     # Mongo -> data/issues.parquet + data/events.parquet (status/points/assignee/resolution changes), filters 3.3, report counts
python -I ml/03_synthetic.py   # harness check: known-truth generator (heterogeneous people, regime shifts, heavy tails, true weights != §25); must recover truth
python -I ml/04_features.py    # rolling-origin feature tables, leakage test 3.4.7
npx pnpm --filter @reckon/metrics exec tsx ../../ml/05_mc_baseline.ts   # real engine MC per F2 origin (runs=2000), 16 workers
python -I ml/06_train.py       # F1-L, F1-G, F2-L, F2-G, D, D-J; conformal; per-repository folds
python -I ml/07_backtest.py    # section 5 tables -> ml/out/BACKTEST_ML.md (appended to math-ref/BACKTEST.md by the mathematician)
python -I ml/08_export.py      # winners only -> packages/metrics/models/*.json + goldens
# optional: pip install -r ml/requirements-dl.txt && python -I ml/09_dl_challenger.py
```

**Expected compute (CPU job about 8-12 h, about $30-60 on demand; GPU job about 6 h):**

| Step | Time |
|---|---|
| Fetch | about 15 min |
| Restore | 1-3 h |
| Extract | 2-3 h |
| MC baselines | 2-4 h over about 20k origins |
| Linear fits | minutes |
| LightGBM | about 1 h (19 levels x folds) |

### 4.3 Artefact format (no new runtime dependency)

- One JSON file per accepted model in `packages/metrics/models/`: `task-duration.v1.json`, `project-finish.v1.json`,
  `effort-weights.v1.json`. Each is at most 2 MB, is committed, and is loaded with a plain `import`.
- Schema `reckon.model.v1`:
  - `{schema, kind, version, feature_version, spec_version, created`
  - `trained_on {dataset, record, md5, repositories, n}`
  - `features [{name, transform, mean, sd}]`
  - `family ("linear" | "gbm")`
  - `coef[]` or `trees [{tau, nodes: {feature[], threshold[], left[], right[], value[]}}]`
  - `residual_q {tau: v}`, `conformal {tau: s}`, `bounds`, `metrics`, `licence: "CC BY 4.0", attribution}`
- For GBM, LightGBM `dump_model()` output is flattened into those arrays. Missing values go left, as LightGBM's
  default; the export asserts that.
- TypeScript inference in `packages/metrics/src/learned.ts`:
  - a dot product, or about 40 lines of tree walking, then interpolation of the quantiles
  - Python reference in `math-ref/learned.py`
  - 50 golden feature vectors per model, matching to 1e-9 relative (floats, not rationals; the tolerance is stated in
    MATH_SPEC §27)
- D weights are exported as exact rationals (`"n/40"`), so §25 stays exact.

## 5. Evaluation and acceptance

- **Rolling origin:**
  - Origins every 20 wd per workspace, starting once the workspace has 6 months of history.
  - Training data is everything resolved before the origin.
  - F1 test set: tasks started in `[origin, origin + 20 wd)`.
  - F2 test set: every open fix version at that origin.
  - D test set: the newest 20% of each workspace's eligible tasks.
- **Global model:** leave-one-repository-out (16 folds) combined with the time split.
- **Synthetic generator:** a harness check before Jira. With true weights equal to §25, D must tie within 1% MAE.
- **Scores:**
  - CRPS (T19)
  - pinball at 0.5 / 0.8 / 0.85 / 0.95
  - coverage at 50 / 80 / 95 (and 85), with the mean P50-P95 width for sharpness
  - for F1, Brier of the chance by the due date against Kaplan-Meier
  - for D, MAE of `ln(cycle / pace)` and the Spearman correlation between predicted effort and observed `cycle / pace`
- **Uncertainty:** a 90% cluster bootstrap over workspaces (1,000 resamples) of every paired difference.
- **Acceptance.** All of these must hold on held-out data:

| Model | Must beat | Thresholds |
|---|---|---|
| F1 | 19.2 empirical quantiles | CRPS at least 5% lower, with the 90% CI of the difference below 0. Coverage within ±3 points of nominal at 50/80/95 after conformal. Brier not worse than Kaplan-Meier. CRPS worse by more than 10% in at most 25% of repositories. |
| F2 | MC x 9/8, and MC x the workspace factor where it exists | CRPS at least 5% lower, with the CI below 0. P85 coverage in [82%, 90%]. Mean P85 not more than 10% later than MC x 9/8 at equal coverage. |
| D | published §25 weights | MAE at least 3% lower, with the CI below 0. Spearman not lower by more than 0.01. Synthetic no-harm check passes. |
| DL-T | best F1 | the F1 thresholds, plus owner approval of a runtime dependency |

- Between F1-L and F1-G, take the simpler model (F1-L) unless G passes against L too.
- The decision table and its numbers go into BACKTEST.md. DECISIONS.md gets one line per model, written by the
  manager.

## 6. In-app lifecycle

### 6.1 Where it plugs in

Every hook is optional. Without a model, every output stays byte-identical to today and every existing golden is
unchanged.

- **F1** goes into 19.1 and 19.2 as `settings.learned.task_duration`.
- **F2** applies a new quantile map to the MC output in 7.3 and 7.4, labelled in the "how is this calculated" panel.
- **D** replaces the ratios of 25.3 (`ctx.weights`).

### 6.2 Retraining and the global prior

- New pg-boss queue `models.retrain`, weekly at Sunday 03:00 UTC, singleton per workspace. It is also triggered by a
  drift alarm or a `spec_version` change.
- It runs in Node with no Python. The global artefact is fixed. Per workspace the job fits only closed-form parts:
  - a ridge offset on top of the global prediction (shrunk to 0, so it falls back to the global prior)
  - the CQR shifts
  - the D ridge toward the global (or §25) weights
  - the 7.6 factor for F2

### 6.3 Minimum data and fallback

| Kind | Minimum before a workspace fit is used | Below it |
|---|---|---|
| F1 | 200 completed, started tasks in 365 days, from at least 5 people; 100 more for calibration | global F1 with global CQR if F1 was accepted, else 19.1/19.2 |
| F2 | 30 resolved forecasts from 5 projects (as 7.6) | global F2 if accepted, else MC x 9/8 |
| D | 150 solo, rated, finished tasks; at least 5 people with at least 5 tasks each | §25 published weights (or D-J if accepted) |

**Per-workspace gate:** fit on the oldest 80% and score on the newest 20%. Activate only if the fit beats the
fallback by at least 2% CRPS or MAE, with coverage within ±5 points. Otherwise store it as `rejected` with the
numbers.

### 6.4 Versioning (migration `0020_model_versions.sql`)

```sql
CREATE TABLE model_versions (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('task_duration','project_finish','effort_weights')),
  version integer NOT NULL,
  status text NOT NULL CHECK (status IN ('candidate','active','rejected','retired','insufficient_data')),
  global_artefact text NOT NULL,        -- "task-duration.v1.json@sha256:…" or "none"
  feature_version text NOT NULL,
  spec_version text NOT NULL,
  trained_at timestamptz NOT NULL DEFAULT now(),
  data_from date, data_to date,
  n_train integer NOT NULL, n_holdout integer NOT NULL,
  params jsonb NOT NULL,                -- workspace-level only; never person ids
  holdout jsonb NOT NULL,               -- learned vs fallback scores
  drift jsonb,
  reason text,
  CONSTRAINT model_versions_ws_kind_version_key UNIQUE (workspace_id, kind, version)
);
CREATE UNIQUE INDEX model_versions_one_active ON model_versions (workspace_id, kind) WHERE status = 'active';
CALL public.reckon_apply_security();   -- forced RLS + workspace_isolation, like every workspace table
```

Also add `QUEUE.modelsRetrain` in `apps/web/src/db/queues.ts`, and a Drizzle table in `src/db/schema/scoring.ts`.
Keep the last 10 versions per kind.

### 6.5 Drift checks (weekly, inside the retrain job)

- **Outcome drift:** over the last 100 resolved predictions, P80 coverage outside [70%, 90%], or CRPS above the
  fallback's on the same tasks, triggers this:
  - status becomes `retired` with reason `drift`
  - the workspace falls back at once
  - a retrain is queued
- **Input drift:** a population stability index above 0.25 on any feature, compared with the training window, queues
  a retrain.

### 6.6 Privacy

- A workspace model is trained only on its own rows, inside its RLS transaction. The global model is trained only on
  public data. No customer data enters the global model; doing so would need a separate owner decision and customer
  opt-in.
- No per-person model and no person coefficient is stored. Person pace is computed at inference from that person's
  own history.
- A forecast that uses person pace is returned only to that person and to the project's leads and founders. Every
  other viewer gets the person-neutral forecast (pace term 0), so one person's speed never shows up in another
  member's view.
- Learned forecasts never feed a score. Learned D weights enter §25 only inside the bounds in 2.3.

## 7. Rollout, risks and open questions

### 7.1 Rollout order

1. Owner approves the download and the cloud budget.
2. Run the synthetic harness.
3. Run the Jira backtest.
4. The mathematician reviews it, and the senior engineer reviews the code.
5. Export winners only, with spec sections (MATH_SPEC §27, MODEL_CARD §7, RESEARCH `## AI`).
6. Implement TypeScript inference with goldens, the migration and the retrain job.
7. Ship behind the automatic per-workspace gate. The panel says "learned from N of your tasks" or "default".
8. Watch drift for 4 weeks.

### 7.2 Risks

- **Domain shift:** open-source software issues are not design, video or ops work. The per-workspace gate keeps a
  wrong global prior from going live, but the global prior may be useless for non-software workspaces.
- Story point fields and status workflows vary by repository (mapping errors).
- Cycle time includes waiting time (25.4).
- Small workspaces never reach the minimums, so most customers keep today's methods at first.

### 7.3 Open questions for the owner

1. Approval to download (5.8 GB) and to spend about $60-100 of cloud compute.
2. Legal sign-off on the CC BY 4.0 attribution text and on deriving weights from third-party issue content.
3. If DL wins, may we add onnxruntime as a runtime dependency?
4. Is cross-customer pooling ever wanted? The default is no.
