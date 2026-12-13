"""Any kind of work, how work flows, people and teams (MATH_SPEC.md sections 21-23).

Exact: integers and Fractions only. Every function takes JSON and returns JSON, and the TypeScript engine
(packages/metrics/src/work.ts, profile.ts) must deep-equal it. Status history is read from status events; blocked time
from `blocked` / `unblocked` events (blocked is a flag on an open task, not a status, 21.4).
"""
from __future__ import annotations

from datetime import date, timedelta
from fractions import Fraction as F

from metrics import Calendar, Project, cycle_time_days, d, fmt1, fmt2, frac, history, iso, quantile_type1, round_half_even
from score import category_of, effort_units, share

MIN_ITEMS = 5               # every measure here needs 5 items (the thin-data rule of 11 and 18)
WINDOW_DAYS = 90
LITTLE_MIN_DAYS = 20
LITTLE_MIN_ITEMS = 10
LITTLE_LOW, LITTLE_HIGH = F(2, 3), F(3, 2)
COMMIT_WEEKS = 8
COMMIT_TREND_STEP = F(1, 10)
P50, P85 = F(1, 2), F(17, 20)
OPEN_STATES = ("todo", "in_progress", "blocked", "in_review")
TIS_BANDS = ("waiting", "in_progress", "blocked", "in_review", "other")
WAIT_BANDS = ("waiting", "blocked", "in_review")      # bottleneck candidates, in tie-break order
CFD_BANDS = ("todo", "blocked", "in_progress", "in_review", "done")
UNCATEGORISED = "uncategorised"


# ---------------------------------------------------------------- shared helpers

def norm_status(s) -> str:
    """Event status value: empty -> todo; the app's backlog is todo (2.2)."""
    if s is None or s == "" or s == "backlog":
        return "todo"
    return s


def task_events(pj: dict) -> dict[str, list[dict]]:
    """Events per task, sorted by instant (stable for equal instants: log order)."""
    out: dict[str, list[dict]] = {}
    for e in pj.get("events") or []:
        out.setdefault(e["task_id"], []).append(e)
    for v in out.values():
        v.sort(key=lambda e: e["at"])
    return out


class History:
    """End-of-day status and blocked flag of one task, from its events (21.4)."""

    def __init__(self, t: dict, evs: list[dict]):
        self.t = t
        self.status = [e for e in evs if e["type"] == "status"]
        # blocked signals: blocked/unblocked events, status moves into/out of the legacy status `blocked`, and a
        # move into done or cancelled (a finished task is not blocked)
        sig = []
        for e in evs:
            if e["type"] == "blocked":
                sig.append((e["date"], True))
            elif e["type"] == "unblocked":
                sig.append((e["date"], False))
            elif e["type"] == "status":
                to, fr = norm_status(e.get("to")), norm_status(e.get("from"))
                if to == "blocked":
                    sig.append((e["date"], True))
                elif to in ("done", "cancelled") or fr == "blocked":
                    sig.append((e["date"], False))
        self.signals = sig
        self.blocks = []  # closed intervals (start date, end date) and the open one (start, None)
        on, start = False, None
        for day, v in sig:
            if v and not on:
                on, start = True, day
            elif not v and on:
                self.blocks.append((start, day))
                on, start = False, None
        if on:
            self.blocks.append((start, None))

    def status_at(self, x: date) -> str:
        """Status at the end of day x."""
        if self.status:
            cur = None
            for e in self.status:
                if d(e["date"]) <= x:
                    cur = norm_status(e.get("to"))
            return cur if cur is not None else norm_status(self.status[0].get("from"))
        t = self.t  # no status history (2.2.1 rule 5)
        if t["status"] == "done" and t.get("completed_date") and d(t["completed_date"]) <= x:
            return "done"
        if t.get("started_date") and d(t["started_date"]) <= x:
            return "in_progress"
        return "todo" if t["status"] in ("done", "in_progress", "in_review", "blocked") else norm_status(t["status"])

    def blocked_at(self, x: date) -> bool:
        on = False
        for day, v in self.signals:
            if d(day) <= x:
                on = v
        return on

    def done_from(self, c: date) -> str:
        """The state the work was in when it finished: `from` of the latest move into done dated <= c."""
        st = None
        for e in self.status:
            if norm_status(e.get("to")) == "done" and d(e["date"]) <= c:
                st = e.get("from")
        return "in_progress" if st is None or st == "" else norm_status(st)


