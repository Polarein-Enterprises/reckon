"""Round 2 progress snapshot built from whatever round-2 results exist (search, CV, fresh holdout, F2).
Usage: python ml/snaps/s07_r2.py <name> <percent> "<analysis line>|<analysis line>..." "<next step>"
"""
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from progress import snapshot  # noqa: E402
from r2.common import ALL, FEATURES, OUT  # noqa: E402

NICE = dict(SizeMedian="Reckon current (median by size)", Ridge="Ridge", LGBMQ="LightGBM quantile (round 1)",
            AFT="Hier. AFT (survival)", LGBM="LightGBM tuned", XGB="XGBoost tuned", Cat="CatBoost tuned",
            XGBAFT="XGBoost AFT (survival)", RealMLP="RealMLP", TabMModel="TabM", FTT="FT-Transformer",
            AutoGluon="AutoGluon")
BASE = {"SizeMedian", "Ridge"}


def state(name, pct, analysis, nxt):
    metrics, baselines, rows = {}, {}, 0
    fr = os.path.join(OUT, "f1_fresh.json")
    if os.path.exists(fr):
        res = json.load(open(fr))
        for m, r in res["fresh"].items():
            s, u = r["seen"], r["unseen"]
            row = {"unseen wd": u["MAE_wd"], "unseen log": u["logMAE"], "seen wd": s["MAE_wd"],
                   "seen log": s["logMAE"], "cov80 u": u["cov_P10_P90"], "cov85 u": u["cov_P85"],
                   "n u": u["n"]}
            (baselines if m in BASE else metrics)[NICE.get(m, m)] = row
        title = "fresh holdout"
        rows = res["rows"]["fit"]
    else:
        cvs = {}
        for f in glob.glob(os.path.join(OUT, "cv_*_cv*.json")):
            r = json.load(open(f))
            cvs.setdefault(r["model"], []).append(r)
        srch = {}
        for f in glob.glob(os.path.join(OUT, "search_*.json")):
            r = json.load(open(f))
            srch[r["model"]] = r
        for m in sorted(set(cvs) | set(srch), key=lambda k: list(NICE).index(k) if k in NICE else 99):
            row = {}
            if m in cvs:
                c = cvs[m]
                row["cv u log"] = sum(r["val_unseen"]["logMAE"] for r in c) / len(c)
                row["cv s log"] = sum(r["val_seen"]["logMAE"] for r in c) / len(c)
                row["cv u wd"] = sum(r["val_unseen"]["MAE_wd"] for r in c) / len(c)
                row["cv cov80"] = sum(r["val_unseen"]["cov_P10_P90"] for r in c) / len(c)
                row["folds"] = len(c)
            if m in srch:
                row["search"] = srch[m]["best"]["score"]
                row["trials"] = len(srch[m]["trials"])
                row["best it"] = srch[m]["best"]["best_iter"]
            (baselines if m in BASE else metrics)[NICE.get(m, m)] = row
            rows = max(rows, max([r["rows"]["fit"] for r in cvs.get(m, [])] or [0]))
    imp_path = os.path.join(OUT, "importance.json")
    imp = json.load(open(imp_path)) if os.path.exists(imp_path) else {}
    grp = {f: g for g, fs in FEATURES.items() for f in fs}
    variables = []
    for f in sorted(ALL, key=lambda f: -imp.get("share", {}).get(f, 0)):
        variables.append(dict(name=f, group=grp.get(f, ""), weight=imp.get("share", {}).get(f),
                              kind=("perm." if "permutation" in imp.get("kind", "") else imp.get("kind", "pending")[:10]), source="real"))
    return dict(stage=f"ROUND 2 - {name}", percent=pct, rows_used=rows or None, data_label="real", metrics=metrics,
                baselines=baselines, variables=variables, analysis=analysis, next_step=nxt)


if __name__ == "__main__":
    s = state(sys.argv[1], float(sys.argv[2]), sys.argv[3].split("|"), sys.argv[4] if len(sys.argv) > 4 else None)
    png, js = snapshot(s, "r2_" + sys.argv[1].lower().replace(" ", "_").replace(",", "")[:30])
    print(png)
    print(json.dumps({k: s[k] for k in ("stage", "percent", "rows_used", "data_label", "metrics", "baselines")}, default=float))
