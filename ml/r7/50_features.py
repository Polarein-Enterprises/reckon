"""Round 7, step 1: 46 forecast variables per task (REAL, Public Jira Dataset) -> data/tasks_r7.parquet.

The 35 round-1 variables (ml/04_features.py, minus `year`, which only encodes the calendar) plus 11 new ones, all
known on the start day t0 (completions counted strictly before t0):

  person_type_pace     the assignee's shrunk mean log cycle on this issue type, relative to the team's on that type
  team_type_pace       the workspace's shrunk mean log cycle on this issue type, relative to its overall pace
  team_prio_pace       the same for this priority
  person_recent_pace   the assignee's completions in the last 60 calendar days (shrunk, relative to the team)
  person_tenure        log(1 + working days since the assignee's first started task in the workspace)
  person_idle          log(1 + working days since the assignee's last completion), NaN before the first one
  team_people          log(1 + distinct assignees seen in the workspace before t0)
  ws_wip               log(1 + workspace tasks started before t0 and not finished before t0)
  has_fixversion       a fix version was set on or before t0
  month_sin, month_cos the month of t0 on a circle (seasonality, not the year)
"""
from __future__ import annotations

import importlib.util
import os
import sys

import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
spec = importlib.util.spec_from_file_location("feat", os.path.join(ROOT, "ml", "04_features.py"))
feat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feat)
EL = feat.expanding_lookup

BASE = [f for f in feat.ALL_FEATURES if f != "year"]
NEW = ["person_type_pace", "team_type_pace", "team_prio_pace", "person_recent_pace", "person_tenure", "person_idle",
       "team_people", "ws_wip", "has_fixversion", "month_sin", "month_cos"]
ALL46 = BASE + NEW


def main():
    t = pd.read_parquet(os.path.join(ROOT, "data", "tasks.parquet"))
    ly = np.log(t.cycle_wd.where(t.event))
    done_t = t.done.where(t.event)
    lyv = ly.fillna(0).values
    typ = t.issuetype.fillna("?").str.lower()

    def rel(keys, prior, k):
        n, s = EL(keys, done_t.values, lyv, keys, t.t0.values)
        return (s + k * prior) / (n + k)
    tt = rel((t.ws + "|" + typ).values, t.team_pace.values, 5)
    t["team_type_pace"] = tt - t.team_pace
    t["team_prio_pace"] = rel((t.ws + "|" + t.prio.astype(str)).values, t.team_pace.values, 5) - t.team_pace
    t["person_type_pace"] = rel((t.person + "|" + typ).values, tt, 5) - tt
    n_all, s_all = EL(t.person.values, done_t.values, lyv, t.person.values, t.t0.values)
    n_old, s_old = EL(t.person.values, done_t.values, lyv, t.person.values, (t.t0 - pd.Timedelta(days=60)).values)
    t["person_recent_pace"] = ((s_all - s_old) + 3 * t.team_pace) / ((n_all - n_old) + 3) - t.team_pace
    first = t.groupby(["ws", "person"]).t0.transform("min")
    t["person_tenure"] = np.log1p(np.clip(feat.wd(first, t.t0), 0, None))
    # last completion of the assignee before t0
    ev = pd.DataFrame({"person": t.person, "t": done_t}).dropna().sort_values("t")
    q = pd.DataFrame({"person": t.person, "t": t.t0, "i": np.arange(len(t))}).sort_values("t")
    ev["last"] = ev.t
    m = pd.merge_asof(q, ev[["person", "t", "last"]], on="t", by="person", allow_exact_matches=False)
    last = pd.Series(pd.NaT, index=np.arange(len(t)), dtype="datetime64[us]")
    last.iloc[m.i.values] = m["last"].values
    idle = feat.wd(last.values, t.t0.values)
    t["person_idle"] = np.where(np.isnan(idle), np.nan, np.log1p(np.clip(idle, 0, None)))
    fp = t.groupby(["ws", "person"]).t0.min().reset_index()
    pn, _ = EL(fp.ws.values, fp.t0.values, np.ones(len(fp)), t.ws.values, t.t0.values)
    t["team_people"] = np.log1p(pn)
    end_or_inf = t.done.where(t.event, pd.Timestamp("2100-01-01"))
    sn, _ = EL(t.ws.values, t.t0.values, np.ones(len(t)), t.ws.values, t.t0.values)
    dn, _ = EL(t.ws.values, end_or_inf.values, np.ones(len(t)), t.ws.values, t.t0.values)
    t["ws_wip"] = np.log1p(np.clip(sn - dn, 0, None))
    t["has_fixversion"] = (t.fv_added.notna() & (t.fv_added <= t.t0)).astype(int)
    mo = t.t0.dt.month
    t["month_sin"], t["month_cos"] = np.sin(2 * np.pi * mo / 12), np.cos(2 * np.pi * mo / 12)
    assert len(ALL46) == 46, len(ALL46)
    t.to_parquet(os.path.join(ROOT, "data", "tasks_r7.parquet"), index=False)
    print(t[NEW].describe().T.to_string())


if __name__ == "__main__":
    main()
