"""D: learn the per-scope-level effort ratio from REAL Jira story points (ML_PLAN 2.3; only b_s is pretrainable).

Map points -> scope 1,2,3,3,4,5 for 1,2,3,5,8,13+ (0 / 0.5 dropped). Model on solo, finished, started tasks:
    ln cycle = a_person + b_s (scope - 3) + e     (person fixed effect removed by within-person demeaning)
Ridge toward the published prior ln(5/2) (penalty lambda chosen by time-split CV inside the training window),
bounded to [2, 3] per ML_PLAN. Train t0 < 2019-01-01, test t0 in 2019 (same split as F1).
Score: MAE of within-person demeaned ln cycle, and Spearman of predicted effort vs cycle/pace.
"""
import json
import os
import sys

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

HERE = os.path.dirname(os.path.abspath(__file__))
T_VAL, T_CUT, T_END = map(pd.Timestamp, ["2017-07-01", "2019-01-01", "2020-01-01"])
PRIOR = np.log(2.5)


def scope_of(p):
    return np.select([p == 1, p == 2, p == 3, p == 5, p == 8, p >= 13], [1, 2, 3, 3, 4, 5], default=np.nan)


def prep(d, pace_from):
    d = d.copy()
    d["scope"] = scope_of(d.points.round(1))
    d = d[d.scope.notna() & d.event]
    d["y"] = np.log(d.cycle_wd)
    d["x"] = d.scope - 3
    # person pace = mean residual over the person's TRAINING tasks only (>= 5), so test rows never set their pace
    pf = pace_from.copy()
    pf["scope"] = scope_of(pf.points.round(1))
    pf = pf[pf.scope.notna() & pf.event]
    pf["y"] = np.log(pf.cycle_wd)
    pf["x"] = pf.scope - 3
    cnt = pf.groupby("person").size()
    ok = cnt[cnt >= 5].index
    d = d[d.person.isin(ok)]
    return d, pf[pf.person.isin(ok)]


def fit_b(tr, lam):
    yc = tr.y - tr.groupby("person").y.transform("mean")
    xc = tr.x - tr.groupby("person").x.transform("mean")
    n = len(tr)
    return float(((xc * yc).sum() + lam * n / 100 * PRIOR) / ((xc ** 2).sum() + lam * n / 100))


def evaluate(te, tr, b):
    a = (tr.y - b * tr.x).groupby(tr.person).mean()  # person intercept from training only
    pred = te.person.map(a) + b * te.x
    err = np.abs(te.y - pred)
    pace = np.exp(te.person.map(a))
    return dict(n=int(len(te)), MAE_log=float(err.mean()), MAE_wd=float(np.mean(np.abs(np.exp(pred) - te.cycle_wd))),
                spearman=float(spearmanr(np.exp(b * te.x), te.cycle_wd / pace).statistic) if b != 0 else None)


def main():
    df = pd.read_parquet("data/tasks.parquet")
    train_all = df[(df.t0 < T_CUT) & (df.done < T_CUT)]
    test_all = df[(df.t0 >= T_CUT) & (df.t0 < T_END)]
    # lambda by time-split CV inside the training window
    fit_part = train_all[train_all.t0 < T_VAL]
    val_part = train_all[train_all.t0 >= T_VAL]
    vf, ff = prep(val_part, fit_part)
    cv = {}
    for lam in [1, 3, 10, 30, 100, 300]:
        lam_eff = max(lam, 10)
        b = fit_b(ff, lam_eff)
        cv[lam] = dict(b=b, **evaluate(vf, ff, b))
    lam = min(cv, key=lambda k: cv[k]["MAE_log"])
    te, tr = prep(test_all, train_all)
    b_raw = fit_b(tr, max(lam, 10))
    b = float(np.clip(b_raw, np.log(2), np.log(3)))
    ratio = np.exp(b)
    snapped = round(ratio * 40) / 40
    res = dict(n_train=int(len(tr)), people=int(tr.person.nunique()), lambda_cv=cv, lambda_chosen=lam,
               b_learned=b_raw, ratio_learned_unbounded=float(np.exp(b_raw)), ratio_bounded=float(ratio),
               ratio_snapped_n_over_40=f"{int(round(ratio * 40))}/40",
               test={"learned": evaluate(te, tr, np.log(snapped)), "published 5/2": evaluate(te, tr, PRIOR),
                     "no size (b=0)": evaluate(te, tr, 0.0)},
               unbounded_ratio_note="Within-person, one scope level multiplies cycle time by exp(b_learned).")
    L, P = res["test"]["learned"], res["test"]["published 5/2"]
    res["ship"] = bool(L["MAE_log"] <= P["MAE_log"] * 0.97 and (L["spearman"] or 0) >= (P["spearman"] or 0) - 0.01)
    json.dump(res, open(os.path.join(HERE, "out", "d_results.json"), "w"), indent=1)
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
