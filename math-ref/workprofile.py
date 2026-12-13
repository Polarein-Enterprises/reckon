"""Person and team work profiles (MATH_SPEC.md 23.3, 23.4): every person-level (team-level) measure in one call,
each with its minimum-data status and display text. Composition only: no number here is computed anywhere but in
the function it comes from."""
from __future__ import annotations

from load import person_load
from person import estimation_bias, flow_efficiency, person_throughput, score_control_chart, score_interval
from score import effort_units, score_person
from team import work_concentration, workload_balance
from work import (
    collaboration_network, commitment, effort_mix, focus, littles_law, time_in_status, wait_times,
)


def _m(section: str, result: dict, available: bool, reason: str | None, text: str | None) -> dict:
    return {"section": section, "available": bool(available), "reason": None if available else reason,
            "text": text if available else None, "result": result}


def _check(inp: dict) -> list[dict]:
    projects = inp["projects"]
    ids = [p["project"]["id"] for p in projects]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate project id")
    for p in projects:
        if p["as_of"] != inp["as_of"]:
            raise ValueError("every project must have the profile's as_of")
    return projects


def _tasks_input(inp: dict, subject: dict) -> dict:
    out = {"schema": "reckon.person_tasks.v1", "as_of": inp["as_of"], "calendar": inp.get("calendar", {}),
           "subject": subject, "window_days": inp.get("window_days", 90),
           "projects": [{"id": p["project"]["id"], "tasks": p.get("tasks", []), "events": p.get("events", [])}
                        for p in inp["projects"]]}
    return out


def _avail(r: dict) -> tuple[bool, str | None]:
    return bool(r["available"]), r.get("reason")


def _wait_text(wt: dict) -> str | None:
    """The first available of pickup, review, blocked (22.4)."""
    for k in ("pickup", "review", "blocked"):
        if wt[k]["available"]:
            return wt[k]["text"]
    return None


def effort_basis(projects: list[dict]) -> dict:
    """21: the effort basis and category scales of each project."""
    rows = []
    for p in sorted(projects, key=lambda p: p["project"]["id"]):
        eu = effort_units({"tasks": p.get("tasks", [])})
        rows.append({"project_id": p["project"]["id"], "basis": eu["basis"], "scale_c": eu["scale_c"],
                     "categories": eu.get("categories", {})})
    kinds = {}
    for r in rows:
        kinds[r["basis"]] = kinds.get(r["basis"], 0) + 1
    words = {"points": "points", "size": "sizes", "hours": "hours", "none": "task counts"}
    text = "Effort measured in " + ", ".join(f"{words[k]} ({n} project{'' if n == 1 else 's'})"
                                              for k, n in sorted(kinds.items()))
    return {"schema": "reckon.effort_basis_result.v1", "projects": rows, "text": text if rows else None}


def analyse_person(inp: dict) -> dict:
    """`reckon.person_analysis.v1` -> `reckon.person_analysis_result.v1`."""
    projects = _check(inp)
    pid = inp["person_id"]
    score_in = {"schema": "reckon.score.v1", "person_id": pid, "period": inp["period"], "as_of": inp["as_of"],
                "as_of_at": inp["as_of_at"], "calendar": inp.get("calendar", {}),
                "projects": [{"id": p["project"]["id"], "owner_id": p["project"].get("owner_id"),
                              "tasks": p.get("tasks", []), "events": p.get("events", [])} for p in projects],
                "collaboration": inp.get("collaboration", {})}
    for k in ("weights", "lead_roles"):
        if k in inp:
            score_in[k] = inp[k]
    pt = _tasks_input(inp, {"person_id": pid})
    out: dict = {}

    sc = score_person(score_in)
    shown = sc["headline"] == "shown"
    so_far = " so far" if sc["period_state"] == "in_progress" else ""
    out["score"] = _m("11", sc, shown, sc["headline"], f"{sc['score_display']} out of 100{so_far}")
    si = score_interval({**score_in, "draws": inp.get("draws", 2000)})
    out["score_interval"] = _m("18.1", si, si["available"], si["reason"], si["text"])
    load_ids = inp.get("load_project_ids")
    lp = [p for p in projects if load_ids is None or p["project"]["id"] in load_ids]
    ld = person_load({"schema": "reckon.load.v1", "person_id": pid, "projects": lp})
    out["load"] = _m("17", ld, ld["days"] is not None, "no_pace", ld["text"])
    for key, sec, fn in (("estimation_bias", "18.3", estimation_bias), ("flow_efficiency", "18.4", flow_efficiency)):
        r = fn(pt)
        out[key] = _m(sec, r, *_avail(r), r["text"])
    xm = score_control_chart({"schema": "reckon.xmr.v1", "points": inp.get("score_history", [])})
    out["control_chart"] = _m("18.5", xm, xm["available"], xm["verdict"], xm["text"])
    th = person_throughput(score_in)
    out["throughput_per_active_day"] = _m("18.6", th, th["units_per_active_day"] is not None, "no_active_days",
                                          th["text"])
    eb = effort_basis(projects)
    out["effort_basis"] = _m("21", eb, bool(projects), "no_projects", eb["text"])
    tis = time_in_status(pt)
    out["time_in_status"] = _m("22.1", tis, *_avail(tis), tis["text"])
    wt = wait_times(pt)
    out["wait_times"] = _m("22.4", wt, wt["available"], "not_enough_items", _wait_text(wt))
    fo = focus(pt)
    out["focus"] = _m("22.5", fo, fo["wip"]["available"], "no_work_in_progress", fo["wip"]["text"])
    cm = commitment({**pt, "weeks": inp.get("weeks", 8)})
    out["commitment"] = _m("22.6", cm, *_avail(cm), cm["text"])
    em = effort_mix(pt)
    out["effort_mix"] = _m("23.1", em, *_avail(em), em["text"])
    team = inp.get("team")
    if team is None:
        seen = {pid}
        for p in projects:
            for t in p.get("tasks", []):
                seen.update(t.get("assignees") or [])
            for e in p.get("events", []):
                if e.get("actor_id"):
                    seen.add(e["actor_id"])
        team = sorted(seen)
    elif pid not in team:
        team = sorted(set(team) | {pid})
    net = collaboration_network({"schema": "reckon.team.v1", "as_of": inp["as_of"],
                                 "calendar": inp.get("calendar", {}), "people": team, "projects": pt["projects"],
                                 "window_days": inp.get("window_days", 90)})
    row = next(r for r in net["people"] if r["person_id"] == pid)
    mine = [e for e in net["edges"] if pid in (e["from"], e["to"])]
    has = bool(mine)
    out["collaboration"] = _m("23.2", {**row, "edges": mine}, has, "no_collaboration", row["text"])
    return {"schema": "reckon.person_analysis_result.v1", "person_id": pid, "as_of": inp["as_of"],
            "window_days": inp.get("window_days", 90), "comparable_across_people": False, "measures": out}


