"""The predicted line of the predicted-and-actual chart (MATH_SPEC.md 28.6). Twin of packages/metrics/src/predicted.ts."""
from __future__ import annotations

import learned
from metrics import Project, compute_progress, d, iso


def at_start(t: dict, events: list[dict]) -> dict:
    """The item at the end of its start day: later changes of due date, estimate and assignee are undone."""
    later = sorted((e for e in events if e.get("task_id") == t["id"] and e["date"] > t["started_date"]), key=lambda e: e["at"])
    if not later:
        return t
    out = dict(t)
    for kind, field in (("due_date", "due_date"), ("estimate", "points_c")):
        first = next((e for e in later if e["type"] == kind), None)
        if first:
            out[field] = first.get("from")
    who = list(t.get("assignees") or [])
    for e in reversed([e for e in later if e["type"] == "assignee"]):
        if e.get("to"):
            who = [x for x in who if x != e["to"]]
        if e.get("from"):
            who = [e["from"]] + who
    out["assignees"] = who
    return out


def predicted_done(inp: dict) -> dict | None:
    prs = [Project(p) for p in inp["projects"]]
    pr = next(p for p in prs if p.id == inp["project_id"])
    if pr.settings["mc"]["correction"] != "learned":
        return None
    ws = learned.Workspace(prs)
    end = {}
    for t in pr.items:
        if t.get("started_date"):
            p50 = learned.duration_answer(pr, ws, at_start(t, pr.events), pr.settings["mc"]["duration_model"])[0]
            end[t["id"]] = iso(pr.cal.date_of_index(d(t["started_date"]), p50))
    done = [t for t in pr.items if t["status"] == "done"]
    missing = sum(1 for t in done if not t.get("started_date"))
    if not end or missing * 5 > len(done):
        return None
    points = []
    for day in inp["dates"]:
        tasks = [{"id": t["id"], "status": "done" if end.get(t["id"], "9999") <= day else "todo", "points_c": t.get("points_c")} for t in pr.items]
        points.append({"date": day, "done_c": compute_progress(Project({"as_of": day, "project": {"id": pr.id}, "tasks": tasks}))["done_c"]})
    return {"unpredicted_items": missing, "points": points}