def ready_date(t: dict, evs: list[dict]) -> date:
    """When the item became someone's work (22.4): the creation date, unless it was created unassigned and assigned
    later; then the date it first had an assignee. Initial assignees are rebuilt by undoing assignee events (2.2.1)."""
    created = d(t["created_date"])
    aev = [e for e in evs if e["type"] == "assignee"]
    if not aev:
        return created
    cur = set(t.get("assignees") or [])
    for e in reversed(aev):
        cur = _undo_assignee(cur, e)
    if cur:
        return created
    for e in aev:
        cur = _apply_assignee(cur, e)
        if cur:
            return max(created, d(e["date"]))
    return created


def _undo_assignee(cur: set, e: dict) -> set:
    fr, to = e.get("from"), e.get("to")
    if isinstance(fr, list) or isinstance(to, list):
        return set(fr or [])
    cur = set(cur)
    if to:
        cur.discard(to)
    if fr:
        cur.add(fr)
    return cur


def _apply_assignee(cur: set, e: dict) -> set:
    fr, to = e.get("from"), e.get("to")
    if isinstance(fr, list) or isinstance(to, list):
        return set(to or [])
    cur = set(cur)
    if fr:
        cur.discard(fr)
    if to:
        cur.add(to)
    return cur


def subject_of(inp: dict):
    """(kind, label, members) for `subject`: {person_id} | {project_id} | {person_ids: [...]} (a team)."""
    s = inp["subject"]
    keys = [k for k in ("person_id", "project_id", "person_ids") if s.get(k) is not None]
    if len(keys) != 1:
        raise ValueError("subject needs exactly one of person_id, project_id, person_ids")
    k = keys[0]
    if k == "person_id":
        return "person", s["person_id"], {s["person_id"]}
    if k == "project_id":
        return "project", s["project_id"], None
    ids = s["person_ids"]
    if not ids or len(set(ids)) != len(ids):
        raise ValueError("person_ids must be non-empty and distinct")
    return "team", None, set(ids)


def subject_units(kind: str, members, units: int, assignees: list[str]) -> int:
    """The subject's share of an item's centiunits (10.4): a person's share, a team's summed shares, all of it for a
    project. 0 when the item is not the subject's."""
    who = sorted(set(assignees or []))
    if kind == "project":
        return units
    return sum(share(units, who, u) for u in who if u in members)


def item_matches(kind: str, label, members, pj: dict, t: dict) -> bool:
    if kind == "project":
        return pj["id"] == label
    return any(u in members for u in (t.get("assignees") or []))


def work_items(pj: dict) -> list[dict]:
    return [t for t in pj["tasks"] if t.get("parent_id") is None and t["status"] != "cancelled"]


def window_bounds(inp: dict) -> tuple[date, date, int]:
    as_of = d(inp["as_of"])
    window = int(inp.get("window_days", WINDOW_DAYS))
    if window < 1:
        raise ValueError("window_days must be >= 1")
    return as_of - timedelta(days=window - 1), as_of, window


def quantiles(xs: list[int]) -> dict:
    s = sorted(xs)
    if len(s) < MIN_ITEMS:
        return {"n": len(s), "available": False, "p50_days": None, "p85_days": None}
    return {"n": len(s), "available": True, "p50_days": quantile_type1(s, P50), "p85_days": quantile_type1(s, P85)}


