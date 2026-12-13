"""Load (MATH_SPEC.md section 17): per project and across a workspace's active projects.

Exact: points are integer hundredths, shares and ratios are Fractions. Rounding only in the display fields.

Input `reckon.load.v1`:
    {"schema": "reckon.load.v1", "person_id": "u1", "projects": [reckon.project.v1, ...]}
The caller passes the workspace's active projects (not archived; status planning, active or paused).
"""
from __future__ import annotations

from fractions import Fraction as F

from metrics import Project, d, frac, history, round_half_even

LOAD_WINDOW_MAX = 30
NO_OPEN = "No open work"
NO_PACE = "No completions in the last 30 working days"


def load_text(n: int) -> str:
    """Text for a load with a pace: n = round_half_even(days)."""
    if n == 0:
        return "Less than 1 working day of work"
    return f"About {n} working day{'' if n == 1 else 's'} of work"


def project_load(inp: dict, person_id: str) -> dict:
    """Section 17, one project: open work of the person in working days at their own recent pace there."""
    pr = Project(inp)
    h = history(pr)
    w = min(LOAD_WINDOW_MAX, h["history_days"])
    window = set(pr.cal.last_n(pr.as_of, w)) if w > 0 else set()
    open_c, done_c, open_items = F(0), F(0), 0
    for t in pr.items:
        who = t.get("assignees") or []
        if person_id not in who:
            continue
        share = F(pr.pts(t), len(who))
        if t["status"] == "done":
            cd = t.get("completed_date")
            if cd is not None and pr.cal.prev(d(cd)) in window:
                done_c += share
        else:
            open_items += 1
            open_c += share
    out = {"project_id": pr.id, "window_days": w, "open_items": open_items, "open_c": frac(open_c),
           "done_c": frac(done_c)}
    if open_c == 0:
        return {**out, "days": frac(0), "display": 0, "text": NO_OPEN}
    if w == 0 or done_c == 0:
        return {**out, "days": None, "display": None, "text": NO_PACE}
    days = w * open_c / done_c
    n = round_half_even(days)
    return {**out, "days": frac(days), "display": n, "text": load_text(n)}


def combine_loads(per_project: list[dict]) -> dict:
    """Section 17, workspace: the largest per-project load among projects with open work and a pace.

    Projects with open work but no completions in their window are counted in `unpaced_projects`; they never
    turn the workspace load into "infinite" and never lower it.
    """
    ids = [p["project_id"] for p in per_project]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate project id in load input")
    rows = sorted(per_project, key=lambda p: p["project_id"])
    with_open = [p for p in rows if F(p["open_c"]) > 0]
    paced = [p for p in with_open if p["days"] is not None]
    unpaced = [p for p in with_open if p["days"] is None]
    base = {"open_items": sum(p["open_items"] for p in rows), "projects_with_open_work": len(with_open),
            "unpaced_projects": len(unpaced), "projects": rows}
    if not with_open:
        return {**base, "days": frac(0), "display": 0, "binding_project_id": None, "text": NO_OPEN}
    if not paced:
        return {**base, "days": None, "display": None, "binding_project_id": None, "text": NO_PACE}
    best = paced[0]
    for p in paced[1:]:
        if F(p["days"]) > F(best["days"]):  # ties keep the smaller project id (rows are sorted)
            best = p
    n = round_half_even(F(best["days"]))
    text = load_text(n)
    if unpaced:
        k = len(unpaced)
        text += f", plus {k} project{'' if k == 1 else 's'} with no recent completions"
    return {**base, "days": best["days"], "display": n, "binding_project_id": best["project_id"], "text": text}


def person_load(inp: dict) -> dict:
    """`reckon.load.v1` -> workspace load of one person across the given active projects."""
    pid = inp["person_id"]
    out = combine_loads([project_load(p, pid) for p in inp.get("projects", [])])
    return {"person_id": pid, **out}
