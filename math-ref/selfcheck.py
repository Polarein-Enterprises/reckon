"""Property checks on the reference implementation (the same properties the TS engine tests with fast-check)."""
from __future__ import annotations

import copy
import json
import os
import re
from fractions import Fraction as F

from forecast import analyze_project
from load import person_load, project_load
from make_golden import CAL, ROOT, SPEC_VERSION, P, T, generated, lb_people, score_input
from rng import Sfc32, cyrb128
from score import leaderboard, mid_rank_percentile, score_person


def rand_project(r: Sfc32, i: int) -> dict:
    tasks = []
    n = 1 + r.index(25)
    for k in range(n):
        st = ["todo", "in_progress", "done", "cancelled", "blocked"][r.index(5)]
        pts = None if r.index(4) == 0 else [0, 100, 200, 300, 500, 800, 1300][r.index(7)]
        ms = [None, "m1", "m2"][r.index(3)]
        tasks.append(T(f"t{k}", st, pts, ms=ms, completed="2026-01-06" if st == "done" else None,
                       started="2026-01-05" if st in ("done", "in_progress") else None))
        if r.index(4) == 0:
            for c in range(1 + r.index(3)):
                cs = ["todo", "done", "cancelled"][r.index(3)]
                tasks.append(T(f"t{k}s{c}", cs, 100, parent=f"t{k}", completed="2026-01-06" if cs == "done" else None))
    ms = [{"id": "m1", "weight": 1 + r.index(3), "status": "active", "due_date": "2026-02-01"},
          {"id": "m2", "weight": r.index(3), "status": "active", "due_date": "2026-03-01"}]
    return P(tasks, "2026-01-07", milestones=ms)


def prog_all(inp: dict) -> dict:
    out = analyze_project(inp)["progress"]["by_method"]
    return {k: (None if v is None else F(v)) for k, v in out.items() if k != "manual"}


def spec_version_check() -> None:
    """The goldens carry make_golden.SPEC_VERSION; it must be the version in MATH_SPEC.md's header."""
    with open(os.path.join(ROOT, "MATH_SPEC.md"), encoding="utf-8") as fh:
        m = re.search(r"^Version (\S+) \(", fh.read(), re.M)
    assert m is not None, "MATH_SPEC.md has no 'Version x.y.z (date)' line"
    assert m.group(1) == SPEC_VERSION, f"MATH_SPEC.md is {m.group(1)}, make_golden.SPEC_VERSION is {SPEC_VERSION}"


def run() -> None:
    spec_version_check()
    # RNG vector cross-checked against a JavaScript implementation (Math.imul, >>> 0).
    assert cyrb128("apples") == (1353502818, 2189370424, 187770103, 4227467030)
    g = Sfc32("apples")
    assert [g.next_u32() for _ in range(3)] == [2954281479, 1861803365, 1066556031]

    r = Sfc32("selfcheck")
    for i in range(300):
        inp = rand_project(r, i)
        base = prog_all(inp)
        for v in base.values():
            assert v is None or 0 <= v <= 1, (i, base)
        # order invariance
        shuffled = copy.deepcopy(inp)
        shuffled["tasks"] = shuffled["tasks"][::-1]
        assert prog_all(shuffled) == base, i
        # completing any open work item (and keeping estimates) never lowers progress
        for t in inp["tasks"]:
            if t["status"] in ("todo", "in_progress", "blocked"):
                nxt = copy.deepcopy(inp)
                for u in nxt["tasks"]:
                    if u["id"] == t["id"]:
                        u.update(status="done", completed_at="2026-01-07T10:00:00Z", completed_date="2026-01-07")
                after = prog_all(nxt)
                for k in base:
                    if base[k] is not None:
                        assert after[k] >= base[k], (i, t["id"], k, base[k], after[k])
                break

    # percentile monotonic in the value
    vals = [F(x) for x in [10, 20, 20, 30, 50, 50, 50, 90]]
    prs = [mid_rank_percentile(vals, v) for v in sorted(vals)]
    assert prs == sorted(prs)
    # leaderboard invariant to input order
    a = leaderboard({"people": lb_people})
    b = leaderboard({"people": lb_people[::-1]})
    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)
    # score invariant to task and event order
    s1 = score_person(copy.deepcopy(score_input))
    rev = copy.deepcopy(score_input)
    rev["projects"][0]["tasks"] = rev["projects"][0]["tasks"][::-1]
    rev["projects"][0]["events"] = rev["projects"][0]["events"][::-1]
    assert json.dumps(s1, sort_keys=True) == json.dumps(score_person(rev), sort_keys=True)
    # Monte Carlo quantiles ordered
    mc = analyze_project(P(generated(20, 15, "2026-02-13", "sc-mc"), "2026-02-13",
                           settings={"mc": {"runs": 500}}))["forecast"]["monte_carlo"]
    assert mc["p50_days"] <= mc["p85_days"] <= mc["p95_days"]
    load_checks()
    print(f"selfcheck: ok (spec {SPEC_VERSION}; 300 random projects; order invariance, monotonicity, bounds, rng vector; load)")


