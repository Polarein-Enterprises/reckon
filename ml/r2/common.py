"""Round 2 shared design: splits, conformal intervals, metrics, run log.

Why a new design: round 1's test sets (t0 in 2019) were already looked at, so round 2 selects by
cross-validation and scores ONE fresh holdout that no earlier run has scored.

  UNSEEN workspaces  : sha256("r2|" + ws) % 5 == 0  -> never used for fitting, tuning or selection in round 2
  SEARCH split       : fit t0 < 2017-07-01 (cv-groups 0,1), val t0 in [2017-07-01, 2018-01-01) done by 2018-07-01
                       (seen = groups 0,1; unseen = group 2). Hyper-parameter search only.
  CV folds (k=0,1,2) : cut c_k in {2018-01-01, 2018-07-01, 2019-01-01}; fit on t0 < c_k from cv-groups != k,
                       outcomes observed up to c_k; validate on t0 in [c_k, c_k + 6 months) done by c_k + 12 months,
                       seen = groups != k, unseen = group k. Model-family selection only.
  FRESH holdout      : fit on all non-UNSEEN workspaces, t0 < 2020-01-01 (outcomes up to 2020-01-01);
                       score once on t0 in [2020-01-01, 2021-01-01) finished by the dump (2022-01-05):
                       seen workspaces and UNSEEN workspaces.
Inside every fit, an 'inner' slice (t0 in [cut - 12 mo, cut - 6 mo), done by cut, not used for fitting) is used for
early stopping and for the split-conformal interval shifts.
"""
from __future__ import annotations

import hashlib
import json
import os
import time

import numpy as np
import pandas as pd
import importlib.util

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location("feat", os.path.join(HERE, "04_features.py"))
feat = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(feat)
FEATURES, ALL = feat.FEATURES, feat.ALL_FEATURES

OUT = os.path.join(HERE, "out", "r2")
os.makedirs(OUT, exist_ok=True)
RUNLOG = os.path.join(OUT, "runs.jsonl")
TAUS = [0.1, 0.5, 0.85, 0.9]
SEED = 20261222
M6 = pd.DateOffset(months=6)
M12 = pd.DateOffset(months=12)
CV_CUTS = [pd.Timestamp(x) for x in ("2018-01-01", "2018-07-01", "2019-01-01")]
SEARCH_CUT = pd.Timestamp("2017-07-01")
FINAL_CUT = pd.Timestamp("2020-01-01")
FRESH_END = pd.Timestamp("2021-01-01")


def _h(s):
    return int(hashlib.sha256(s.encode()).hexdigest(), 16)


def load():
    df = pd.read_parquet(os.path.join(os.path.dirname(HERE), "data", "tasks.parquet"))
    wsl = df.ws.unique()
    unseen = {w for w in wsl if _h("r2|" + w) % 5 == 0}
    grp = {w: _h("cv|" + w) % 3 for w in wsl}
    df["unseen_r2"] = df.ws.isin(unseen)
    df["cvg"] = df.ws.map(grp)
    return df


def observe(d, cut):
    """Outcome as known at `cut` (right-censored at cut)."""
    d = d[d.t0 < cut].copy()
    seen = d.event & (d.done < cut)
    age = np.maximum(1, feat.wd(d.t0, pd.Series(cut, index=d.index)))
    d["y_obs"] = np.where(seen, d.cycle_wd, age).astype(float)
    d["ev_obs"] = seen.to_numpy()
    return d


def make_fit(pool, cut):
    """Training frame (censored at cut) and the inner slice for early stopping / conformal."""
    d = observe(pool, cut)
    inner_mask = (d.t0 >= cut - M12) & (d.t0 < cut - M6) & d.ev_obs
    return d[~inner_mask.to_numpy()], d[inner_mask.to_numpy()]


def make_val(pool, lo, hi, observed_until):
    v = pool[(pool.t0 >= lo) & (pool.t0 < hi)]
    return v[v.event & (v.done < observed_until)].copy()


