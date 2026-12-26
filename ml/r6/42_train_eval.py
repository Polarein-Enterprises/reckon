"""Round 6, step 2: test Reckon on every Polarein Notion task table, and train on them (REAL data, small).

Data: data/notion/v2/tasks_inferred.json from 41_infer_start.py (start dates inferred, tiers A/B).
Every forecast uses only what was known on the task's start day: models are refitted, for each start day, on the
tasks finished before it (walk-forward). Test tasks: finished tasks that started on or after TEST_FROM, so that every
fitted model has at least a month of history. Label: working days in [start, finish] (Mon-Sat), same day = 1, the
engine's 19.2 convention.

Methods compared (P50 and P85, whole working days):
  engine_1.7.0     Reckon as shipped: learned model + track-record switch (27.2.4)
  engine_learned   the learned model alone (switch off)
  engine_factor    the size-class sample (19.2)
  naive_1          P50 = 1 day; P85 = 85th percentile of all earlier finished tasks (a baseline, not a product)
  owner_history    shrunk median of the owner's earlier tasks (k = 5 toward the workspace)
  notion_ridge     ridge on log days, Notion features only; P50/P85 = fit + residual quantiles of the training set
  notion_stack     notion_ridge plus the Jira-trained model's centre as a feature (Jira prior, Polarein fit)
  notion_gbm       LightGBM quantile regression (alpha .5 and .85), Notion features + centre, small trees
Features (all known on the start day): role, level (from People & Roles), owner, owner's open tasks on the start
day, owner's and project's past durations (shrunk), priority, delivery phase, origin, title words, description and
UAT length, blocker note, due date set, planned working days to the due date, project. Not usable: rating (CA),
rework and KPI are empty on every row; Comments / Evidence is written after delivery (left out: leakage).

Pre-registered ship rule (written before the run): a Notion-trained model replaces nothing in the engine unless,
on tier-A test tasks (real start evidence), it has lower P50 MAE than engine_1.7.0 with the 95% bootstrap interval
of the difference below 0, P85 coverage >= 0.80, and also beats naive_1 on P50 MAE. n(tier A test) must be >= 30.
"""
from __future__ import annotations

import importlib.util
import json
import math
import os
import sys
from datetime import date

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "math-ref"))
spec = importlib.util.spec_from_file_location("n31", os.path.join(ROOT, "ml", "r5", "31_notion.py"))
n31 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(n31)
from metrics import Calendar  # noqa: E402

OUT = os.path.join(ROOT, "ml", "out", "r6")
SRC = os.path.join(ROOT, "data", "notion", "v2", "tasks_inferred.json")
TEST_FROM = date(2026, 11, 1)
CAL = Calendar(n31.CAL)
ROLES = json.load(open(os.path.join(ROOT, "data", "notion", "v2", "people_roles.json")))["ROLES"]  # git-ignored
RNG = np.random.default_rng(20261225)


def dd(s):
    return date.fromisoformat(s) if s else None


def load():
    T = json.load(open(SRC))
    proj = {}
    for t in T:
        if t["status"] == "done_undated":
            continue
        u = dict(t, created=dd(t["created"]), start=dd(t["start"]), done=dd(t["done"]), due=dd(t["due"]))
        proj.setdefault(t["project"], []).append(u)
    return proj


def engine_replay(proj):
    n31.tasks_of = lambda rows: rows  # rows already carry the inferred start
    return n31.replay_duration(proj)


def features(t, hist, allt, centre):
    """Feature vector for task t on its start day s; hist = tasks finished before s."""
    s = t["start"]
    gl = [math.log(h["y"]) for h in hist]
    g = float(np.mean(gl)) if gl else 0.0

    def shrunk(vals, k=5):
        return (sum(vals) + k * g) / (len(vals) + k)
    own = [math.log(h["y"]) for h in hist if h["owner"] and h["owner"] == t["owner"]]
    prj = [math.log(h["y"]) for h in hist if h["project"] == t["project"]]
    wip = sum(1 for u in allt if u is not t and u["owner"] and u["owner"] == t["owner"] and u["start"] and u["start"] <= s
              and (u["done"] is None or u["done"] >= s))
    span = CAL.index(s, t["due"]) if (t["due"] and t["due"] >= s) else 0
    x = [t["level"] or 0, *(1.0 * (t["role"] == r) for r in ROLES), 1.0 * (t["role"] is None),
         1.0 * (t["priority"] == "P0"), 1.0 * (t["priority"] == "P1"), 1.0 * (t["priority"] is None),
         1.0 * (t["phase"] == "Pre"), 1.0 * (t["phase"] == "Pos"), 1.0 * (t["phase"] is None),
         1.0 * (t["origin"] == "Git"), 1.0 * (t["origin"] == "Mee"), 1.0 * (t["origin"] is None),
         math.log(t["words"]), math.log1p(t["desc_len"]), math.log1p(t["uat_len"]), t["blocker"],
         1.0 * (t["due"] is not None), math.log1p(span), math.log1p(wip), shrunk(own), shrunk(prj), len(own) ** 0.5]
    return x, x + [centre]


