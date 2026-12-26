"""Round 2 section of ml/reports/REPORT.md, built only from ml/out/r2/*.json (every number measured)."""
from __future__ import annotations

import glob
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402

NICE = dict(SizeMedian="Reckon current: median by size", Ridge="Ridge (log time)", LGBMQ="LightGBM quantile (round-1 config)",
            AFT="Hierarchical log-normal AFT (survival)", LGBM="LightGBM (tuned)", XGB="XGBoost (tuned)",
            Cat="CatBoost (tuned)", XGBAFT="XGBoost AFT (survival)", RealMLP="RealMLP (pytabkit)", TabMModel="TabM",
            FTT="FT-Transformer", AutoGluon="AutoGluon (medium_quality ensemble)")
F2N = dict(MC98="MC x 9/8 (Reckon current)", MCF="MC x fitted factor", TAFT="Task-level MC, hier. AFT + conformal",
           TGBM="Task-level MC, LightGBM + conformal", LQR="Linear quantile regression (origin features)",
           DGBM="LightGBM quantile (origin features)")
LIC = [
    ("LightGBM 4.7", "MIT", "ran"), ("XGBoost 3.5", "Apache-2.0", "ran (incl. survival:aft)"),
    ("CatBoost 1.2", "Apache-2.0", "ran"), ("scikit-learn 1.10 (ridge, quantile regression)", "BSD-3-Clause", "ran"),
    ("Optuna 5.1 (search)", "MIT", "ran"), ("PyTorch 2.16 (CPU)", "BSD-3-Clause", "ran"),
    ("TabM (`tabm` 0.0.3, Yandex)", "Apache-2.0", "ran; k=16 members instead of 32 to fit 4 CPU cores"),
    ("FT-Transformer (`rtdl_revisiting_models` 0.0.2)", "MIT", "ran; d_block <= 96 on CPU"),
    ("RealMLP (`pytabkit` 1.8)", "Apache-2.0", "ran with a one-line shim: pytabkit imports torch.jit.script, removed in torch 2.16"),
    ("AutoGluon-Tabular 1.6", "Apache-2.0", "ran in a separate venv, without its torch/fastai neural nets (GBMs, RF, XT, KNN + weighted ensemble)"),
    ("TabPFN (v2 / 2.5 / 2.6 / 3)", "code Apache-2.0; v2 weights modified Apache with attribution; 2.5+ weights non-commercial (3.5: research/evaluation licence)",
     "NOT RUN: weights are served from huggingface.co (gated), which this environment's network policy blocks; 2.5+ licences also forbid production use. v2 is also limited to ~10k training rows"),
    ("lifelines (Cox / Weibull AFT)", "MIT", "NOT RUN: wheel build failed (autograd-gamma) on Python 3.13; survival is covered by the hierarchical AFT and XGBoost AFT"),
]


def tbl(rows, cols):
    out = ["| " + " | ".join(cols) + " |", "|" + "---|" * len(cols)]
    for r in rows:
        out.append("| " + " | ".join(str(c) for c in r) + " |")
    return "\n".join(out)


def f(x, d=2):
    return "null" if x is None else f"{x:.{d}f}"


def ci(c):
    return f"[{c[0]:+.2f}, {c[1]:+.2f}]"


def cia(c):
    return f"[{c[0]:.2f}, {c[1]:.2f}]"


def yn(b):
    return "yes" if b else "no"


def it_(m, v):
    return "-" if v is None or m == "AutoGluon" else v


