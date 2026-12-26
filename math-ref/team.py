"""Team-level distribution measures (MATH_SPEC.md section 20): workload balance (Gini), knowledge concentration
(Herfindahl-Hirschman index, bus factor), dependency critical path. Exact: Fractions and integers only."""
from __future__ import annotations

from datetime import timedelta
from fractions import Fraction as F

import learned
import taskfc
from metrics import Project, cycle_time_days, d, fmt1, fmt2, frac, iso, round_half_even
from score import effort_units, frac_median, share, size_class

GINI_MIN_PEOPLE = 3
CONC_WINDOW_DAYS = 90
CONC_MIN_ITEMS = 5
CP_LOOKBACK_DAYS = 180
CP_MIN_SAMPLES = 5


# ---------------------------------------------------------------- 20.1 workload balance

def workload_balance(inp: dict) -> dict:
    """`reckon.workload_balance.v1` -> Gini coefficient of workspace load (17) across active people."""
    people = inp["people"]
    ids = [p["person_id"] for p in people]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate person id")
    paced = sorted(((F(p["load_days"]), p["person_id"]) for p in people if p.get("load_days") is not None),
                   key=lambda x: (x[0], x[1]))
    if any(x < 0 for x, _ in paced):
        raise ValueError("negative load")
    no_pace = sorted(p["person_id"] for p in people if p.get("load_days") is None)
    n = len(paced)
    base = {"schema": "reckon.workload_balance_result.v1", "people_counted": n, "people_without_pace": no_pace}
    if n < GINI_MIN_PEOPLE:
        return {**base, "available": False, "reason": "not_enough_people", "gini": None, "gini_display": None,
                "max_possible": None, "mean_days": None, "most_loaded": None, "label": None}
    total = sum((x for x, _ in paced), F(0))
    if total == 0:
        g = F(0)
    else:
        g = 2 * sum((i * x for i, (x, _) in enumerate(paced, start=1)), F(0)) / (n * total) - F(n + 1, n)
    top_val = paced[-1][0]
    top_id = min(pid for x, pid in paced if x == top_val)  # largest load; ties: the smaller id
    label = "even" if g < F(1, 5) else "uneven" if g < F(2, 5) else "concentrated"
    return {**base, "available": True, "reason": None, "gini": frac(g), "gini_display": fmt2(g),
            "max_possible": frac(F(n - 1, n)), "mean_days": frac(total / n), "most_loaded": top_id, "label": label}


# ---------------------------------------------------------------- 20.2 knowledge concentration and bus factor

def work_concentration(inp: dict) -> dict:
    """`reckon.concentration.v1` -> HHI of completed effort units by person over the window, and the bus factor."""
    pj = inp["project"]
    pr = Project(pj)
    window = int(inp.get("window_days", CONC_WINDOW_DAYS))
    if window < 1:
        raise ValueError("window_days must be >= 1")
    lo = pr.as_of - timedelta(days=window - 1)
    units = effort_units(pj)["units_cu"]
    by: dict[str, int] = {}
    items, unassigned = 0, 0
    for t in pr.items:
        if t["status"] != "done" or not t.get("completed_date"):
            continue
        if not lo <= d(t["completed_date"]) <= pr.as_of:
            continue
        who = sorted(set(t.get("assignees") or []))
        if not who:
            unassigned += units[t["id"]]
            continue
        items += 1
        for u in who:
            by[u] = by.get(u, 0) + share(units[t["id"]], who, u)
    total = sum(by.values())
    order = sorted(by.items(), key=lambda kv: (-kv[1], kv[0]))
    base = {"schema": "reckon.concentration_result.v1", "project_id": pr.id, "as_of": iso(pr.as_of),
            "window_days": window, "completed_items": items, "assigned_cu": total, "unassigned_cu": unassigned,
            "people": [{"person_id": u, "units_cu": c, "share": frac(F(c, total))} for u, c in order]}
    if items < CONC_MIN_ITEMS or total == 0:
        return {**base, "available": False, "reason": "not_enough_completions", "hhi": None, "hhi_display": None,
                "effective_people": None, "effective_display": None, "bus_factor": None, "text": None}
    hhi = sum((F(c, total) ** 2 for _, c in order), F(0))
    acc, k = 0, 0
    for _, c in order:
        acc += c
        k += 1
        if 2 * acc >= total:
            break
    eff = 1 / hhi
    text = (f"Half of the finished work in the last {window} days was done by {k} "
            f"{'person' if k == 1 else 'people'}")
    return {**base, "available": True, "reason": None, "hhi": frac(hhi), "hhi_display": fmt2(hhi),
            "effective_people": frac(eff), "effective_display": fmt1(eff), "bus_factor": k, "text": text}


# ---------------------------------------------------------------- 20.3 dependency critical path