def analyse_team(inp: dict) -> dict:
    """`reckon.team_analysis.v1` -> `reckon.team_analysis_result.v1`."""
    projects = _check(inp)
    people = list(inp["people"])
    pt = _tasks_input(inp, {"person_ids": people})
    out: dict = {}
    tis = time_in_status(pt)
    out["time_in_status"] = _m("22.1", tis, *_avail(tis), tis["text"])
    bn_ok = tis["available"] and tis["bottleneck"] is not None
    out["bottleneck"] = _m("22.1", {"bottleneck": tis["bottleneck"],
                                    "share_of_waiting": tis["bottleneck_share_of_waiting"]},
                           bn_ok, tis["reason"] if not tis["available"] else tis["bottleneck_reason"], tis["text"])
    wt = wait_times(pt)
    out["wait_times"] = _m("22.4", wt, wt["available"], "not_enough_items", _wait_text(wt))
    cm = commitment({**pt, "weeks": inp.get("weeks", 8)})
    out["commitment"] = _m("22.6", cm, *_avail(cm), cm["text"])
    em = effort_mix(pt)
    out["effort_mix"] = _m("23.1", em, *_avail(em), em["text"])
    net = collaboration_network({"schema": "reckon.team.v1", "as_of": inp["as_of"],
                                 "calendar": inp.get("calendar", {}), "people": people, "projects": pt["projects"],
                                 "window_days": inp.get("window_days", 90)})
    out["collaboration"] = _m("23.2", net, *_avail(net), net["text"])
    loads = []
    for p in sorted(people):
        ld = person_load({"schema": "reckon.load.v1", "person_id": p, "projects": projects})
        loads.append({"person_id": p, "load_days": ld["days"]})
    wb = workload_balance({"schema": "reckon.workload_balance.v1", "people": loads})
    gtxt = None if not wb["available"] else f"Workload is {wb['label']} (Gini {wb['gini_display']})"
    out["workload_balance"] = _m("20.1", wb, *_avail(wb), gtxt)
    conc = [work_concentration({"schema": "reckon.concentration.v1", "project": p,
                                "window_days": inp.get("window_days", 90)})
            for p in sorted(projects, key=lambda p: p["project"]["id"])]
    ok = [c for c in conc if c["available"]]
    low = min((c["bus_factor"] for c in ok), default=None)
    out["bus_factor"] = _m("20.2", {"lowest": low, "projects": conc}, bool(ok), "not_enough_completions",
                           f"Lowest bus factor across projects: {low}")
    ll = [littles_law(p) for p in sorted(projects, key=lambda p: p["project"]["id"])]
    flagged = sorted(r["project_id"] for r in ll if r["available"] and not r["consistent"])
    lok = any(r["available"] for r in ll)
    out["data_quality"] = _m("22.3", {"projects": ll, "flagged": flagged}, lok, "not_enough_history",
                             ("Status data looks consistent in every project" if not flagged else
                              f"Status data looks unreliable in {len(flagged)} "
                              f"project{'' if len(flagged) == 1 else 's'}"))
    return {"schema": "reckon.team_analysis_result.v1", "people": sorted(people), "as_of": inp["as_of"],
            "window_days": inp.get("window_days", 90), "measures": out}
