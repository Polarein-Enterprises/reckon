"""Round 7, step 3: the AI-fed model on Polarein Notion (REAL data, small; starts inferred as in round 6).

Claude played the AI step (ml/r7/ai_fill.py): issue type from each title, priority mapped to the Jira scale,
acceptance from the UAT field; the app part (history, WIP, paces, project counts) is computed from Notion as of each
task's start day. The model is the masked Jira model from 51_train_eval.py: it has never seen a Notion task.

Methods (P50/P85, whole working days; label = working days in [start, finish], Mon-Sat, as in round 6):
  ai_all        every field the AI + app could fill (33 of 46), pre-registered Jira shifts
  ai_all_team   same centre; P50/P85 shifts re-chosen each start day from this company's earlier finished tasks
                (split conformal on Notion residuals, >= 30 tasks): the model normalised to the team
  ai_text       only what the AI reads from the task text (type, priority, title, description, acceptance: 11 fields)
  ai_text_team  ai_text with the team shifts
  ai_5          5 fields (type_bug, type_story, prio, title_len, has_due), team shifts
Round-6 rows (engine_1.7.0, naive_1, owner_history, notion_gbm) are joined on the same tasks.
Reported, not used to decide (pre-registration says the Notion set is too small to decide on).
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
sys.path.insert(0, os.path.join(ROOT, "ml", "r7"))
import ai_fill as AI  # noqa: E402
from predict import DurationModel  # noqa: E402

spec = importlib.util.spec_from_file_location("r6", os.path.join(ROOT, "ml", "r6", "42_train_eval.py"))
R6 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(R6)
OUT = os.path.join(ROOT, "ml", "out", "r7")
GM = 1.6094379124341003  # Jira median ln(cycle days): the prior of team_pace, as in training
TEXT = ["type_bug", "type_story", "type_task", "type_improvement", "type_feature", "type_epic", "type_other", "prio",
        "title_len", "log_desc_len", "has_acceptance"]
FIVE = ["type_bug", "type_story", "prio", "title_len", "has_due"]


def wd(a, b):
    return float(np.busday_count(np.datetime64(a), np.datetime64(b)))


def features(t, fin, allt, titles):
    s = t["start"]
    title = titles.get(t["project"] + "|" + t["id"], "")
    kind = AI.classify(title)
    f = dict(AI.type_onehot(kind))
    if t["priority"] in AI.PRIO:
        f["prio"] = AI.PRIO[t["priority"]]
    f["title_len"] = AI.words(title) if title else t["words"]
    if t["desc_len"] is not None:
        f["log_desc_len"] = math.log1p(t["desc_len"])
    if t["uat_len"] is not None:
        f["has_acceptance"] = int(t["uat_len"] > 0)
    f["blocked"] = t["blocker"]
    f["has_due"] = int(t["due"] is not None)
    f["due_slack"] = float(np.clip(wd(s, t["due"]), -60, 250)) if t["due"] else 0.0
    hist = [h for h in fin if h["done"] < s]
    mine = [h for h in hist if t["owner"] and h["owner"] == t["owner"]]
    proj = [h for h in hist if h["project"] == t["project"]]
    lg = lambda hs: [math.log(h["y"]) for h in hs]  # noqa: E731
    team = (sum(lg(proj)) + 5 * GM) / (len(proj) + 5)
    f["team_pace"] = team
    f["person_pace"] = (sum(lg(mine)) + 10 * team) / (len(mine) + 10) - team
    f["person_n"] = math.log1p(len(mine))
    pt = [h for h in proj if h["kind"] == kind]
    tt = (sum(lg(pt)) + 5 * team) / (len(pt) + 5)
    f["team_type_pace"] = tt - team
    mt = [h for h in mine if h["kind"] == kind]
    f["person_type_pace"] = (sum(lg(mt)) + 5 * tt) / (len(mt) + 5) - tt
    if "prio" in f:
        pp = [h for h in proj if h["priority"] == t["priority"]]
        f["team_prio_pace"] = (sum(lg(pp)) + 5 * team) / (len(pp) + 5) - team
    rec = [h for h in mine if (s - h["done"]).days <= 60]
    f["person_recent_pace"] = (sum(lg(rec)) + 3 * team) / (len(rec) + 3) - team
    started = [u for u in allt if u["start"] and u["start"] < s]
    if t["owner"]:
        mys = [u["start"] for u in started if u["owner"] == t["owner"] and u["project"] == t["project"]]
        f["person_tenure"] = math.log1p(max(0.0, wd(min(mys), s))) if mys else 0.0
        if mine:
            f["person_idle"] = math.log1p(max(0.0, wd(max(h["done"] for h in mine), s)))
        f["log_wip"] = math.log1p(sum(1 for u in started if u["owner"] == t["owner"] and (u["done"] is None or u["done"] >= s)))
    pst = [u for u in started if u["project"] == t["project"]]
    f["team_people"] = math.log1p(len({u["owner"] for u in pst if u["owner"]}))
    f["ws_wip"] = math.log1p(sum(1 for u in pst if u["done"] is None or u["done"] >= s))
    pc = [u for u in allt if u["project"] == t["project"] and u["created"] and u["created"] <= s]
    f["log_open"] = math.log1p(sum(1 for u in pc if u["done"] is None or u["done"] >= s))
    f["log_age"] = math.log1p(max(0.0, wd(min(u["created"] for u in pc), s))) if pc else 0.0
    d20 = np.busday_offset(np.datetime64(s), -20, roll="backward").astype(object)
    f["scope_week"] = math.log1p(sum(1 for u in pc if u["created"] > d20) / 4)
    d10 = np.busday_offset(np.datetime64(s), -10, roll="backward").astype(object)
    d40 = np.busday_offset(np.datetime64(s), -40, roll="backward").astype(object)
    a = sum(1 for h in proj if h["done"] >= d10)
    b = sum(1 for h in proj if d40 <= h["done"] < d10)
    f["thr_regime"] = math.log((a + 1) / (b / 3 + 1))
    if t["created"]:
        f["log_wait"] = math.log1p(max(0.0, wd(t["created"], s)))
    f["dow"] = s.weekday()
    f["month_sin"], f["month_cos"] = math.sin(2 * math.pi * s.month / 12), math.cos(2 * math.pi * s.month / 12)
    return AI.clean(f), kind


def main():
    titles = json.load(open(os.path.join(ROOT, "data", "notion", "v2", "titles.json")))
    proj = R6.load()
    allt = [t for ts in proj.values() for t in ts]
    for t in allt:
        t["kind"] = AI.classify(titles.get(t["project"] + "|" + t["id"], ""))
    fin = [t for t in allt if t["status"] == "done" and t["start"] and t["done"]]
    for t in fin:
        t["y"] = max(1, R6.CAL.index(t["start"], t["done"]))
    M = DurationModel()
    sets = {"ai_all": None, "ai_text": TEXT, "ai_5": FIVE}
    cen, nused, kinds = {}, {}, {}
    for t in fin:
        f, kinds[t["project"], t["id"]] = features(t, fin, allt, titles)
        for name, keep in sets.items():
            g = f if keep is None else {k: v for k, v in f.items() if k in keep}
            r = M.predict(g)
            cen[name, t["project"], t["id"]] = (r["centre_log"], M.bucket(r["n_used"]))
            nused[name] = nused.get(name, []) + [r["n_used"]]
    test = sorted([t for t in fin if t["start"] >= R6.TEST_FROM], key=lambda t: t["start"])
    rows = []
    for t in test:
        hist = [h for h in fin if h["done"] < t["start"]]
        base = dict(project=t["project"], id=t["id"], tier=t["tier"], y=t["y"], start=t["start"].isoformat(), role=t["role"] or "unknown")
        for name in sets:
            c, b = cen[name, t["project"], t["id"]]
            sh = M.shifts[b]
            if name != "ai_5":
                p50, p85 = R6.p_int(c + sh[0.5], c + sh[0.85])
                rows.append(dict(base, method=name, p50=p50, p85=p85))
            if len(hist) >= 30:
                res = np.sort([math.log(h["y"]) - cen[name, h["project"], h["id"]][0] for h in hist])
                n = len(res)
                q = {tau: res[min(n - 1, max(0, int(math.ceil((n + 1) * tau)) - 1))] for tau in (0.5, 0.85)}
                p50, p85 = R6.p_int(c + q[0.5], c + q[0.85])
                rows.append(dict(base, method=name + "_team", p50=p50, p85=p85))
    r6 = json.load(open(os.path.join(ROOT, "data", "notion", "v2", "r6_rows.json")))
    keep = {"engine_1.7.0", "naive_1", "owner_history", "notion_gbm"}
    rows += [r for r in r6 if r["method"] in keep and date.fromisoformat(r["start"]) >= R6.TEST_FROM]
    out = dict(label="REAL Polarein Notion data (starts inferred, round 6); model trained on Jira only, AI-filled inputs",
               n_fields_used={k: dict(mean=float(np.mean(v)), min=int(np.min(v)), max=int(np.max(v))) for k, v in nused.items()},
               ai_type_counts={k: int(sum(1 for v in kinds.values() if v == k)) for k in ("bug", "story", "improvement", "task", "epic", "other")})
    for sel_name, sel in (("tierA", lambda r: r["tier"] == "A"), ("all", lambda r: True), ("tierA_multiday", lambda r: r["tier"] == "A" and r["y"] > 1)):
        summ, ks = R6.summarise(rows, sel)
        out[sel_name] = dict(summary=summ, ci_vs_engine={m: R6.paired_ci(rows, ks, m, "engine_1.7.0") for m in summ if m != "engine_1.7.0"},
                             ci_vs_naive={m: R6.paired_ci(rows, ks, m, "naive_1") for m in summ if m != "naive_1"})
    json.dump(out, open(os.path.join(OUT, "r7_notion.json"), "w"), indent=1, default=float)
    for k in ("tierA", "all", "tierA_multiday"):
        print(k, json.dumps({m: (v["n"], v["MAE50"], v["cov85"], v["pinball85"]) for m, v in out[k]["summary"].items()}))
    print(json.dumps(out["n_fields_used"]), out["ai_type_counts"])


if __name__ == "__main__":
    main()