def p_int(q50, q85):
    q50, q85 = sorted([q50, q85])
    return max(1, round(math.exp(q50))), max(1, math.ceil(math.exp(q85) - 1e-9))


def walk_forward(proj, centres):
    from sklearn.linear_model import Ridge
    import lightgbm as lgb
    allt = [t for ts in proj.values() for t in ts]
    fin = [t for t in allt if t["status"] == "done" and t["start"] and t["done"]]
    for t in fin:
        t["y"] = max(1, CAL.index(t["start"], t["done"]))
    test = sorted([t for t in fin if t["start"] >= TEST_FROM], key=lambda t: t["start"])
    rows = []
    cache = {}
    for day in sorted({t["start"] for t in test}):
        hist = [h for h in fin if h["done"] < day]
        if len(hist) < 30:
            continue
        X0, X1, y = [], [], []
        for h in hist:
            # features of a training task as of its own start day (its own history only)
            hh = [u for u in fin if u["done"] < h["start"]]
            a, b = features(h, hh, allt, centres.get((h["project"], h["id"]), 0.0))
            X0.append(a), X1.append(b), y.append(math.log(h["y"]))
        X0, X1, y = np.array(X0), np.array(X1), np.array(y)
        mu0, sd0 = X0.mean(0), X0.std(0) + 1e-9
        mu1, sd1 = X1.mean(0), X1.std(0) + 1e-9
        r0 = Ridge(alpha=10.0).fit((X0 - mu0) / sd0, y)
        r1 = Ridge(alpha=10.0).fit((X1 - mu1) / sd1, y)
        res0 = y - r0.predict((X0 - mu0) / sd0)
        res1 = y - r1.predict((X1 - mu1) / sd1)
        prm = dict(n_estimators=150, learning_rate=0.05, num_leaves=7, min_child_samples=10, verbose=-1)
        g50 = lgb.LGBMRegressor(objective="quantile", alpha=0.5, **prm).fit(X1, y)
        g85 = lgb.LGBMRegressor(objective="quantile", alpha=0.85, **prm).fit(X1, y)
        ys = np.array([h["y"] for h in hist])
        q85_all = int(np.ceil(np.quantile(ys, 0.85)))
        for t in [u for u in test if u["start"] == day]:
            a, b = features(t, hist, allt, centres.get((t["project"], t["id"]), 0.0))
            a, b = np.array(a), np.array(b)
            base = dict(project=t["project"], id=t["id"], tier=t["tier"], y=t["y"], start=day.isoformat(), role=t["role"] or "unknown")
            rows.append(dict(base, method="naive_1", p50=1, p85=max(1, q85_all)))
            own = [h["y"] for h in hist if h["owner"] and h["owner"] == t["owner"]]
            k = 5
            w = len(own) / (len(own) + k)
            m50 = w * (np.median(own) if own else 1) + (1 - w) * np.median(ys)
            m85 = w * (np.quantile(own, .85) if own else 1) + (1 - w) * np.quantile(ys, .85)
            rows.append(dict(base, method="owner_history", p50=max(1, round(m50)), p85=max(1, math.ceil(m85))))
            f0 = float(r0.predict(((a - mu0) / sd0)[None])[0])
            f1 = float(r1.predict(((b - mu1) / sd1)[None])[0])
            p50, p85 = p_int(f0 + np.median(res0), f0 + np.quantile(res0, .85))
            rows.append(dict(base, method="notion_ridge", p50=p50, p85=p85))
            p50, p85 = p_int(f1 + np.median(res1), f1 + np.quantile(res1, .85))
            rows.append(dict(base, method="notion_stack", p50=p50, p85=p85))
            p50, p85 = p_int(float(g50.predict(b[None])[0]), float(g85.predict(b[None])[0]))
            rows.append(dict(base, method="notion_gbm", p50=p50, p85=p85))
        cache[day] = dict(n_train=len(hist), coef_stack={k: c for k, c in zip(FEATS + ["jira_centre"], r1.coef_.round(3).tolist())
                                                                 if not k.startswith(("role_", "level"))})
    return rows, cache


# The role weights are left out of the output: no role has 5 people.
FEATS = ["level", *("role_" + r for r in ROLES), "role_unknown", "prio_P0", "prio_P1", "prio_none", "phase_pre",
         "phase_post", "phase_none", "origin_git", "origin_meeting", "origin_none", "log_title_words", "log_desc_len",
         "log_uat_len", "blocker_note", "has_due", "log_planned_days_to_due", "log_owner_wip", "owner_past_logdays",
         "project_past_logdays", "sqrt_owner_history_n"]


