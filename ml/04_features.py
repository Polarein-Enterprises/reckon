"""Build the leakage-free task table from data/issues/*.parquet -> data/tasks.parquet.

t0 = first status change into an in-progress category. Every forecast feature uses only information timestamped
before t0 (field values replayed from the changelog; pools/paces from completions before t0).
Applies ML_PLAN 3.3 filters and writes the counts each rule removed to ml/out/filter_counts.json.
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd

GOOD_RES = {"fixed", "done", "resolved", "complete", "completed", "implemented", "delivered", "released", ""}
CANCEL_RES = {"won't fix", "won't do", "duplicate", "invalid", "incomplete", "cannot reproduce", "not a problem",
              "abandoned", "obsolete", "rejected", "out of date", "auto closed", "not a bug", "workaround", "won't fix "}
NEW_NAMES = {"open", "to do", "todo", "backlog", "new", "reopened", "triage", "needs triage", "submitted"}
PROG_NAMES = {"in progress", "in development", "in review", "patch available", "code review", "review", "in qa",
              "testing", "in testing", "development"}
DONE_NAMES = {"resolved", "closed", "done", "complete", "completed", "fixed", "released"}
PRIO = {"blocker": 5, "highest": 5, "critical": 4, "high": 4, "major": 3, "medium": 3, "normal": 3, "minor": 2,
        "low": 2, "trivial": 1, "lowest": 1}

FEATURES = {
    "task": ["log_points", "has_points", "prio", "n_labels", "n_components", "log_est_h", "has_est", "n_deps",
             "blocked", "type_bug", "type_story", "type_task", "type_improvement", "type_feature", "type_epic",
             "type_other"],
    "text": ["title_len", "log_desc_len", "has_acceptance", "n_comments_t0"],
    "people": ["log_wip", "person_pace", "person_n", "team_pace", "has_reviewer", "assignee_is_reporter"],
    "time": ["log_wait", "log_assign_lag", "has_due", "due_slack", "thr_regime", "scope_week", "log_open",
             "log_age", "dow", "year"],
}
ALL_FEATURES = [f for g in FEATURES.values() for f in g]


def wd(a, b):
    """Working days (Mon-Fri) between datetime arrays a <= b, as busday_count of their dates."""
    a = pd.to_datetime(a).values.astype("datetime64[D]")
    b = pd.to_datetime(b).values.astype("datetime64[D]")
    ok = ~(np.isnat(a) | np.isnat(b))
    out = np.full(len(a), np.nan)
    out[ok] = np.busday_count(a[ok], b[ok])
    return out


def _j(s):
    return json.loads(s) if isinstance(s, str) else []


def status_maps(df):
    m = {}
    g = df.groupby(["repo", "status_now"]).cat_now.agg(lambda s: s.value_counts().index[0])
    for (repo, name), cat in g.items():
        m[(repo, name)] = cat
    return m


def cat_of(m, repo, name):
    c = m.get((repo, name))
    if c in ("new", "indeterminate", "done"):
        return c
    if name in DONE_NAMES:
        return "done"
    if name in PROG_NAMES or "progress" in name or "review" in name or "develop" in name:
        return "indeterminate"
    if name in NEW_NAMES:
        return "new"
    return None


def replay(events, t0, current, conv=lambda x: x):
    """events: list of [time_str, from, to]; value at t0, or current if no changes."""
    if not events:
        return conv(current)
    if t0 is None or pd.isna(t0):
        return conv(current)
    t0s = str(t0)
    prev = None
    for e in events:
        if e[0] <= t0s:
            prev = e
        else:
            break
    return conv(prev[2] if prev is not None else events[0][1])


def fnum(x):
    try:
        v = float(x)
        return v if v == v else np.nan
    except (TypeError, ValueError):
        return np.nan


def per_issue(r, smap):
    st = _j(r.status_events)
    t0 = done = None
    reopen = bounces = 0
    last_cat = None
    for t, fr, to in st:
        ct, cf = cat_of(smap, r.repo, to), cat_of(smap, r.repo, fr)
        if ct == "indeterminate" and t0 is None:
            t0 = t
        if ct == "done":
            done = t
        if cf == "done" and ct != "done":
            reopen += 1
        if "review" in (fr or "") and ct != "done" and "review" not in (to or ""):
            bounces += 1
        last_cat = ct
    if done is None and r.cat_now == "done" and pd.notna(r.resolutiondate):
        done = str(r.resolutiondate)
    if done is not None and r.cat_now != "done":
        done = None  # re-opened and still open
    res = (r.resolution or "").lower()
    cancelled = r.cat_now == "done" and res not in GOOD_RES
    if t0 is None and done is not None and st:
        # moved straight to done: never started (ML_PLAN 3.3 drops these)
        pass
    t0ts = pd.Timestamp(t0) if t0 else None
    ae = _j(r.assignee_events)
    first_assign = next((e[0] for e in ae if e[2]), None)
    if first_assign is None and r.assignee_now and not ae:
        first_assign = str(r.created)
    assignee = replay([[e[0], e[1], e[2]] for e in ae], t0ts, r.assignee_now)
    pts = replay(_j(r.points_events), t0ts, r.points_now, fnum)
    est = replay(_j(r.est_events), t0ts, r.est_now, fnum)
    due = replay(_j(r.due_events), t0ts, r.due_now, lambda x: x)
    prio = replay(_j(r.priority_events), t0ts, r.priority_now, lambda x: x)
    links = [e for e in _j(r.link_events) if t0 is None or e[0] <= t0]
    deps = sum(1 for e in links if e[2] and ("block" in e[2].lower() or "depend" in e[2].lower()))
    blocked = sum(1 for e in links if e[2] and "blocked by" in e[2].lower()) - \
        sum(1 for e in links if e[1] and "blocked by" in e[1].lower() and not e[2])
    lf = _j(r.labels_first)
    n_labels = len((lf[0][1] or "").split()) if lf else r.n_labels_now
    cf_ = _j(r.component_first)
    n_comp = len([x for x in (cf_[0][1] or "").split(",") if x.strip()]) if cf_ else r.n_components_now
    de = _j(r.desc_events)
    if de and t0 and de[0][0] > t0:
        dlen, acc = de[0][1], de[0][2]
    else:
        dlen, acc = r.desc_len_now, r.accept_now
    ncom = sum(1 for c in _j(r.comment_times) if t0 and c <= t0)
    lnk = _j(r.links_now)
    bugs = sum(1 for l in lnk if (l[1] or "").lower() == "bug")
    fv = _j(r.fixversions)
    fve = _j(r.fixver_events)
    fv_name = fv[0][0] if fv else None
    fv_added = next((e[0] for e in fve if e[2] == fv_name), str(r.created)) if fv_name else None
    return dict(t0=t0, done=done, cancelled=cancelled, reopens=reopen, review_bounces=bounces, assignee=assignee,
                first_assign=first_assign, points=pts, est_s=est, due=due, prio=PRIO.get(str(prio).lower(), 3),
                n_deps=deps, blocked=int(blocked > 0), n_labels=n_labels, n_components=n_comp, desc_len=dlen,
                has_acceptance=int(bool(acc)), n_comments_t0=ncom, linked_bugs=bugs, fixversion=fv_name,
                fv_release=fv[0][1] if fv else None, fv_added=fv_added)


def expanding_lookup(group_keys, event_t, event_v, query_keys, query_t):
    """For each query (key, t): count and sum of events of the same key with time < t. Vectorised by sorting."""
    ev = pd.DataFrame({"k": group_keys, "t": event_t, "v": event_v}).dropna(subset=["t"]).sort_values(["k", "t"])
    ev["cs"] = ev.groupby("k").v.cumsum()
    ev["cn"] = ev.groupby("k").cumcount() + 1
    q = pd.DataFrame({"k": query_keys, "t": query_t, "i": np.arange(len(query_keys))}).sort_values("t")
    ev = ev.sort_values("t")
    m = pd.merge_asof(q.dropna(subset=["t"]), ev[["k", "t", "cs", "cn"]], on="t", by="k", allow_exact_matches=False)
    out_n = np.zeros(len(query_keys))
    out_s = np.zeros(len(query_keys))
    out_n[m.i.values] = m.cn.fillna(0).values
    out_s[m.i.values] = m.cs.fillna(0).values
    return out_n, out_s


def main(src="data/issues", dst="data/tasks.parquet"):
    df = pd.read_parquet(src)
    counts = {"raw_issues": len(df)}
    smap = status_maps(df)
    rows = [per_issue(r, smap) for r in df.itertuples(index=False)]
    x = pd.concat([df[["repo", "key", "project", "issuetype", "subtask", "created", "resolutiondate", "resolution",
                       "cat_now", "summary_len", "reporter", "status_now"]].reset_index(drop=True),
                   pd.DataFrame(rows)], axis=1)
    for c in ["t0", "done", "first_assign", "fv_added"]:
        x[c] = pd.to_datetime(x[c], errors="coerce", format="mixed")
    x["due"] = pd.to_datetime(x["due"], errors="coerce", format="mixed")
    x["fv_release"] = pd.to_datetime(x["fv_release"], errors="coerce")
    x["created"] = pd.to_datetime(x.created)
    x["ws"] = x.repo + "/" + x.project.astype(str)
    x["person"] = np.where(x.assignee.notna(), x.repo + ":" + x.assignee.astype(str), None)
    x["resolved_any"] = x.done.where(x.done.notna(), pd.to_datetime(x.resolutiondate).where(x.cat_now == "done"))
    data_end = x[["created", "resolved_any", "t0"]].max().max()
    counts["data_end"] = str(data_end)

    # ---- project-level context uses ALL issues (incl. unstarted) but only events before t0
    has_review = x.groupby("ws").status_now.agg(lambda s: s.str.contains("review").any())
    x["has_reviewer"] = x.ws.map(has_review).astype(int)

    # ---- filters (ML_PLAN 3.3)
    keep = pd.Series(True, index=x.index)

    def drop(name, mask):
        nonlocal keep
        n = int((keep & mask).sum())
        counts[f"drop_{name}"] = n
        keep &= ~mask

    drop("subtask", x.subtask)
    drop("cancelled", x.cancelled)
    drop("never_started", x.t0.isna())
    bulk = (pd.to_datetime(x.resolutiondate) - x.created).dt.total_seconds() < 60
    drop("bulk_import_60s", bulk.fillna(False))
    x["event"] = x.done.notna() & (x.done >= x.t0)
    drop("done_before_start", x.done.notna() & (x.done < x.t0))
    x["cycle_wd"] = np.maximum(1, wd(x.t0, x.done))
    drop("cycle_gt_400", x.event & (x.cycle_wd > 400))
    day_done = x[x.event].groupby([x.person, x.done.dt.date]).size()
    bots = set(day_done[day_done > 30].index.get_level_values(0))
    drop("bot_assignee_gt30_per_day", x.person.isin(bots))
    drop("no_assignee_at_t0", x.person.isna())
    t = x[keep].copy()
    n_ws = t[t.event].groupby("ws").size()
    small = ~t.ws.isin(n_ws[n_ws >= 200].index)
    counts["drop_workspace_lt200"] = int(small.sum())
    t = t[~small].copy()
    counts["kept_tasks"] = len(t)
    counts["kept_completed"] = int(t.event.sum())
    counts["kept_censored_open"] = int((~t.event).sum())
    counts["workspaces"] = int(t.ws.nunique())
    counts["people"] = int(t.person.nunique())
    counts["repos"] = int(t.repo.nunique())

    # ---- censoring for open tasks: age at data end
    t["y_wd"] = np.where(t.event, t.cycle_wd, np.maximum(1, wd(t.t0, pd.Series(data_end, index=t.index))))

    # ---- t0 features
    t["log_points"] = np.log1p(t.points.clip(lower=0).fillna(0))
    t["has_points"] = t.points.notna().astype(int)
    t["log_est_h"] = np.log1p((t.est_s / 3600).clip(lower=0).fillna(0))
    t["has_est"] = t.est_s.notna().astype(int)
    it = t.issuetype.str.lower().fillna("")
    for k in ["bug", "story", "task", "improvement", "feature", "epic"]:
        t[f"type_{k}"] = (it.str.contains(k)).astype(int)
    t["type_other"] = (t[[f"type_{k}" for k in ["bug", "story", "task", "improvement", "feature", "epic"]]].sum(axis=1) == 0).astype(int)
    t["title_len"] = t.summary_len
    t["log_desc_len"] = np.log1p(t.desc_len.fillna(0))
    t["log_wait"] = np.log1p(wd(t.created, t.t0))
    t["log_assign_lag"] = np.log1p(np.clip(wd(t.created, t.first_assign.fillna(t.t0)), 0, None))
    t["has_due"] = (t.due.notna() & (t.due >= t.created)).astype(int)
    t["due_slack"] = np.where(t.has_due == 1, np.clip(wd(t.t0, t.due.fillna(t.t0)), -60, 250), 0)
    t["assignee_is_reporter"] = (t.assignee.astype(str) == t.reporter.astype(str)).astype(int)
    t["dow"] = t.t0.dt.dayofweek
    t["year"] = t.t0.dt.year

    # WIP: person's tasks started before t0 minus finished before t0
    end_or_inf = t.done.where(t.event, pd.Timestamp("2100-01-01"))
    n_s, _ = expanding_lookup(t.person.values, t.t0.values, np.ones(len(t)), t.person.values, t.t0.values)
    n_d, _ = expanding_lookup(t.person.values, end_or_inf.values, np.ones(len(t)), t.person.values, t.t0.values)
    t["log_wip"] = np.log1p(np.clip(n_s - n_d, 0, None))

    # paces from completions strictly before t0
    ly = np.log(t.cycle_wd.where(t.event))
    done_t = t.done.where(t.event)
    pn, ps = expanding_lookup(t.ws.values, done_t.values, ly.fillna(0).values, t.ws.values, t.t0.values)
    gm = float(ly.median())
    t["team_pace"] = (ps + 5 * gm) / (pn + 5)
    qn, qs = expanding_lookup(t.person.values, done_t.values, ly.fillna(0).values, t.person.values, t.t0.values)
    pmean = (qs + 10 * t.team_pace) / (qn + 10)
    t["person_pace"] = pmean - t.team_pace
    t["person_n"] = np.log1p(qn)
    # project throughput regime and scope growth
    d10 = t.t0 - pd.offsets.BDay(10)
    d40 = t.t0 - pd.offsets.BDay(40)
    a_n, _ = expanding_lookup(t.ws.values, done_t.values, np.ones(len(t)), t.ws.values, t.t0.values)
    b_n, _ = expanding_lookup(t.ws.values, done_t.values, np.ones(len(t)), t.ws.values, d10.values)
    c_n, _ = expanding_lookup(t.ws.values, done_t.values, np.ones(len(t)), t.ws.values, d40.values)
    t["thr_regime"] = np.log((a_n - b_n + 1) / ((b_n - c_n) / 3 + 1))
    # project-level created/resolved counts use all issues of kept workspaces (any status)
    allx = x[x.ws.isin(t.ws.unique())]
    cr_n, _ = expanding_lookup(allx.ws.values, allx.created.values, np.ones(len(allx)), t.ws.values, t.t0.values)
    cr20, _ = expanding_lookup(allx.ws.values, allx.created.values, np.ones(len(allx)), t.ws.values,
                               (t.t0 - pd.offsets.BDay(20)).values)
    rs_n, _ = expanding_lookup(allx.ws.values, allx.resolved_any.values, np.ones(len(allx)), t.ws.values, t.t0.values)
    t["scope_week"] = np.log1p((cr_n - cr20) / 4)
    t["log_open"] = np.log1p(np.clip(cr_n - rs_n, 0, None))
    first = allx.groupby("ws").created.min()
    t["log_age"] = np.log1p(wd(t.ws.map(first), t.t0))
    t["team"] = t.ws
    t["size_class"] = pd.cut(t.points.fillna(-1), [-2, -0.5, 1, 2, 3, 5, 8, 1e9],
                             labels=["none", "XS", "S", "M", "L", "XL", "XXL"]).astype(str)
    keep_cols = ["repo", "ws", "team", "person", "key", "issuetype", "fixversion", "fv_release", "fv_added", "created",
                 "t0", "done", "event", "cycle_wd", "y_wd", "size_class", "points", "reopens", "review_bounces",
                 "linked_bugs", "due"] + ALL_FEATURES
    t[keep_cols].to_parquet(dst, index=False)
    os.makedirs("ml/out", exist_ok=True)
    json.dump(counts, open("ml/out/filter_counts.json", "w"), indent=1)
    print(json.dumps(counts, indent=1))


if __name__ == "__main__":
    main(*sys.argv[1:])
