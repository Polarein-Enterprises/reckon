"""Round 5: confirmatory test of the [start, finish] day-count refit (32_label.py) on 2021 Q3.

32_label.py: refitting the duration blend on the engine's own day count (working days in [start, finish], min 1) and
dropping the "+ 1" gave MAE 15.77 vs 15.84 on 2021 H1 unseen workspaces, CI [-0.16, +0.01]: not below 0, so not
shipped. The P50 was better calibrated (coverage 0.49 vs 0.53) and 1-day tasks were 1 day closer. 2021 H1 had been
scored before, so that test was weak either way.

Pre-registered (before any Q3 number for the refit was computed):
  Window: tasks started 2021-07-01..09-30, ALL workspaces (fitted and unfitted), both models refitted on fitted
  workspaces before 2021-07-01; the refit's P85 offset is 0.57, chosen on 2020 in 32_label.py (not re-chosen).
  Q3 was scored before only with the production model (34/35_switch*.py), never with the refit.
  Ship the refit if the MAE difference (refit - production, engine units) has a 90% workspace-cluster CI below 0 and
  P85 coverage (finished + open half) is not further from 0.85 than production's by more than 0.02.
"""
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
_s = importlib.util.spec_from_file_location("lab", os.path.join(ROOT, "ml", "r5", "32_label.py"))
L = importlib.util.module_from_spec(_s)
_s.loader.exec_module(L)
Q3 = (pd.Timestamp("2021-07-01"), pd.Timestamp("2021-10-01"))


def main():
    df = L.relabel(C.load())
    base = df[~df.unseen_r2]
    off = json.load(open(os.path.join(L.OUT, "r5_label.json")))["select_2020"]["offset_new"]
    v = df[(df.t0 >= Q3[0]) & (df.t0 < Q3[1])]
    mn, mo = L.fit(base, Q3[0], True), L.fit(base, Q3[0], False)
    q, qo = mn.predict(v), mo.predict(v)
    pn50, pn85 = L.engine_p(q[0.5], True), L.engine_p(q[0.85] + off, True)
    po50, po85 = L.engine_p(qo[0.5], False), L.engine_p(qo[0.85] + L.OFF_OLD, False)
    res = {}
    for name, m in [("all", np.ones(len(v), bool)), ("seen", ~v.unseen_r2.to_numpy()), ("unseen", v.unseen_r2.to_numpy())]:
        sub = v[m]
        sp, ae_p = L.score(sub, po50[m], po85[m])
        sn, ae_n = L.score(sub, pn50[m], pn85[m])
        ws = sub.ws.to_numpy()[sub.event.to_numpy()]
        res[name] = dict(production=sp, refit=sn, ci_MAE=C.cluster_boot_diff(pd.Series(ws), ae_n, ae_p),
                         n_fin=int(sub.event.sum()), n_ws=int(sub.ws.nunique()))
        print(name, res[name]["n_fin"], res[name]["n_ws"], "prod", round(sp["MAE_wd"], 3), round(sp["cov85_all"], 3),
              round(sp["cov50_all"], 3), "refit", round(sn["MAE_wd"], 3), round(sn["cov85_all"], 3), round(sn["cov50_all"], 3),
              "CI", [round(c, 3) for c in res[name]["ci_MAE"]], flush=True)
    a = res["all"]
    res["ship"] = bool(a["ci_MAE"][1] < 0 and abs(a["refit"]["cov85_all"] - 0.85) <= abs(a["production"]["cov85_all"] - 0.85) + 0.02)
    print("ship", res["ship"])
    json.dump(res, open(os.path.join(L.OUT, "r5_label_confirm.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
