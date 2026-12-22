"""Round 3 section of REPORT.md: what was built into Reckon's engine, from ml/out/r2/production_checks.json."""
from __future__ import annotations

import json
import os

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
O = os.path.join(HERE, "out", "r2")
ROOT = os.path.dirname(HERE)


def f(x, d=2):
    return "-" if x is None else f"{x:,.{d}f}"


def ci(c):
    return f"[{c[0]:+.2f}, {c[1]:+.2f}]"


def tbl(rows, head):
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def capped():
    out = []
    for m, nice in [("TabMModel", "TabM"), ("FTT", "FT-Transformer")]:
        p = os.path.join(O, f"search_{m}.json")
        if not os.path.exists(p):
            continue
        tr = json.load(open(p)).get("trials", [])
        hit = [t for t in tr if t.get("budget_hit")]
        ids = ", ".join(str(t.get("trial", t.get("number"))) for t in hit)
        out.append((nice, len(tr), len(hit), ids or "-"))
    return out


def section() -> str:
    R = json.load(open(os.path.join(O, "production_checks.json")))
    M = json.load(open(os.path.join(ROOT, "packages", "metrics", "src", "learned", "models.json")))
    L = []
    w = L.append
    w("## Round 3: the winners, built into Reckon\n")
    w("The owner asked for only the best model to be built, as Reckon will hold many different projects. Under the "
      "round-2 rule the winners are: **finish date (F2): linear quantile regression** (beats Monte Carlo x 9/8 on "
      "unseen projects with a CI; nothing beat it). **Task duration (F1): ridge** (no learned model beat both Reckon's "
      "current median-by-size and ridge, so the simplest model the results support is ridge, which itself beats the "
      "current method). Each replaces the current method for its prediction in `packages/metrics`; nothing runs side "
      "by side. MATH_SPEC section 27 (1.6.0) defines both exactly. Client feedback is not in the app.\n")
    w("### R3.1 Restricting to inputs Reckon has\n")
    w("Reckon's tasks have no Jira priority, labels, components, comments, issue type, reporter or links, and its "
      "projects are not Jira fix versions. So each winner was refitted on the inputs Reckon can compute "
      "(`ml/r2/17_production.py`):\n")
    w(f"- **Ridge, Reckon inputs** ({len(M['task_duration']['features'])} of 36 features): "
      + ", ".join(f"`{x}`" for x in M["task_duration"]["features"]) + ". Same alpha as the round-2 search "
      f"({R['f1']['alpha']:.0f}). `year` is dropped (a model in production cannot extrapolate it).")
    w("- **Linear QR, Reckon inputs** (14 features): the round-2 features with `team_pace` (a Jira-project pace) "
      "replaced by `vpace`, the pace of the project's own finished tasks before the forecast date, shrunk the same "
      "way. The B quantiles come from an item-count simulation over the project's last 60 working days, as in round 2.\n")
    w("These checks are **post-hoc**: the 2020 holdouts had already been scored in round 2 (the F2 one twice, see "
      "R2.9). They confirm that the restricted models keep the win; they did not choose them.\n")
    # F1 table
    rows = []
    for fold in R["f1"]["posthoc_cv"]:
        rows.append((fold["fold"], f(fold["RidgeR"]["unseen"]["MAE_wd"]), f(fold["Ridge36"]["unseen"]["MAE_wd"]),
                     f(fold["SizeMedian"]["unseen"]["MAE_wd"]), f(fold["RidgeR"]["unseen"]["logMAE"], 3),
                     f(fold["SizeMedian"]["unseen"]["logMAE"], 3), f(fold["RidgeR"]["unseen"]["cov_P85"], 3)))
    fr = R["f1"]["posthoc_fresh"]
    rows.append(("2020 (post-hoc)", f(fr["RidgeR"]["unseen"]["MAE_wd"]), f(fr["Ridge36"]["unseen"]["MAE_wd"]),
                 f(fr["SizeMedian"]["unseen"]["MAE_wd"]), f(fr["RidgeR"]["unseen"]["logMAE"], 3),
                 f(fr["SizeMedian"]["unseen"]["logMAE"], 3), f(fr["RidgeR"]["unseen"]["cov_P85"], 3)))
    w("### R3.2 Task duration: ridge on Reckon inputs (UNSEEN workspaces)\n")
    w(tbl(rows, ["split", "MAE wd, ridge (Reckon inputs)", "MAE wd, ridge (the 35 non-year features)", "MAE wd, current (median by size)",
                 "logMAE, ridge (Reckon)", "logMAE, current", "P85 coverage, ridge (Reckon)"]))
    c = fr["RidgeR"]["unseen"]["ci"]
    w(f"\n2020, unseen, 90% cluster-bootstrap CI of the difference: MAE vs current {ci(c['MAE_diff_vs_SizeMedian_90CI'])} "
      f"working days, logMAE vs current {ci(c['logMAE_diff_vs_SizeMedian_90CI'])}: **better than the current method**. "
      f"Against ridge on the 35 non-year features: {ci(c['MAE_diff_vs_Ridge36_90CI'])} days, the price of the missing Jira-only "
      "inputs. P85 covers 80.8% of unseen 2020 tasks (target 85%), so the ageing chart flags about 1 task in 5 rather "
      "than 1 in 7. Fitted on "
      f"{M['task_duration']['n_train']:,} finished tasks; conformal shifts from the newest {M['task_duration']['n_inner']:,}.\n")
    # F2 table
    P = R["f2"]["posthoc"]
    rows = []
    for name, v in P.items():
        a, u = v["all"], v["unseen"]
        rows.append((name if name != "fresh2020" else "2020 (post-hoc)", a["MC98"]["n"],
                     f(a["MC98"]["pinball85"]), f(a["LQR"]["pinball85"]), f(a["LQRv"]["pinball85"]),
                     f(a["MC98"]["cov_P85"], 3), f(a["LQR"]["cov_P85"], 3), f(a["LQRv"]["cov_P85"], 3),
                     f(u["MC98"]["pinball85"]), f(u["LQRv"]["pinball85"])))
    w("### R3.3 Finish date: linear QR on Reckon inputs\n")
    w(tbl(rows, ["split", "origins", "pinball85 MC x 9/8 (current)", "pinball85 LQR round 2", "pinball85 LQR Reckon",
                 "P85 cov current", "P85 cov LQR round 2", "P85 cov LQR Reckon", "UNSEEN pinball85 current",
                 "UNSEEN pinball85 LQR Reckon"]))
    c = P["fresh2020"]["ci_all"]
    w(f"\n2020, 90% cluster-bootstrap CI of the difference: pinball85 vs current {ci(c['pinball85_LQRv_vs_MC98_90CI'])}, "
      f"P50 absolute error vs current {ci(c['AE50_LQRv_vs_MC98_90CI'])} working days: **far better than the current "
      f"method**. Against the round-2 model: {ci(c['pinball85_LQRv_vs_LQR_90CI'])}, about one working day of pinball "
      "loss lost by using the project's own pace instead of the Jira project's. The QR set `vpace`'s P85 coefficient "
      "to 0; age of the release, work started and the simulated B50 carry the forecast. Fitted on "
      f"{M['finish_date']['n_fit']:,} origins, conformal shifts from the newest {M['finish_date']['n_shift']:,}.\n")
    w("### R3.4 How it works in the engine, and what happens with too little history\n")
    w("- **Finish date.** The points Monte Carlo runs exactly as before (same seed and draws). The model's P50/P85/P95 "
      "then become the corrected P50/P85/P95 through a monotone map of the raw runs, so dates, chance by target and the "
      "dot plot all follow the model while the runs keep their order. It needs **5 finished tasks, 3 open tasks and at "
      "least one completion in the last 60 working days**. Without them, or if a raw quantile never finishes, the "
      "forecast uses the previous factor 9/8 (or the workspace factor) and says why in `correction_note`; the "
      "\"how is this calculated\" panel shows that reason. Projects not eligible for Monte Carlo at all still get "
      "earned-value pace or the rough estimate, as before.")
    w("- **Task duration (ageing chart).** Every started task gets P50/P85 from the model; there is no \"not enough "
      "history\" state. A missing input (no points, title, estimate or assignee) sits at the training average, so a "
      "bare task gets roughly the overall typical time (about 7 and 29 working days). Workspace counts use the "
      "projects passed to the engine: the project, plus the workspace's other projects when its own history is short "
      "(the app now loads their assignees too).")
    w("- **Setting.** `mc.correction: \"factor\"` restores the previous behaviour exactly; the app does not expose it.")
    w("- **Exactness.** Model arithmetic is IEEE double in a fixed order and every output is a whole number of "
      "working days. TS and the Python reference agree on all 204 goldens (8 new `learned_*`, 12 earlier ones pinned "
      "to the factor with unchanged values) and on 17,198 random cross-check cases over two seeds (on the first seed, "
      "52 of 104 Monte Carlo forecasts took the learned path and 52 the fallback).\n")
    w("### R3.5 Neural search runs cut short by the 25-minute cap\n")
    w(tbl(capped(), ["model", "search trials", "trials that hit the cap", "trial numbers"]))
    w("\nCapped trials were scored at the epoch they reached. No CV or fresh fit was capped. Neither network won, so "
      "the caps did not change what was built, but they may understate the networks.\n")
    return "\n".join(L)
