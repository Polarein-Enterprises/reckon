"""Round 6, step 1: Polarein's Notion tasks with a start date inferred for every task (REAL data, read-only).

Notion has no actual-start field, and the request was to infer starts ourselves (nothing is written back to Notion).
For each task the start is the best evidence available, in this order; `start_src` records which rule fired and
`tier` says how much the label can be trusted:

  finished tasks (Done with an Actual Completion date):
    1. Planned Start, if on or before the completion day                     -> "planned_start"   tier A
    2. else, if the row was created on or before the completion day (the task was logged live): the later of
       its creation day and its first day in the Team activity log (when that is not after completion)
                                                                               -> "created" / "activity"  tier A
    3. else the row was entered after the work was done (backfill, 56% of finished tasks): no evidence of the
       start survives, so start = completion day (same-day). Origin Git rows were written from commit days, so
       same-day is what the source says; for the others it is a lower bound on duration.
                                                                               -> "backfill_same_day"  tier B
  open tasks (In Progress / In Review / Blocked): Planned Start if not in the future, else the later of creation
    and the first activity-log day; Not Started and empty stay unstarted.
  PBS operations log (a different table: one Date per item, no owner): start = the Date (same-day); tier B unless
    the row was created before its Date (then start = creation day, tier A).

Role comes from the shared People & Roles table (Owner relation or the Notion account behind a person field).
Fields that would carry rating, rework and KPI were read too: Rework (#), Rework Confirmed, CA (1-5) and KPI are
empty on every one of the 525 rows, so they cannot enter any model; this is reported, not imputed.

Nothing is written per role or per person: no role here has 5 people, so a figure per role is a figure about someone.

Output (git-ignored): data/notion/v2/tasks_inferred.json.  Aggregates only: ml/out/r6/r6_data.json.
"""
from __future__ import annotations

import json
import os
from collections import Counter
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, "data", "notion", "v2")
OUT = os.path.join(ROOT, "ml", "out", "r6")
os.makedirs(OUT, exist_ok=True)
AS_OF = date(2026, 12, 25)

# Who is who stays in the git-ignored data folder: {"ROLE_BY_PAGE", "PAGE_BY_ACCOUNT", "LEVEL", "ROLES"}.
PEOPLE = json.load(open(os.path.join(SRC, "people_roles.json")))
ROLE_BY_PAGE, PAGE_BY_ACCOUNT, LEVEL = PEOPLE["ROLE_BY_PAGE"], PEOPLE["PAGE_BY_ACCOUNT"], PEOPLE["LEVEL"]
STATUS = {"Done": "done", "In P": "in_progress", "In R": "in_review", "Bloc": "blocked", "Not ": "todo", "": "todo",
          "Canc": "cancelled"}


def d(s):
    return date.fromisoformat(s[:10]) if s else None


def num(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def main():
    D = json.load(open(os.path.join(SRC, "tasks_v2.json")))
    act = {a["id"]: a for a in json.load(open(os.path.join(SRC, "activity.json")))}
    pbs = json.load(open(os.path.join(SRC, "pbs.json")))
    out, empty = [], Counter()
    for proj, rows in D.items():
        for r in rows:
            for f in ("rw", "ca", "kp"):
                empty[f] += r[f] not in ("", "0", None)
            empty["rc"] += r["rc"] == "1"
            st = STATUS.get(r["st"], "todo")
            cr, ps, pe, ac = d(r["cr"]), d(r["ps"]), d(r["pe"]), d(r["ac"])
            a = act.get(r["id"])
            alo = d(a["lo"]) if a else None
            owner = PAGE_BY_ACCOUNT.get(r["ow"], r["ow"]) if r["ow"] not in ("", "U") else None
            role = ROLE_BY_PAGE.get(owner)
            start = src = tier = None
            if st == "done" and ac is None:
                st = "done_undated"  # no label and no place in time
            if st == "done":
                if ps and ps <= ac:
                    start, src, tier = ps, "planned_start", "A"
                elif cr <= ac:
                    start, src, tier = cr, "created", "A"
                    if alo and cr < alo <= ac:
                        start, src = alo, "activity"
                else:
                    start, src, tier = ac, "backfill_same_day", "B"
            elif st in ("in_progress", "in_review", "blocked"):
                if ps and ps <= AS_OF:
                    start, src = ps, "planned_start"
                else:
                    start, src = max(x for x in (cr, alo) if x), "activity" if (alo and alo > cr) else "created"
            out.append(dict(project=proj, id=r["id"], status=st, created=min(x for x in (cr, ps, ac) if x).isoformat(),
                            start=start.isoformat() if start else None, start_src=src, tier=tier,
                            done=ac.isoformat() if (ac and st == "done") else None, due=pe.isoformat() if pe else None,
                            owner=owner, role=role, level=LEVEL.get(role), priority=r["pr"] or None,
                            phase=r["ph"] or None, origin=r["og"] or None, words=int(r["tw"] or 1),
                            desc_len=num(r["fd"]) or 0.0, uat_len=num(r["ua"]) or 0.0, blocker=1 if num(r["bn"]) else 0,
                            evidence_len=num(r["ev"]) or 0.0, backfilled=int(cr > ac) if ac else 0))
    for r in pbs:
        st = "done" if r["st"].startswith("Done") else ("in_progress" if r["st"] == "In progress" else "todo")
        ds, cr = d(r["ds"]), d(r["cr"])
        if st == "done":
            start, src, tier = (cr, "created", "A") if cr < ds else (ds, "backfill_same_day", "B")
        else:
            start, src, tier = (ds, "date", None) if st == "in_progress" else (None, None, None)
        out.append(dict(project="pbs", id=r["id"], status=st, created=min(cr, ds).isoformat(),
                        start=start.isoformat() if start else None, start_src=src, tier=tier,
                        done=ds.isoformat() if st == "done" else None, due=None, owner=None, role=None, level=None,
                        priority=None, phase=None, origin="Git" if r.get("cl") else None, words=int(r["tw"] or 1),
                        desc_len=0.0, uat_len=0.0, blocker=0, evidence_len=float(r.get("cl") or 0), backfilled=int(cr > ds)))
    json.dump(out, open(os.path.join(SRC, "tasks_inferred.json"), "w"))
    fin = [t for t in out if t["status"] == "done"]
    agg = dict(rows=len(out), task_tables=len(D) + 1, finished=len(fin),
               finished_by_tier=Counter(t["tier"] for t in fin), finished_by_start_rule=Counter(t["start_src"] for t in fin),
               open_started=sum(t["status"] in ("in_progress", "in_review", "blocked") for t in out),
               fields_filled_on_any_row=dict(rework_count=empty["rw"], rework_confirmed=empty["rc"], client_rating_CA=empty["ca"], kpi_link=empty["kp"]),
               note="PBS is the operations log table (one Date per item). Names of tables, clients and people are not written here.")
    json.dump(agg, open(os.path.join(OUT, "r6_data.json"), "w"), indent=1, default=dict)
    print(json.dumps(agg, indent=1, default=dict))


if __name__ == "__main__":
    main()