def largest_remainder(parts: list[tuple[str, F]], total_pct: int = 100) -> dict[str, int]:
    """Whole percents that sum to exactly 100 (23.1): floor each 100 s_i, then give one more to the parts with the
    largest remainders (ties: the larger share, then the key in code-point order)."""
    base = {k: (s * total_pct).numerator // (s * total_pct).denominator for k, s in parts}
    left = total_pct - sum(base.values())
    order = sorted(parts, key=lambda kv: (-(kv[1] * total_pct - base[kv[0]]), -kv[1], kv[0]))
    for k, _ in order[:left]:
        base[k] += 1
    return base


def days_phrase(n: int) -> str:
    return "the same working day" if n == 0 else "1 working day" if n == 1 else f"{n} working days"


# ---------------------------------------------------------------- 22.1 time in status

def time_in_status(inp: dict) -> dict:
    """`reckon.person_tasks.v1` (subject person, project or team) -> working days finished items spent in each
    band, from the day they became someone's work (ready) to completion; shares and the bottleneck."""
    cal = Calendar(inp.get("calendar", {}))
    lo, as_of, window = window_bounds(inp)
    kind, label, members = subject_of(inp)
    rows, no_events, never_started = [], 0, 0
    for pj in inp["projects"]:
        evmap = task_events(pj)
        for t in work_items(pj):
            if t["status"] != "done" or not t.get("completed_date"):
                continue
            c = d(t["completed_date"])
            if not lo <= c <= as_of or not item_matches(kind, label, members, pj, t):
                continue
            if not t.get("started_date"):
                never_started += 1
                continue
            evs = evmap.get(t["id"], [])
            h = History(t, evs)
            if not h.status:
                no_events += 1
                continue
            s = d(t["started_date"])
            r = ready_date(t, evs)
            s0 = min(r, s, c)
            days = [x for x in _dates(s0, c) if cal.is_wd(x)] or [c]
            cnt = {b: 0 for b in TIS_BANDS}
            for x in days:
                if x == c:
                    st, blk = h.done_from(c), False
                else:
                    st, blk = h.status_at(x), h.blocked_at(x)
                cnt[_tis_band(st, blk, x < s)] += 1
            assert sum(cnt.values()) == cycle_time_days(cal, s0, c)
            rows.append({"project_id": pj["id"], "task_id": t["id"], "ready_date": iso(r), "lead_days": len(days),
                         **{f"{b}_days": cnt[b] for b in TIS_BANDS}})
    rows.sort(key=lambda r: (r["project_id"], r["task_id"]))
    tot = {f"{b}_days": sum(r[f"{b}_days"] for r in rows) for b in TIS_BANDS}
    lead = sum(r["lead_days"] for r in rows)
    waiting = lead - tot["in_progress_days"]
    base = {"schema": "reckon.time_in_status_result.v1", "subject": inp["subject"], "window_days": window,
            "items": len(rows), "excluded_no_events": no_events, "excluded_never_started": never_started,
            "totals": {"lead_days": lead, **tot, "waiting_total_days": waiting}, "rows": rows}
    if len(rows) < MIN_ITEMS:
        return {**base, "available": False, "reason": "not_enough_items", "shares": None, "shares_display": None,
                "bottleneck": None, "bottleneck_share_of_waiting": None, "bottleneck_reason": None, "text": None}
    shares = {b: F(tot[f"{b}_days"], lead) for b in TIS_BANDS}
    disp = largest_remainder([(b, shares[b]) for b in TIS_BANDS])
    bn, bn_share, why = None, None, None
    if waiting == 0:
        why = "no_waiting"
    else:
        top = max(tot[f"{b}_days"] for b in WAIT_BANDS)
        best = [b for b in WAIT_BANDS if tot[f"{b}_days"] == top]
        if top == 0:
            why = "no_waiting"
        elif len(best) > 1:
            why = "tie"
        else:
            bn, bn_share = best[0], F(top, waiting)
    words = {"waiting": "before work starts", "blocked": "while blocked", "in_review": "in review"}
    text = (f"Most waiting happens {words[bn]}: {round_half_even(bn_share * 100)}% of the time items were not being "
            f"worked on" if bn else "No single place where work waits")
    return {**base, "available": True, "reason": None, "shares": {b: frac(shares[b]) for b in TIS_BANDS},
            "shares_display": disp, "bottleneck": bn, "bottleneck_share_of_waiting": frac(bn_share),
            "bottleneck_reason": why, "text": text}


def _tis_band(st: str, blocked: bool, before_start: bool) -> str:
    if st in OPEN_STATES and (blocked or st == "blocked"):
        return "blocked"
    if st == "in_progress":
        return "in_progress"
    if st == "in_review":
        return "in_review"
    if st == "todo" and before_start:
        return "waiting"
    return "other"


def _dates(a: date, b: date):
    x = a
    while x <= b:
        yield x
        x += timedelta(days=1)


# ---------------------------------------------------------------- 22.2 cumulative flow and 22.3 Little's law

def _cfd_band(st: str, blocked: bool) -> str | None:
    if st == "cancelled":
        return None
    if st == "done":
        return "done"
    if blocked or st == "blocked":
        return "blocked"
    if st in ("in_progress", "in_review"):
        return st
    return "todo"


def cumulative_flow(inp: dict) -> dict:
    """`reckon.project.v1` -> per working day of the throughput window (5), work items and effort units in each
    band at the end of the day; arrival and departure rates over the window."""
    pr = Project(inp)
    h = history(pr)
    days = h["days"]
    w = len(days)
    units = effort_units({"tasks": pr.tasks})["units_cu"]
    evmap = task_events(inp)
    cnt = {b: [0] * w for b in CFD_BANDS}
    ucu = {b: [0] * w for b in CFD_BANDS}
    for t in pr.items:
        hs = History(t, evmap.get(t["id"], []))
        cd = d(t["created_date"])
        for j, x in enumerate(days):
            if cd > x:
                continue
            b = _cfd_band(hs.status_at(x), hs.blocked_at(x))
            if b is not None:
                cnt[b][j] += 1
                ucu[b][j] += units[t["id"]]
    pos = set(days)
    arrivals = sum(1 for t in pr.items if pr.cal.prev(d(t["created_date"])) in pos)
    departures = sum(h["done_n"])
    base = {"schema": "reckon.cfd_result.v1", "project_id": pr.id, "as_of": iso(pr.as_of), "window_days": w,
            "bands": list(CFD_BANDS), "days": [iso(x) for x in days], "counts": cnt, "units_cu": ucu,
            "arrivals": arrivals, "departures": departures}
    if w < 5:
        return {**base, "available": False, "reason": "not_enough_history", "arrival_rate": None,
                "departure_rate": None, "arrivals_per_week_display": None, "departures_per_week_display": None,
                "text": None}
    k = len(pr.cal.weekdays)
    ar, dr = F(arrivals, w), F(departures, w)
    a_d, d_d = fmt1(ar * k), fmt1(dr * k)
    trend = ("more work is arriving than finishing" if ar > dr else
             "work is finishing faster than it arrives" if ar < dr else "work arrives as fast as it finishes")
    return {**base, "available": True, "reason": None, "arrival_rate": frac(ar), "departure_rate": frac(dr),
            "arrivals_per_week_display": a_d, "departures_per_week_display": d_d,
            "text": f"{a_d} items a week arrived and {d_d} finished: {trend}"}


def littles_law(inp: dict) -> dict:
    """`reckon.project.v1` -> average WIP against throughput x average cycle time over the throughput window
    (22.3). Their ratio is sum WIP / sum cycle times; outside [2/3, 3/2] the status data is flagged."""
    pr = Project(inp)
    h = history(pr)
    days = h["days"]
    w = len(days)
    pos = set(days)
    wip_sum, ct_sum, n, never = 0, 0, 0, 0
    for t in pr.items:
        s = d(t.get("started_date"))
        done = t["status"] == "done" and t.get("completed_date")
        c = d(t["completed_date"]) if done else None
        if s is not None:
            wip_sum += sum(1 for x in days if s <= x and (c is None or x <= c))
        if done and pr.cal.prev(c) in pos:
            if s is None:
                never += 1
            else:
                n += 1
                ct_sum += cycle_time_days(pr.cal, s, c)
    base = {"schema": "reckon.littles_law_result.v1", "project_id": pr.id, "as_of": iso(pr.as_of),
            "window_days": w, "wip_item_days": wip_sum, "completed_items": n, "cycle_days_total": ct_sum,
            "done_never_started": never, "tolerance": [frac(LITTLE_LOW), frac(LITTLE_HIGH)]}
    none = {"avg_wip": None, "throughput_per_day": None, "avg_cycle_days": None, "throughput_x_cycle": None,
            "ratio": None, "ratio_display": None, "consistent": None, "direction": None, "text": None}
    if w < LITTLE_MIN_DAYS:
        return {**base, "available": False, "reason": "not_enough_history", **none}
    if n < LITTLE_MIN_ITEMS:
        return {**base, "available": False, "reason": "not_enough_completions", **none}
    ratio = F(wip_sum, ct_sum)
    ok = LITTLE_LOW <= ratio <= LITTLE_HIGH
    direction = None if ok else ("wip_high" if ratio > LITTLE_HIGH else "wip_low")
    text = ("Work in progress matches the finish rate and cycle times" if ok else
            "More work shows as in progress than the finish rate explains: tasks may be left open after work stops"
            if direction == "wip_high" else
            "Work finishes faster than the in-progress count explains: tasks may be started late on the board or "
            "moved straight to done")
    return {**base, "available": True, "reason": None, "avg_wip": frac(F(wip_sum, w)),
            "throughput_per_day": frac(F(n, w)), "avg_cycle_days": frac(F(ct_sum, n)),
            "throughput_x_cycle": frac(F(ct_sum, w)), "ratio": frac(ratio), "ratio_display": fmt2(ratio),
            "consistent": ok, "direction": direction, "text": text}


# ---------------------------------------------------------------- 22.4 pickup, blocked duration, review turnaround

def wait_times(inp: dict) -> dict:
    """`reckon.person_tasks.v1` -> pickup time (ready -> first start), blocked duration (blocked -> unblocked) and
    review turnaround (into in_review -> the next status), in working days between the two dates, type-1 P50/P85."""
    cal = Calendar(inp.get("calendar", {}))
    lo, as_of, window = window_bounds(inp)
    kind, label, members = subject_of(inp)
    pickup, blocked, review = [], [], []
    open_blocks, open_reviews, recurring = 0, 0, 0
    for pj in inp["projects"]:
        evmap = task_events(pj)
        for t in work_items(pj):
            if not item_matches(kind, label, members, pj, t):
                continue
            evs = evmap.get(t["id"], [])
            if t.get("started_date") and lo <= d(t["started_date"]) <= as_of:
                if t.get("recurrence_id"):
                    recurring += 1
                else:
                    pickup.append(cal.between(ready_date(t, evs), d(t["started_date"])))
            for a, b in History(t, evs).blocks:
                if b is None:
                    open_blocks += 1
                elif lo <= d(b) <= as_of:
                    blocked.append(cal.between(d(a), d(b)))
            st = [e for e in evs if e["type"] == "status"]
            enter = None
            for e in st:
                to, fr = norm_status(e.get("to")), norm_status(e.get("from"))
                if enter is None and to == "in_review" and fr != "in_review":
                    enter = e["date"]
                elif enter is not None and to != "in_review":
                    if lo <= d(e["date"]) <= as_of:
                        review.append(cal.between(d(enter), d(e["date"])))
                    enter = None
            if enter is not None:
                open_reviews += 1
    out = {"schema": "reckon.wait_times_result.v1", "subject": inp["subject"], "window_days": window,
           "pickup": quantiles(pickup), "blocked": quantiles(blocked), "review": quantiles(review),
           "excluded_recurring": recurring, "open_blocks": open_blocks, "open_reviews": open_reviews}
    texts = []
    for key, what in (("pickup", "picked up"), ("blocked", "unblocked"), ("review", "reviewed")):
        q = out[key]
        q["text"] = (f"Half are {what} within {days_phrase(q['p50_days'])}, 85% within "
                     f"{days_phrase(q['p85_days'])}" if q["available"] else None)
        texts.append(q["available"])
    out["available"] = any(texts)
    return out


# ---------------------------------------------------------------- 22.5 focus

def focus(inp: dict) -> dict:
    """`reckon.person_tasks.v1` with a person subject -> concurrent work in progress per working day, projects
    touched per active week, and how the person's delivered units spread over categories and projects (1/HHI)."""
    cal = Calendar(inp.get("calendar", {}))
    lo, as_of, window = window_bounds(inp)
    kind, person, _ = subject_of(inp)
    if kind != "person":
        raise ValueError("focus needs a person subject")
    days = [x for x in _dates(lo, as_of) if cal.is_wd(x)]
    wip = [0] * len(days)
    weeks: dict[date, set] = {}
    by_cat: dict[str, int] = {}
    by_proj: dict[str, int] = {}
    delivered, any_cat = 0, False
    for pj in inp["projects"]:
        units = effort_units(pj)["units_cu"]
        for t in work_items(pj):
            if person not in (t.get("assignees") or []):
                continue
            s = d(t.get("started_date"))
            done = t["status"] == "done" and t.get("completed_date")
            c = d(t["completed_date"]) if done else None
            if s is not None:
                for j, x in enumerate(days):
                    if s <= x and (c is None or x <= c):
                        wip[j] += 1
            if done and lo <= c <= as_of:
                u = share(units[t["id"]], sorted(set(t["assignees"])), person)
                cat = category_of(t)
                any_cat = any_cat or cat is not None
                by_cat[cat or UNCATEGORISED] = by_cat.get(cat or UNCATEGORISED, 0) + u
                by_proj[pj["id"]] = by_proj.get(pj["id"], 0) + u
                delivered += 1
        for e in pj.get("events") or []:
            if e["type"] != "status" or e.get("actor_id") != person:
                continue
            if norm_status(e.get("from")) == norm_status(e.get("to")):
                continue
            x = d(e["date"])
            if lo <= x <= as_of:
                weeks.setdefault(x - timedelta(days=x.isoweekday() - 1), set()).add(pj["id"])
    wk = [{"week_start": iso(w), "projects": len(ps)} for w, ps in sorted(weeks.items())]
    out = {"schema": "reckon.focus_result.v1", "person_id": person, "window_days": window,
           "working_days": len(days), "delivered_items": delivered}
    if days and sum(wip) > 0:
        m = F(sum(wip), len(days))
        out["wip"] = {"available": True, "mean": frac(m), "display": fmt1(m), "max": max(wip),
                      "text": f"{fmt1(m)} tasks in progress at once on a typical working day"}
    else:
        out["wip"] = {"available": False, "mean": None, "display": None, "max": None, "text": None}
    if len(wk) >= 2:
        m = F(sum(w["projects"] for w in wk), len(wk))
        out["switching"] = {"available": True, "active_weeks": len(wk), "weeks": wk, "mean": frac(m),
                            "display": fmt1(m), "max": max(w["projects"] for w in wk),
                            "text": f"Worked on {fmt1(m)} projects in a typical active week"}
    else:
        out["switching"] = {"available": False, "active_weeks": len(wk), "weeks": wk, "mean": None, "display": None,
                            "max": None, "text": None}
    out["mix_by_category"] = _mix(by_cat, delivered, "categories" if any_cat else None)
    out["mix_by_project"] = _mix(by_proj, delivered, "projects")
    return out


def _mix(by: dict[str, int], items: int, what: str | None) -> dict:
    total = sum(by.values())
    if what is None:
        return {"available": False, "reason": "no_categories", "areas": len(by), "hhi": None,
                "effective_areas": None, "effective_display": None, "evenness": None, "text": None}
    if items < MIN_ITEMS or total == 0:
        return {"available": False, "reason": "not_enough_items", "areas": len(by), "hhi": None,
                "effective_areas": None, "effective_display": None, "evenness": None, "text": None}
    hhi = sum((F(v, total) ** 2 for v in by.values()), F(0))
    eff = 1 / hhi
    k = len(by)
    return {"available": True, "reason": None, "areas": k, "hhi": frac(hhi), "effective_areas": frac(eff),
            "effective_display": fmt1(eff), "evenness": frac(eff / k),
            "text": f"Delivered work spread across about {fmt1(eff)} of {k} {what}"}


# ---------------------------------------------------------------- 22.6 commitment ratio

def commitment(inp: dict) -> dict:
    """`reckon.person_tasks.v1` (+ `weeks`) -> per complete ISO week: units due that week (as known at the start of
    the week, open then) and the part done by the week's end."""
    as_of = d(inp["as_of"])
    n_weeks = int(inp.get("weeks", COMMIT_WEEKS))
    if n_weeks < 1:
        raise ValueError("weeks must be >= 1")
    kind, label, members = subject_of(inp)
    last_sunday = as_of - timedelta(days=as_of.isoweekday() % 7)
    starts = [last_sunday - timedelta(days=6 + 7 * k) for k in range(n_weeks)][::-1]
    rows = []
    for w0 in starts:
        w1 = w0 + timedelta(days=6)
        before = w0 - timedelta(days=1)
        due_cu = done_cu = items = done_items = descoped = 0
        for pj in inp["projects"]:
            units = effort_units(pj)["units_cu"]
            evmap = task_events(pj)
            for t in pj["tasks"]:
                if t.get("parent_id") is not None:
                    continue
                if d(t["created_date"]) > before or not item_matches(kind, label, members, pj, t):
                    continue
                evs = evmap.get(t["id"], [])
                due = _due_as_of(t, evs, before)
                if due is None or not w0 <= d(due) <= w1:
                    continue
                h = History(t, evs)
                if h.status_at(before) in ("done", "cancelled"):
                    continue
                end = h.status_at(w1)
                if end == "cancelled" or t["status"] == "cancelled":
                    descoped += 1
                    continue
                u = subject_units(kind, members, units[t["id"]], t.get("assignees") or [])
                items += 1
                due_cu += u
                if end == "done":
                    done_cu += u
                    done_items += 1
        r = F(done_cu, due_cu) if due_cu else None
        rows.append({"week_start": iso(w0), "due_items": items, "done_items": done_items, "due_cu": due_cu,
                     "done_cu": done_cu, "descoped_items": descoped, "ratio": frac(r),
                     "display": None if r is None else round_half_even(r * 100)})
    tot_due = sum(r["due_cu"] for r in rows)
    tot_items = sum(r["due_items"] for r in rows)
    base = {"schema": "reckon.commitment_result.v1", "subject": inp["subject"], "weeks": rows,
            "due_items": tot_items, "due_cu": tot_due, "done_cu": sum(r["done_cu"] for r in rows)}
    if tot_items < MIN_ITEMS or tot_due == 0:
        return {**base, "available": False, "reason": "not_enough_items", "ratio": None, "display": None,
                "trend": None, "recent_ratio": None, "earlier_ratio": None, "text": None}
    ratio = F(base["done_cu"], tot_due)
    half = len(rows) // 2
    trend, rr, er = None, None, None
    if half >= 1:
        early, late = rows[:len(rows) - half], rows[len(rows) - half:]
        e_due, l_due = sum(x["due_cu"] for x in early), sum(x["due_cu"] for x in late)
        if sum(x["due_items"] for x in early) >= MIN_ITEMS and sum(x["due_items"] for x in late) >= MIN_ITEMS \
                and e_due and l_due:
            er = F(sum(x["done_cu"] for x in early), e_due)
            rr = F(sum(x["done_cu"] for x in late), l_due)
            trend = "up" if rr - er >= COMMIT_TREND_STEP else "down" if er - rr >= COMMIT_TREND_STEP else "steady"
    p = round_half_even(ratio * 100)
    return {**base, "available": True, "reason": None, "ratio": frac(ratio), "display": p, "trend": trend,
            "recent_ratio": frac(rr), "earlier_ratio": frac(er),
            "text": f"Finished {p}% of the work due each week over the last {len(rows)} weeks"}


def _due_as_of(t: dict, evs: list[dict], day: date) -> str | None:
    """Due date at the end of `day`: undo due-date events dated after it, newest first (2.2.1 rule 2)."""
    due = t.get("due_date")
    for e in reversed([e for e in evs if e["type"] == "due_date"]):
        if d(e["date"]) > day:
            due = e.get("from")
    return due or None


# ---------------------------------------------------------------- 23.1 where effort went

def effort_mix(inp: dict) -> dict:
    """`reckon.person_tasks.v1` -> the subject's delivered units in the window by project and by category: exact
    shares and whole percents that add to 100 (largest remainder)."""
    lo, as_of, window = window_bounds(inp)
    kind, label, members = subject_of(inp)
    by_proj: dict[str, int] = {}
    by_cat: dict[str, int] = {}
    items = 0
    for pj in inp["projects"]:
        units = effort_units(pj)["units_cu"]
        for t in work_items(pj):
            if t["status"] != "done" or not t.get("completed_date"):
                continue
            if not lo <= d(t["completed_date"]) <= as_of or not item_matches(kind, label, members, pj, t):
                continue
            u = subject_units(kind, members, units[t["id"]], t.get("assignees") or [])
            items += 1
            by_proj[pj["id"]] = by_proj.get(pj["id"], 0) + u
            c = category_of(t) or UNCATEGORISED
            by_cat[c] = by_cat.get(c, 0) + u
    total = sum(by_proj.values())
    base = {"schema": "reckon.effort_mix_result.v1", "subject": inp["subject"], "window_days": window,
            "items": items, "total_cu": total, "low_confidence": items < MIN_ITEMS}
    if total == 0:
        return {**base, "available": False, "reason": "no_delivered_work", "by_project": [], "by_category": [],
                "text": None}
    def rows(by):
        parts = [(k, F(v, total)) for k, v in by.items()]
        pct = largest_remainder(parts)
        return [{"key": k, "units_cu": by[k], "share": frac(F(by[k], total)), "percent": pct[k]}
                for k in sorted(by, key=lambda k: (-by[k], k))]
    bp, bc = rows(by_proj), rows(by_cat)
    return {**base, "available": True, "reason": None, "by_project": bp,
            "by_category": bc, "text": f"{bp[0]['percent']}% of delivered work went to {bp[0]['key']}"}


# ---------------------------------------------------------------- 23.2 collaboration network

def collaboration_network(inp: dict) -> dict:
    """`reckon.team.v1` -> directed help edges between the listed people: reviews (in_review -> done by someone
    not assigned), blockers cleared (unblocked by someone not assigned), co-assigned units; per person help given,
    received, reciprocity; team density, reciprocity, betweenness and the people who connect separate groups."""
    lo, as_of, window = window_bounds(inp)
    people = list(inp["people"])
    if len(set(people)) != len(people):
        raise ValueError("duplicate person id")
    ps = set(people)
    rv: dict[tuple, set] = {}
    bl: dict[tuple, set] = {}
    co: dict[tuple, F] = {}
    for pj in inp["projects"]:
        units = effort_units(pj)["units_cu"]
        byid = {t["id"]: t for t in pj["tasks"]}
        for e in pj.get("events") or []:
            a = e.get("actor_id")
            t = byid.get(e["task_id"])
            if a not in ps or t is None or not lo <= d(e["date"]) <= as_of:
                continue
            who = set(t.get("assignees") or [])
            if a in who:
                continue
            if e["type"] == "status" and norm_status(e.get("from")) == "in_review" and norm_status(e.get("to")) == "done":
                tgt = rv
            elif e["type"] == "unblocked":
                tgt = bl
            else:
                continue
            for b in who & ps:
                tgt.setdefault((a, b), set()).add((pj["id"], t["id"]))
        for t in work_items(pj):
            if t["status"] != "done" or not t.get("completed_date") or not lo <= d(t["completed_date"]) <= as_of:
                continue
            who = sorted(set(t.get("assignees") or []))
            if len(who) < 2:
                continue
            for a in who:
                if a not in ps:
                    continue
                sa = F(share(units[t["id"]], who, a), 100)
                if sa == 0:
                    continue  # a zero-unit share is not help
                for b in who:
                    if b != a and b in ps:
                        co[(a, b)] = co.get((a, b), F(0)) + sa
    keys = sorted(set(rv) | set(bl) | set(co))
    w = {k: len(rv.get(k, ())) + len(bl.get(k, ())) + co.get(k, F(0)) for k in keys}
    edges = [{"from": a, "to": b, "reviews": len(rv.get((a, b), ())), "blockers_cleared": len(bl.get((a, b), ())),
              "co_assigned_units": frac(co.get((a, b), F(0))), "weight": frac(w[(a, b)])} for a, b in keys]
    rows = []
    for p in sorted(people):
        given = sum((w[k] for k in keys if k[0] == p), F(0))
        recv = sum((w[k] for k in keys if k[1] == p), F(0))
        mutual = sum((min(w[k], w.get((k[1], k[0]), F(0))) for k in keys if k[0] == p), F(0))
        helped = len({k[1] for k in keys if k[0] == p})
        helped_by = len({k[0] for k in keys if k[1] == p})
        rows.append({"person_id": p, "help_given": frac(given), "help_received": frac(recv),
                     "people_helped": helped, "helped_by": helped_by,
                     "reciprocity": frac(mutual / given) if given else None,
                     "text": f"Helped {helped} {'person' if helped == 1 else 'people'}, helped by {helped_by}"})
    n = len(people)
    adj = {p: set() for p in people}
    for a, b in keys:
        adj[a].add(b)
        adj[b].add(a)
    btw = _betweenness(sorted(people), adj)
    comps = _components(sorted(people), adj)
    cut = sorted(p for p in people if _components([q for q in sorted(people) if q != p],
                                                     {q: adj[q] - {p} for q in people if q != p}) > comps)
    for r in rows:
        r["betweenness"] = frac(btw[r["person_id"]])
        r["connector"] = r["person_id"] in cut
    total_w = sum(w.values(), F(0))
    mutual_all = sum((min(w[k], w.get((k[1], k[0]), F(0))) for k in keys), F(0))
    base = {"schema": "reckon.collaboration_result.v1", "as_of": iso(as_of), "window_days": window, "people": rows,
            "edges": edges, "components": comps, "connectors": cut}
    if n < 3 or not keys:
        return {**base, "available": False, "reason": "not_enough_people" if n < 3 else "no_collaboration",
                "density": None, "density_display": None, "reciprocity": None, "text": None}
    dens = F(len(keys), n * (n - 1))
    txt = (f"{len(cut)} {'person connects' if len(cut) == 1 else 'people connect'} otherwise separate groups"
           if cut else "No one person holds the team together")
    return {**base, "available": True, "reason": None, "density": frac(dens), "density_display": fmt2(dens),
            "reciprocity": frac(mutual_all / total_w), "text": txt}


def _betweenness(nodes: list[str], adj: dict) -> dict[str, F]:
    """Brandes on the undirected, unweighted help graph; exact; normalised by (n-1)(n-2)/2 (0 when n < 3)."""
    bc = {v: F(0) for v in nodes}
    for s in nodes:
        stack, pred = [], {v: [] for v in nodes}
        sigma = {v: 0 for v in nodes}
        dist = {v: -1 for v in nodes}
        sigma[s], dist[s] = 1, 0
        q = [s]
        while q:
            v = q.pop(0)
            stack.append(v)
            for x in sorted(adj[v]):
                if dist[x] < 0:
                    dist[x] = dist[v] + 1
                    q.append(x)
                if dist[x] == dist[v] + 1:
                    sigma[x] += sigma[v]
                    pred[x].append(v)
        delta = {v: F(0) for v in nodes}
        while stack:
            x = stack.pop()
            for v in pred[x]:
                delta[v] += F(sigma[v], sigma[x]) * (1 + delta[x])
            if x != s:
                bc[x] += delta[x]
    n = len(nodes)
    norm = F((n - 1) * (n - 2), 2) if n >= 3 else None
    return {v: (bc[v] / 2 / norm if norm else F(0)) for v in nodes}


def _components(nodes: list[str], adj: dict) -> int:
    seen, k = set(), 0
    for s in nodes:
        if s in seen:
            continue
        k += 1
        stack = [s]
        seen.add(s)
        while stack:
            v = stack.pop()
            for x in adj[v]:
                if x not in seen and x in adj:
                    seen.add(x)
                    stack.append(x)
    return k
