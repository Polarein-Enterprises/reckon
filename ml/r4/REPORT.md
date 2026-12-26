# Round 4: readiness check, 2021 forward test, retraining (25 Dec 2026)

All numbers are REAL (Public Jira Dataset v7, CC BY 4.0). Nothing here is trained on or scored against synthetic data,
TAWOS, Deep-SE or ApacheJIT. Reckon's own data was not reachable, so none of this is measured on Reckon customers.

## 1. What the readiness check found

| Problem | Effect | Fix |
|---|---|---|
| Finish-date model is linear and extrapolated without limit | A project finishing ~100 items a day with 2,000 open got P95 = 180 million working days; the date overflowed and `computeProjectMetrics` threw `RangeError: Invalid time value` (bench project, 20,000 tasks) | Inputs clipped to the range of the fitted releases (27.1.2); a corrected run past the 2,000-day horizon counts as beyond the horizon (27.1.3) |
| Ageing model rescanned the workspace for every open task | 10,000 tasks: 1,872 ms (factor method 287 ms) | Indexes (memoised team sums, per-person lists, binary-search counts); same results. 10,000 tasks: 59 ms; 20,000: 169 ms |
| Duration model extrapolated too | none seen, same risk | Ridge inputs clipped to the fitted range (27.2.2) |
| Learned P85 for tasks is too narrow in new workspaces | 2021, unseen workspaces: P85 covered 80% of finished tasks, 75% counting tasks still open at the dump (target 85%) | New-workspace offset on the P85 shift, chosen on 2020 (section 4) |

Clip or fall back? On the out-of-range origins (2 in 2020, 2 in 2021) clipping scored better than falling back to
Monte Carlo x 9/8 (P85 pinball over all origins: 2020 21.04 vs 22.76; 2021 15.14 vs 15.27). The engines clip.

## 2. Method (pre-registered in `ml/r4/20_r4.py` before any 2021 number was computed)

- Production models are fitted on all data, so they cannot be tested on 2021. The test refits the production
  **recipe** on data before 2021 (seen workspaces only) and scores it on 2021, a year no earlier round used.
- Challenger picked on 2020 only. Scored on 2021 once.
- Replace production only if the challenger's 90% workspace-cluster bootstrap CI vs production is entirely below 0
  and its P85 coverage is not further from 85%.

## 3. Results

### Task duration (F1), tasks started 2021-01-01 to 06-30 in 28 unseen workspaces, finished (n = 2,556)

| Method | MAE (wd) | Median AE | log MAE | P85 coverage | within 50% |
|---|---|---|---|---|---|
| Current: median by size | 15.99 | 5.00 | 1.232 | 0.923 | 0.281 |
| Round-3 production: ridge | 15.80 | 4.32 | 1.172 | 0.804 | 0.286 |
| **Ridge + LightGBM blend (challenger)** | **15.64** | 4.69 | **1.143** | 0.809 | **0.295** |

Selection on 2020 (unseen, n = 5,123): blend 19.57, ridge 19.91, LightGBM 19.96, current 20.99 MAE.

90% CIs on 2021: blend minus ridge MAE [-0.37, -0.04], log MAE [-0.043, -0.017]: **blend replaces ridge**.
Blend minus current MAE [-0.68, -0.10] (ridge alone did not clear this: [-0.53, +0.15]); log MAE [-0.146, -0.048].
Trade-off, stated plainly: the blend's median absolute error is higher than ridge's (4.69 vs 4.32); its mean and log
errors are lower.

### Finish date (F2), 189 forecast origins in 2021 (140 releases, 22 in unseen workspaces)

| Method | P85 pinball | P85 coverage | P50 MAE (wd) | P50 median AE |
|---|---|---|---|---|
| Current: Monte Carlo x 9/8 | 23.58 | 0.646 | 65.9 | 40.9 |
| **Round-3 production: linear quantile regression (clipped)** | **15.14** | 0.947 | **27.8** | **15.9** |
| LightGBM quantile (challenger, best on 2020: 19.44 vs 21.04) | 18.97 | 0.952 | 26.6 | 18.0 |

CIs: production minus current pinball [-11.7, -5.5], P50 AE [-47.1, -30.3]; challenger minus production
[+3.0, +4.7] (worse). **Production stays.** Unseen workspaces only: pinball 11.6 vs current 17.6, coverage 0.955 vs 0.727.
Caveat: a 2021 release had to finish before the dump (Jan 2022) to be scored, so the sample leans to short releases
and coverage looks higher than it will be.

## 4. New-workspace calibration (after the decision; `ml/r4/22_new_workspace_calibration.py`)

The conformal shifts come from the newest months of workspaces the model was fitted on; a new workspace's errors are
larger, and every Reckon customer is a new workspace. An offset on the P85 shift was chosen on 2020 unseen workspaces
so coverage there (open tasks counted half if not yet past the bound) is 85%: **+0.605** on the log scale.

| P85 coverage, unseen workspaces | 2020 (chosen here) | 2021 (check) |
|---|---|---|
| Before (finished + open) | 0.773 | 0.746 |
| After | 0.850 | 0.824 |
| Current method | | 0.851 |

The 2021 gap had been seen before this step, so 2021 is a check here, not an untouched test. The same offset on P50
(+0.22) would have fixed P50 coverage (0.45 -> 0.49) but raised its error on finished 2021 tasks (MAE 15.64 -> 15.81),
so P50 is left as fitted.

## 5. Engine fidelity

- The 617 LightGBM trees are exported to `models.json` and walked by both engines (27.2.2); the export asserts the walk
  equals LightGBM on 3,000 tasks (difference 0.0).
- Inputs to the trees are snapped to a 2^-20 grid: V8's and glibc's `log` sometimes differ in the last bit, and a split
  is a step (the first cross-check without the snap had 3 of 8,599 cases differ by 1 day). The snap moved 0.5% of
  centres, by 0.01 on average; log MAE on the affected tasks 1.1908 -> 1.1913.
- Python/TypeScript cross-check: 300 random projects, 8,599 cases, every case deep-equal.

## 6. What this does not show

- Nothing is measured on Reckon data. Jira tasks are a stand-in for Reckon tasks; a pilot on real Reckon projects,
  with these forecasts logged next to what then happened, is the real test.
- The 2021 finish-date sample is biased to short releases (section 3).
- The task P50 still under-covers in new workspaces (about 45-48% of tasks finish by it).