def section():
    O = C.OUT
    F = json.load(open(os.path.join(O, "f1_fresh.json")))
    F2 = json.load(open(os.path.join(O, "f2_r2.json")))
    LC = json.load(open(os.path.join(O, "learning_curve.json"))) if os.path.exists(os.path.join(O, "learning_curve.json")) else None
    runs = [json.loads(l) for l in open(C.RUNLOG)]
    S = {json.load(open(p))["model"]: json.load(open(p)) for p in glob.glob(os.path.join(O, "search_*.json"))}
    cv = F["cv"]
    cand, dec = F["candidate"], F["decision"]
    fr = F["fresh"]
    L = []
    w = L.append
    w("## Round 2: benchmark against current tabular models (22 Dec 2026)\n")
    w("Requested: test Reckon's methods against the best current models and retrain if they lag. Select by grouped "
      "time-series CV (round-1 test sets were already seen). Score once on a fresh holdout. Recommend only on a "
      "confidence-interval win over Reckon's current method AND ridge on unseen projects. All data is REAL (Public Jira "
      "Dataset v7); nothing in round 2 is synthetic.\n")
    # ---- summary
    u = fr[cand]["unseen"]
    w("### R2.1 Answer\n")
    rec = "**recommended**" if dec["recommend"] else "**not recommended (nothing wins)**"
    w(f"- **F1 task duration:** the pre-registered candidate, chosen by CV, was **{NICE[cand]}**. On unseen workspaces "
      f"in the 2020 fresh holdout it scored P50 MAE {f(u['MAE_wd'])} wd against {f(fr['SizeMedian']['unseen']['MAE_wd'])} "
      f"for Reckon's median-by-size and {f(fr['Ridge']['unseen']['MAE_wd'])} for ridge. 90% CI of the MAE difference: "
      f"{ci(u['ci']['MAE_diff_vs_SizeMedian_90CI'])} against median-by-size and {ci(u['ci']['MAE_diff_vs_Ridge_90CI'])} against ridge. "
      f"Decision: {rec} (beats both on unseen with CI: {yn(dec['beats_both_on_unseen_with_CI'])}; not worse on seen: "
      f"{yn(dec['not_worse_on_seen'])}). No other model beats ridge with a CI below 0 either.")
    r_ = fr["Ridge"]["unseen"]
    w(f"- **What does beat Reckon's current F1 method:** every learned model, ridge included. Ridge on the 36 features "
      f"cuts unseen-project P50 MAE from {f(fr['SizeMedian']['unseen']['MAE_wd'])} to {f(r_['MAE_wd'])} wd (CI "
      f"{ci(r_['ci']['MAE_diff_vs_SizeMedian_90CI'])}) and logMAE from {f(fr['SizeMedian']['unseen']['logMAE'], 3)} to "
      f"{f(r_['logMAE'], 3)} (CI {ci(r_['ci']['logMAE_diff_vs_SizeMedian_90CI'])}), and brings P10-P90 coverage from an "
      f"over-wide {fr['SizeMedian']['unseen']['cov_P10_P90']:.0%} to {r_['cov_P10_P90']:.0%}. LightGBM, TabM, "
      f"FT-Transformer, CatBoost and AutoGluon are 0.1-0.3 wd better than ridge on point estimates and better on SEEN "
      f"workspaces, but on unseen projects the gap is inside the noise. Under the rule nothing is recommended. The measured "
      f"fact for the owner: a ridge model (cheap, transparent, no GPU) already beats the current method, and nothing "
      f"heavier is shown to beat ridge.")
    d2 = F2["decision"]
    a2 = F2["fresh"]["unseen"]
    w(f"- **F2 finish date:** Reckon's MC x 9/8 put the real finish inside its P85 date on only "
      f"**{F2['fresh']['all']['MC98']['cov_P85']:.1%}** of 2020 origins (round 1, 2019: 54.4%). The pre-registered "
      f"candidate **{F2N[d2['candidate']]}** beats MC x 9/8 by a wide margin but not the linear baseline "
      f"(unseen P85 pinball CI against the linear model {ci(a2[d2['candidate']]['ci']['pinball85_diff_vs_LQR_90CI'])}), so by the rule it is "
      f"{'recommended' if d2['recommend'] else 'not recommended'}. The **linear quantile-regression baseline** alone beats "
      f"MC x 9/8 on unseen projects: P85 pinball {f(a2['LQR']['pinball85'])} vs {f(a2['MC98']['pinball85'])} wd, CI "
      f"{ci(a2['LQR']['ci']['pinball85_diff_vs_MC98_90CI'])}; P50 MAE {f(a2['LQR']['MAE_P50_wd'], 1)} vs {f(a2['MC98']['MAE_P50_wd'], 1)} wd. "
      f"Its P85 coverage is {F2['fresh']['all']['LQR']['cov_P85']:.1%} overall. This is the strongest actionable finding of round 2.")
    w("")
    # ---- design
    w("### R2.2 Benchmarks consulted, and what could not run\n")
    w("TabArena (living benchmark, tabarena.ai; arXiv 2506.16791) and the TabPFN-3 / TabPFN-3.5 technical reports both put "
      "tabular foundation models (TabPFN 2.5+) at the top for small and medium data. Next come tuned and ensembled RealMLP, "
      "TabM, CatBoost and LightGBM, with AutoGluon ensembles strong overall. That defines the candidate list. Licences and "
      "status:\n")
    w(tbl([(a, b, c) for a, b, c in LIC], ["model / library", "licence", "status here"]))
    w("")
    w("### R2.3 Design (no leakage; the F1 fresh holdout touched once, the F2 one twice: see R2.9)\n")
    w("```\n" + C.__doc__.strip() + "\n```\n")
    rows = F["rows"]
    w(f"Fresh-holdout fit: {rows['fit']:,} rows ({rows['fit_done']:,} finished, the rest censored), inner slice "
      f"{rows['inner']:,}. Fresh holdout: {rows['fresh_seen']:,} tasks in {rows['seen_workspaces']} seen workspaces and "
      f"{rows['fresh_unseen']:,} tasks in {rows['unseen_workspaces']} UNSEEN workspaces. Fresh-holdout IDs sha256 "
      f"`{F['fresh_ids_sha256'][:16]}…`.\n")
    w("Intervals for every model come from split-conformal shifts of its centre (or of its own quantiles) on the inner "
      "slice. Non-survival models train on finished tasks only; the two survival models also use tasks still open at the "
      "cut (right-censored). `drop_year` was meant to be a searched on/off hyper-parameter because `year` can carry a censoring "
      "artefact for trees, but a bug made it a no-op: every fit used all 36 features (see R2.10). The decision rule was written into `ml/r2/11_f1_fresh.py` before that script ran.\n")
    # ---- search
    w("### R2.4 Hyper-parameter search (Optuna TPE, search split only)\n")
    srows = []
    for m in NICE:
        if m not in S:
            continue
        b = S[m]["best"]
        trials = S[m]["trials"]
        hit = sum(1 for t in trials if t.get("budget_hit"))
        srows.append((NICE[m], len(trials), f(b["score"], 4), f(b["val_seen"]["logMAE"], 4), f(b["val_unseen"]["logMAE"], 4),
                      it_(m, b.get("best_iter")), it_(m, b.get("n_iter")), hit,
                      "`" + json.dumps({k: (round(v, 4) if isinstance(v, float) else v) for k, v in b["params"].items()}) + "`"))
    w(tbl(srows, ["model", "trials", "objective", "seen logMAE", "unseen logMAE", "best epoch/round", "epochs/rounds run",
                  "trials hitting 25-min cap", "chosen parameters"]))
    w("\nCeilings: boosting 5,000 rounds with early stopping after 200 rounds without inner-slice improvement. Neural nets: "
      "400 epochs, early stopping patience 16 (RealMLP uses its own early stopping, same patience). Neural search trials "
      "had a 25-minute wall-clock cap on 4 CPU cores; CV and final fits had none. The training and validation loss of "
      "every round or epoch, the learning rate, and every trial are in `ml/out/r2/runs.jsonl.gz`.\n")
    # ---- CV
    w("### R2.5 Grouped time-series CV (model selection)\n")
    crow = []
    for m in sorted(cv, key=lambda m: cv[m]["unseen"]):
        files = sorted(glob.glob(os.path.join(O, f"cv_{m}_cv*.json")))
        R = [json.load(open(p)) for p in files]
        crow.append((NICE.get(m, m), f(cv[m]["unseen"], 4), f(cv[m]["seen"], 4), f(cv[m]["unseen_mae"]), f(cv[m]["seen_mae"]),
                     " / ".join(f(r["val_unseen"]["cov_P10_P90"]) for r in R),
                     " / ".join(str(it_(m, r["best_iter"])) for r in R)))
    w(tbl(crow, ["model", "unseen logMAE (mean of 3)", "seen logMAE", "unseen MAE wd", "seen MAE wd",
                 "unseen P10-P90 cov per fold", "best epoch/round per fold"]))
    w(f"\nCandidate (lowest unseen CV logMAE, baselines excluded): **{NICE[cand]}**.\n")
    # ---- fresh
    w("### R2.6 Fresh holdout (scored once)\n")
    frow = []
    for m in sorted(fr, key=lambda m: fr[m]["unseen"]["MAE_wd"]):
        s, uu = fr[m]["seen"], fr[m]["unseen"]
        frow.append((NICE.get(m, m) + (" **(candidate)**" if m == cand else ""), f(uu["MAE_wd"]), cia(uu["MAE_wd_90CI"]),
                     f(uu["MedAE_wd"]), f(uu["logMAE"], 3), f(uu["within50"], 3), f(uu["pinball50"]), f(uu["cov_P10_P90"], 3),
                     f(uu["cov_P85"], 3), f(s["MAE_wd"]), f(s["logMAE"], 3), f(s["cov_P10_P90"], 3)))
    w(tbl(frow, ["model", "UNSEEN MAE wd", "90% CI", "MedAE", "logMAE", "within 50%", "pinball50", "P10-P90 cov", "P85 cov",
                 "SEEN MAE wd", "seen logMAE", "seen P10-P90 cov"]))
    w("\nDifferences against both baselines on UNSEEN workspaces (workspace-cluster bootstrap, 90% CI, negative = better):\n")
    drow = []
    for m in fr:
        if m in ("SizeMedian", "Ridge"):
            continue
        c_ = fr[m]["unseen"]["ci"]
        drow.append((NICE.get(m, m), ci(c_["MAE_diff_vs_SizeMedian_90CI"]), ci(c_["MAE_diff_vs_Ridge_90CI"]),
                     ci(c_["logMAE_diff_vs_SizeMedian_90CI"]), ci(c_["logMAE_diff_vs_Ridge_90CI"])))
    w(tbl(drow, ["model", "MAE vs median-by-size", "MAE vs ridge", "logMAE vs median-by-size", "logMAE vs ridge"]))
    w("")
    # ---- importance
    imp = F.get("importance", {})
    if imp:
        w("### R2.7 Variable importance\n")
        for m, v in imp.items():
            top = sorted(v["share"].items(), key=lambda kv: -kv[1])[:12]
            kind = "|coefficient| on standardised features" if v["kind"] == "native importance" else v["kind"]
            w(f"- **{NICE.get(m, m)}** ({kind}): " + ", ".join(f"{k} {x:.1%}" for k, x in top))
        w("")
    if LC:
        w("### R2.8 Accuracy vs amount of training data (CV fold cut " + LC["cut"] + ", not the fresh holdout)\n")
        lrow = []
        for m, pts in LC["curves"].items():
            lrow.append([NICE.get(m, m)] + [f"{p['unseen']['MAE_wd']:.2f} ({p['n_fit']:,})" for p in pts])
        w(tbl(lrow, ["model"] + [f"{int(fr_ * 100)}% of rows" for fr_ in [0.05, 0.1, 0.25, 0.5, 1.0]]))
        w("\n(unseen-workspace P50 MAE in working days; finished training tasks in brackets)\n")
    # ---- F2
    w("### R2.9 F2 finish date (10,000-run Monte Carlo per origin)\n")
    w(f"Origins: {F2['fresh']['all']['MC98']['n']} in 2020 ({F2['fresh']['unseen']['MC98']['n']} in UNSEEN workspaces). "
      f"Learned methods train on {F2['fresh']['info']['n_train']:,} origins of versions finished before 2020; "
      f"{F2['fresh']['info']['n_cal']} origins from 2019 calibrate the MC factors. DGBM grid search on the 2016 split chose "
      f"`{json.dumps(F2['dgbm_params'])}`.\n")
    rows2 = []
    for m in F2N:
        a_, uu = F2["fresh"]["all"][m], F2["fresh"]["unseen"][m]
        rows2.append((F2N[m], f(np.mean([F2['cv'][y]['unseen'][m]['pinball85'] for y in F2['cv']])), f(a_["MAE_P50_wd"], 1),
                      f(a_["MedAE_P50_wd"], 1), f(a_["cov_P85"], 3), f(a_["pinball85"]), f(a_["cov_P95"], 3), f(uu["pinball85"]),
                      ci(uu["ci"]["pinball85_diff_vs_MC98_90CI"]), ci(uu["ci"]["pinball85_diff_vs_LQR_90CI"])))
    w(tbl(rows2, ["method", "CV unseen pinball85", "fresh P50 MAE", "MedAE", "P85 cov", "pinball85", "P95 cov",
                  "UNSEEN pinball85", "UNSEEN CI vs MC x 9/8", "UNSEEN CI vs linear QR"]))
    w("\n**The 2020 finish-date holdout was scored twice.** The first F2 run had a small leak in one origin feature "
      "(`team_pace` taken from the version's first task row, which can start after the origin), and that run had "
      "already scored the 2020 origins once before the leak was found. Its 2020 results (kept out of the repository, "
      "`f2_r2_leaky_teampace.json`): UNSEEN pinball85 Monte Carlo x 9/8 45.8, linear QR 24.4, direct LightGBM 21.3; "
      "the candidate picked by CV was the direct LightGBM, and it was not recommended (its CI against linear QR "
      "crossed zero). The leak was then fixed and everything re-run from the search onwards with the same rule; the "
      "table above is that second run. Its CV picked the same candidate and reached the same decision, so the leak did "
      "not change what was chosen, but the 2020 F2 numbers above are a second look at those origins, not an untouched "
      "holdout. The Monte Carlo baselines use no learned features and were identical in both runs.\n")
    # ---- caveats
    w("### R2.10 Bugs found during the run, and caveats\n")
    Y = json.load(open(os.path.join(O, "year_sensitivity.json"))) if os.path.exists(os.path.join(O, "year_sensitivity.json")) else {}
    w("- **`drop_year` was a no-op (found after the fresh pass).** In `models.py` the flag was popped inside a list "
      "comprehension, so only the first feature saw it and `year` was never removed. Every search, CV and fresh fit "
      "used all 36 features, and trials that differ only in this flag are duplicates. Now fixed. The pre-registered "
      "decision was made with the code as it ran and is left unchanged. POST-HOC sensitivity, CV folds only (the fresh "
      "holdout was not re-scored), for the models whose search picked `drop_year=True`:\n")
    if Y:
        yrow = []
        for m, r in Y.items():
            yrow.append((NICE.get(m, m), f(r["mean"]["with_year"]["unseen"], 4), f(r["mean"]["no_year"]["unseen"], 4),
                         f(r["mean_mae_unseen"]["with_year"]), f(r["mean_mae_unseen"]["no_year"]),
                         f(r["mean"]["with_year"]["seen"], 4), f(r["mean"]["no_year"]["seen"], 4)))
        w(tbl(yrow, ["model", "unseen logMAE, year kept (as run)", "unseen logMAE, year dropped", "unseen MAE wd, kept",
                     "unseen MAE wd, dropped", "seen logMAE, kept", "seen logMAE, dropped"]))
        w("\nDropping `year` helps the trees and RealMLP on SEEN workspaces but hurts them on UNSEEN projects. The bug "
          "therefore did not handicap the learned models in the unseen comparison with ridge, and the conclusion "
          "stands. FT-Transformer (which also picked `drop_year=True`) was not re-run: ~15 min per fold on CPU.\n")
    w("- **TabM fold failure (fixed before any fresh scoring).** TabM's first CV fold scored seen logMAE 2.22. The "
      "quantile transform mapped a `year` larger than any training year to +5.2 sd. Neural inputs are now clipped to "
      "the training range before the transform. TabM and FT-Transformer CV were re-run, and the bad fold records are "
      "kept, marked superseded, in `ml/out/r2/superseded/` and the run log.")
    w("- **F2 feature leak (found after the 2020 F2 origins had been scored once; fixed and re-run).** See R2.9.\n")
    w("- CPU only (4 cores). TabM ran with 16 ensemble members instead of 32, FT-Transformer used narrow widths, and "
      "neural search trials had a 25-minute cap. GPU-scale tuning could move the neural results.\n"
      "- The CV fold with cut 2018-07 is hard for every model (unseen logMAE ~1.26-1.28). Fold-to-fold spread is larger "
      "than most gaps between models.\n"
      "- The holdout scores tasks finished by the dump (2022-01-05), i.e. with at least 12 months of follow-up. Very "
      "long tasks are under-represented, as in round 1.\n"
      "- F2 has only 32 unseen-workspace origins in 2020, so its unseen CIs are wide.\n"
      "- AutoGluon used its own internal model selection on the inner slice rather than my search split. It took part "
      "in the same CV and fresh holdout.\n")
    w("### R2.11 Graphs (`ml/reports/graphs/`)\n")
    for p in sorted(glob.glob(os.path.join(os.path.dirname(os.path.dirname(O)), "reports", "graphs", "*.png"))):
        w(f"- `{os.path.basename(p)}`")
    w("\nReproduce round 2: `python ml/r2/10_f1_search_cv.py all`, then `python ml/r2/10_f1_search_cv.py all AutoGluon`, "
      "`python ml/r2/11_f1_fresh.py`, `python ml/r2/13_learning_curve.py`, `python ml/r2/12_f2.py` and "
      "`python ml/r2/14_graphs.py`.\n")
    return "\n".join(L)


if __name__ == "__main__":
    print(section())