def critical_path(inp: dict, workspace: list[dict] | None = None) -> dict:
    """`reckon.project.v1` with `dependencies` -> longest chain of open work items by expected remaining cycle time."""
    pr = Project(inp)
    deps = inp.get("dependencies") or []
    base = {"schema": "reckon.critical_path_result.v1", "project_id": pr.id, "as_of": iso(pr.as_of)}
    empty = {"duration_source": None, "length_days": None, "length_display": None, "finish_date": None,
             "chain": [], "critical_task_ids": [], "tasks": [], "edges_used": 0, "edges_ignored": 0}
    if not deps:
        return {**base, **empty, "available": False, "reason": "no_dependencies"}
    units = effort_units({"tasks": pr.tasks})["units_cu"]
    # expected cycle time: median per size class (>= 5 samples), else project median, from the last 180 days
    lo = pr.as_of - timedelta(days=CP_LOOKBACK_DAYS)
    by_cls: dict[str, list[int]] = {}
    for t in pr.items:
        if t["status"] == "done" and t.get("started_date") and t.get("completed_date"):
            cd = d(t["completed_date"])
            if lo <= cd <= pr.as_of:
                by_cls.setdefault(size_class(units[t["id"]]), []).append(
                    cycle_time_days(pr.cal, d(t["started_date"]), cd))
    typ = {c: frac_median(v) for c, v in by_cls.items() if len(v) >= CP_MIN_SAMPLES}
    all_ct = [x for v in by_cls.values() for x in v]
    proj_med = frac_median(all_ct) if len(all_ct) >= CP_MIN_SAMPLES else None
    open_items = {t["id"]: t for t in pr.items if t["status"] != "done"}
    edges, ignored = set(), 0
    for e in deps:
        a, b = e["task_id"], e["depends_on_task_id"]
        if a in open_items and b in open_items and a != b:
            edges.add((b, a))  # b must finish before a
        else:
            ignored += 1
    if not edges:
        return {**base, **empty, "available": False, "reason": "no_open_dependencies", "edges_ignored": ignored}
    # 28.4: the trained duration model's median time left, unless the team's own history has proved much closer (27.2.4)
    ws, mode = None, pr.settings["mc"]["duration_model"]
    if pr.settings["mc"]["prediction"] == "ml":
        prs = [pr if p["project"]["id"] == pr.id else Project(p) for p in (workspace or [inp])]
        ws = learned.Workspace(prs)
        if (typ or proj_med is not None) and taskfc.track_record(prs, ws, mode)["switched"]:
            ws = None
    if ws is None and not typ and proj_med is None:
        return {**base, **empty, "available": False, "reason": "not_enough_history", "edges_used": len(edges),
                "edges_ignored": ignored}
    dur, src = {}, {}
    for tid, t in open_items.items():
        if ws is not None:
            began = bool(t.get("started_date")) and d(t["started_date"]) <= pr.as_of
            u = t if began else {**t, "started_date": iso(pr.cal.add(pr.as_of, 1))}
            _, _, _, c, kind = learned.duration_answer(pr, ws, u, mode)
            dur[tid] = F(learned.median_left(kind, c, pr.cal.index(d(t["started_date"]), pr.as_of) if began else 0))
            src[tid] = "learned"
            continue
        cls = size_class(units[tid])
        if cls in typ:
            base_d, src[tid] = typ[cls], "size_class"
        else:
            base_d, src[tid] = proj_med, "project"
        if base_d is None:
            return {**base, **empty, "available": False, "reason": "not_enough_history", "edges_used": len(edges),
                    "edges_ignored": ignored}
        if t.get("started_date"):
            age = pr.cal.index(d(t["started_date"]), pr.as_of)
            dur[tid] = max(F(1), base_d - age)
        else:
            dur[tid] = F(base_d)
    preds: dict[str, list[str]] = {k: [] for k in open_items}
    succs: dict[str, list[str]] = {k: [] for k in open_items}
    for b, a in sorted(edges):
        preds[a].append(b)
        succs[b].append(a)
    indeg = {k: len(v) for k, v in preds.items()}
    ready = sorted(k for k, v in indeg.items() if v == 0)
    topo = []
    while ready:
        x = ready.pop(0)
        topo.append(x)
        for y in succs[x]:
            indeg[y] -= 1
            if indeg[y] == 0:
                ready.append(y)
                ready.sort()
    if len(topo) != len(open_items):
        return {**base, **empty, "available": False, "reason": "cycle", "edges_used": len(edges),
                "edges_ignored": ignored}
    es, ef = {}, {}
    for x in topo:
        es[x] = max((ef[p] for p in preds[x]), default=F(0))
        ef[x] = es[x] + dur[x]
    length = max(ef.values())
    lf, ls = {}, {}
    for x in reversed(topo):
        lf[x] = min((ls[s] for s in succs[x]), default=length)
        ls[x] = lf[x] - dur[x]
    end = min(x for x in open_items if ef[x] == length)
    chain = [end]
    while True:
        cur = chain[-1]
        nxt = sorted(p for p in preds[cur] if ef[p] == es[cur])
        if not nxt:
            break
        chain.append(nxt[0])
    chain.reverse()
    crit = sorted((x for x in open_items if ls[x] == es[x]), key=lambda x: (es[x], x))
    k = round_half_even(length)
    src_all = next(iter(src.values()))
    return {**base, "available": True, "reason": None,
            "duration_source": src_all if len(set(src.values())) == 1 else "mixed",
            "length_days": frac(length), "length_display": k,
            "finish_date": iso(pr.cal.add(pr.as_of, -(-length.numerator // length.denominator))),
            "chain": chain, "critical_task_ids": crit,
            "tasks": [{"task_id": x, "duration_days": frac(dur[x]), "duration_source": src[x],
                       "earliest_start": frac(es[x]), "earliest_finish": frac(ef[x]), "slack_days": frac(ls[x] - es[x])}
                      for x in sorted(open_items)],
            "edges_used": len(edges), "edges_ignored": ignored}