def rand_load_project(r: Sfc32, pid: str) -> dict:
    """Random assignments over u1..u3 with completions spread over Jan-Mar 2026, as of 2026-03-13."""
    cal_days = [f"2026-{m:02d}-{d:02d}" for m, d in [(1, 8), (1, 20), (2, 3), (2, 16), (2, 27), (3, 2), (3, 9), (3, 12)]]
    tasks = []
    for k in range(1 + r.index(12)):
        st = ["todo", "in_progress", "done", "done", "cancelled", "blocked"][r.index(6)]
        who = [u for u in ("u1", "u2", "u3") if r.index(2) == 0]
        pts = None if r.index(5) == 0 else [100, 200, 300, 500, 800][r.index(5)]
        cd = cal_days[r.index(len(cal_days))] if st == "done" else None
        tasks.append(T(f"{pid}t{k}", st, pts, completed=cd, started=cd, assignees=who))
    return P(tasks, "2026-03-13", pid=pid)


def load_checks() -> None:
    r = Sfc32("selfcheck-load")
    for i in range(200):
        projects = [rand_load_project(r, f"p{j}") for j in range(1 + r.index(4))]
        for person in ("u1", "u2", "u3"):
            ws = person_load({"person_id": person, "projects": projects})
            # order invariance
            assert person_load({"person_id": person, "projects": projects[::-1]}) == ws, i
            per = [project_load(p, person) for p in projects]
            # one project: the workspace load is that project's load (consistency with the per-project definition)
            one = person_load({"person_id": person, "projects": projects[:1]})
            assert (one["days"], one["display"], one["text"]) == (per[0]["days"], per[0]["display"], per[0]["text"]), i
            # never below any paced project's load, and equal to one of them
            paced = [F(p["days"]) for p in per if p["days"] is not None and F(p["open_c"]) > 0]
            if paced:
                assert F(ws["days"]) == max(paced), i
            # completing an open item in a paced project today never raises the load
            for p in projects:
                pl = project_load(p, person)
                if pl["days"] is None or F(pl["open_c"]) == 0:
                    continue
                t = next((t for t in p["tasks"] if t["parent_id"] is None and person in t["assignees"]
                          and t["status"] not in ("done", "cancelled")), None)
                if t is None:
                    continue
                nxt = copy.deepcopy(p)
                for u in nxt["tasks"]:
                    if u["id"] == t["id"]:
                        u.update(status="done", completed_at="2026-03-13T16:00:00Z", completed_date="2026-03-13")
                after = project_load(nxt, person)
                assert after["days"] is not None and F(after["days"]) <= F(pl["days"]), (i, t["id"])
                ws_after = person_load({"person_id": person, "projects": [nxt if q is p else q for q in projects]})
                if ws_after["days"] is None:  # the last paced open work is done; what is left has no pace
                    assert F(after["open_c"]) == 0 and ws_after["unpaced_projects"] == ws_after["projects_with_open_work"] > 0
                else:
                    assert F(ws_after["days"]) <= F(ws["days"]), (i, t["id"])
                break


if __name__ == "__main__":
    run()