def splits(df):
    """Yield (name, fit_pool_rows, val_seen, val_unseen, cut). Never touches UNSEEN workspaces or the fresh window."""
    base = df[~df.unseen_r2 & (df.t0 < FINAL_CUT)]
    out = []
    fp = base[base.cvg != 2]
    out.append(("search", fp, make_val(base[base.cvg != 2], SEARCH_CUT, SEARCH_CUT + M6, SEARCH_CUT + M12),
                make_val(base[base.cvg == 2], SEARCH_CUT, SEARCH_CUT + M6, SEARCH_CUT + M12), SEARCH_CUT))
    for k, c in enumerate(CV_CUTS):
        tr = base[base.cvg != k]
        out.append((f"cv{k}", tr, make_val(tr, c, c + M6, c + M12),
                    make_val(base[base.cvg == k], c, c + M6, c + M12), c))
    return out


def fresh(df):
    tr = df[~df.unseen_r2]
    v = df[(df.t0 >= FINAL_CUT) & (df.t0 < FRESH_END) & df.event]
    return tr, v[~v.unseen_r2].copy(), v[v.unseen_r2].copy()


# ------------------------------------------------------------------ intervals and metrics
def conformal(center_inner, y_inner_log, q_inner=None):
    """Shift per quantile so that the inner slice is covered at each tau (split conformal / CQR)."""
    out = {}
    for t in TAUS:
        base = center_inner if q_inner is None else q_inner[t]
        r = np.sort(np.asarray(y_inner_log) - np.asarray(base))
        n = len(r)
        k = min(n - 1, max(0, int(np.ceil((n + 1) * t)) - 1))
        out[t] = float(r[k])
    return out


def quantiles(center, shifts, q=None):
    m = np.column_stack([(center if q is None else q[t]) + shifts[t] for t in TAUS])
    m = np.sort(m, axis=1)
    return {t: m[:, i] for i, t in enumerate(TAUS)}


def pinball(y, q, t):
    d = y - q
    return float(np.mean(np.maximum(t * d, (t - 1) * d)))


def metrics(y_wd, qlog):
    y = np.asarray(y_wd, float)
    q = {t: np.exp(qlog[t]) for t in TAUS}
    e = q[0.5] - y
    return dict(n=int(len(y)), logMAE=float(np.mean(np.abs(np.log(y) - qlog[0.5]))),
                MAE_wd=float(np.mean(np.abs(e))), MedAE_wd=float(np.median(np.abs(e))),
                within50=float(np.mean(np.abs(e) <= 0.5 * y)), pinball50=pinball(y, q[0.5], .5),
                pinball85=pinball(y, q[0.85], .85),
                cov_P10_P90=float(np.mean((y >= q[0.1]) & (y <= q[0.9]))), cov_P85=float(np.mean(y <= q[0.85])),
                width_P10_P90_log=float(np.mean(qlog[0.9] - qlog[0.1])))


def cluster_boot_diff(ws, ae_a, ae_b, n=2000, seed=SEED):
    """90% CI of mean|err_a| - mean|err_b| resampling workspaces (projects)."""
    rng = np.random.default_rng(seed)
    d = pd.DataFrame(dict(ws=np.asarray(ws), a=np.asarray(ae_a), b=np.asarray(ae_b)))
    g = d.groupby("ws")
    sa, sb, cnt = g.a.sum().to_numpy(), g.b.sum().to_numpy(), g.size().to_numpy()
    k = len(cnt)
    idx = rng.integers(0, k, (n, k))
    diffs = (sa[idx].sum(1) - sb[idx].sum(1)) / cnt[idx].sum(1)
    return [float(np.quantile(diffs, .05)), float(np.quantile(diffs, .95))]


def runlog(**rec):
    rec.setdefault("time", time.strftime("%Y-%m-%dT%H:%M:%S"))
    with open(RUNLOG, "a") as f:
        f.write(json.dumps(rec, default=float) + "\n")