def summarise(rows, sel):
    out = {}
    methods = sorted({r["method"] for r in rows})
    keyset = None
    for m in methods:
        ks = {(r["project"], r["id"]) for r in rows if r["method"] == m and sel(r) and r.get("p50") is not None}
        keyset = ks if keyset is None else keyset & ks
    for m in methods:
        rs = sorted([r for r in rows if r["method"] == m and (r["project"], r["id"]) in keyset], key=lambda r: (r["project"], r["id"]))
        if not rs:
            continue
        y = np.array([r["y"] for r in rs], float)
        p50 = np.array([r["p50"] for r in rs], float)
        p85 = np.array([r["p85"] for r in rs], float)
        dd85 = y - p85
        out[m] = dict(n=len(rs), MAE50=round(float(np.mean(np.abs(p50 - y))), 3), exact50=round(float(np.mean(p50 == y)), 3),
                      cov50=round(float(np.mean(y <= p50)), 3), cov85=round(float(np.mean(y <= p85)), 3),
                      pinball85=round(float(np.mean(np.maximum(.85 * dd85, -.15 * dd85))), 3),
                      mean_p85=round(float(p85.mean()), 2), mean_y=round(float(y.mean()), 3), share_y1=round(float(np.mean(y == 1)), 3))
    return out, keyset


def paired_ci(rows, keyset, a, b, B=4000):
    def err(m):
        return {(r["project"], r["id"]): abs(r["p50"] - r["y"]) for r in rows if r["method"] == m and (r["project"], r["id"]) in keyset}
    ea, eb = err(a), err(b)
    ks = sorted(set(ea) & set(eb))
    if not ks:
        return None
    dif = np.array([ea[k] - eb[k] for k in ks], float)
    bs = [RNG.choice(dif, len(dif)).mean() for _ in range(B)]
    return dict(diff=round(float(dif.mean()), 3), ci95=[round(float(np.quantile(bs, .025)), 3), round(float(np.quantile(bs, .975)), 3)], n=len(ks))


def main():
    proj = load()
    eng = engine_replay(proj)
    centres = {(r["project"], r["id"]): r["c"] for r in eng if r["method"] == "centre"}
    erows = []
    name = {"switch": "engine_1.7.0", "learned": "engine_learned", "factor": "engine_factor"}
    for r in eng:
        if r["method"] in name and date.fromisoformat(r["start"]) >= TEST_FROM:
            t = next(u for u in proj[r["project"]] if u["id"] == r["id"])
            erows.append(dict(project=r["project"], id=r["id"], tier=t["tier"], y=r["y"], start=r["start"],
                              role=t["role"] or "unknown", method=name[r["method"]], p50=r["p50"], p85=r["p85"], source=r["source"]))
    wrows, info = walk_forward(proj, centres)
    rows = erows + wrows
    res = {}
    for label, sel in [("tier_A_real_start", lambda r: r["tier"] == "A"),
                       ("tier_A_excl_pbs", lambda r: r["tier"] == "A" and r["project"] != "pbs"),
                       ("all_incl_imputed", lambda r: True),
                       ("all_excl_pbs", lambda r: r["project"] != "pbs"),
                       ("multi_day_only_tierA", lambda r: r["tier"] == "A" and r["y"] > 1)]:
        s, ks = summarise(rows, sel)
        cis = {m: paired_ci(rows, ks, m, "engine_1.7.0") for m in s if m != "engine_1.7.0"}
        cis.update({m + "_vs_naive_1": paired_ci(rows, ks, m, "naive_1") for m in s if m.startswith("notion") or m == "engine_1.7.0"})
        res[label] = dict(metrics=s, p50_abs_error_diff_vs_engine_1_7_0=cis)
    A = res["tier_A_real_start"]
    best = min((m for m in A["metrics"] if m.startswith("notion")), key=lambda m: A["metrics"][m]["MAE50"])
    ci = A["p50_abs_error_diff_vs_engine_1_7_0"][best]
    civn = A["p50_abs_error_diff_vs_engine_1_7_0"][best + "_vs_naive_1"]
    ship = (A["metrics"][best]["n"] >= 30 and ci and ci["ci95"][1] < 0 and A["metrics"][best]["cov85"] >= .8 and civn and civn["diff"] < 0)
    last = info[max(info)] if info else {}
    out = dict(test_from=TEST_FROM.isoformat(), label="REAL Notion data; starts inferred (41_infer_start.py); tier A = real start evidence",
               results=res, ship_rule=dict(best_notion_model=best, passes=bool(ship),
               detail=dict(n=A["metrics"][best]["n"], ci_vs_engine=ci, cov85=A["metrics"][best]["cov85"], vs_naive=civn)),
               last_fit=last, engine_sources=dict(zip(*np.unique([r["source"] for r in erows if r["method"] == "engine_1.7.0"], return_counts=True))))
    out["engine_sources"] = {k: int(v) for k, v in out["engine_sources"].items()}
    json.dump(out, open(os.path.join(OUT, "r6_train_eval.json"), "w"), indent=1)
    json.dump(rows, open(os.path.join(ROOT, "data", "notion", "v2", "r6_rows.json"), "w"))
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
