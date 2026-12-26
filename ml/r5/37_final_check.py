"""Round 5: the shipped 1.7.0 duration forecast (day-count refit + track-record switch with margin) against 1.6.1, on
2021 Q3 (all workspaces) and on Polarein's Notion tasks. A check of the combination, not a fresh test: both parts were
decided on these windows (34-36). Engine units throughout."""
from __future__ import annotations

import importlib.util
import json
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def load(name, file):
    s = importlib.util.spec_from_file_location(name, os.path.join(ROOT, "ml", "r5", file))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


M = load("sm", "35_switch_margin.py")
S, L = M.S, M.L


def main():
    df = L.relabel(C.load())
    base = df[~df.unseen_r2]
    off = json.load(open(os.path.join(L.OUT, "r5_label.json")))["select_2020"]["offset_new"]
    mn, mo = L.fit(base, S.Q3[0], True), L.fit(base, S.Q3[0], False)
    pool = df[(df.t0 >= S.Q3[0] - pd.Timedelta(days=400)) & (df.t0 < S.Q3[1])].copy()
    q, qo = mn.predict(pool), mo.predict(pool)
    pool["l50"], pool["l85"] = L.engine_p(q[0.5], True), L.engine_p(q[0.85] + off, True)
    pool["e50"], pool["e85"] = S.empirical(df, pool)
    pool["y"] = pool.cycle_wd
    tgt = pool[pool.t0 >= S.Q3[0]].copy()
    s50, s85, use = M.switch(tgt, pool[pool.event], tgt.l50.to_numpy(), tgt.l85.to_numpy(), tgt.e50.to_numpy(), tgt.e85.to_numpy())
    o50, o85 = L.engine_p(qo[0.5], False)[(pool.t0 >= S.Q3[0]).to_numpy()], L.engine_p(qo[0.85] + L.OFF_OLD, False)[(pool.t0 >= S.Q3[0]).to_numpy()]
    res = {}
    for name, m in [("all", np.ones(len(tgt), bool)), ("seen", ~tgt.unseen_r2.to_numpy()), ("unseen", tgt.unseen_r2.to_numpy())]:
        sub = tgt[m]
        sp, ae_p = L.score(sub, o50[m], o85[m])
        sn, ae_n = L.score(sub, s50[m], s85[m])
        ws = sub.ws.to_numpy()[sub.event.to_numpy()]
        res[name] = dict(v161=sp, v170=sn, ci_MAE=C.cluster_boot_diff(pd.Series(ws), ae_n, ae_p), share_switched=float(use[m].mean()))
        print(name, "1.6.1", round(sp["MAE_wd"], 3), round(sp["cov85_all"], 3), round(sp["within1"], 3), "1.7.0", round(sn["MAE_wd"], 3),
              round(sn["cov85_all"], 3), round(sn["within1"], 3), "CI", [round(c, 3) for c in res[name]["ci_MAE"]],
              "switched", round(res[name]["share_switched"], 3), flush=True)
    json.dump(res, open(os.path.join(L.OUT, "r5_final_check_jira.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
