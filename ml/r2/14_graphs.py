"""Round 2 graphs, from measured numbers only (ml/out/r2/*). All data is REAL (Public Jira Dataset v7); nothing here
is synthetic. Writes PNGs to ml/reports/graphs/.
"""
from __future__ import annotations

import glob
import json
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2 import common as C  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
G = os.path.join(HERE, "reports", "graphs")
os.makedirs(G, exist_ok=True)
INK, MUTED, GRID, NEUTRAL = "#191919", "#666666", "#e5e7eb", "#9ca3af"
BLUE, ORANGE, AQUA, VIOLET = "#257de0", "#f47230", "#00b894", "#6a4ce2"
NICE = dict(SizeMedian="Reckon current: median by size", Ridge="Ridge (log time)", LGBMQ="LightGBM quantile (round-1)",
            AFT="Hierarchical AFT (survival)", LGBM="LightGBM (tuned)", XGB="XGBoost (tuned)", Cat="CatBoost (tuned)",
            XGBAFT="XGBoost AFT (survival)", RealMLP="RealMLP", TabMModel="TabM", FTT="FT-Transformer",
            AutoGluon="AutoGluon ensemble")
SRC = "Data: The Public Jira Dataset v7 (REAL, CC BY 4.0). Round 2."
plt.rcParams.update({"font.size": 10, "axes.edgecolor": MUTED, "axes.labelcolor": INK, "xtick.color": MUTED,
                     "ytick.color": MUTED, "axes.spines.top": False, "axes.spines.right": False, "figure.dpi": 110})


def colour(m, cand):
    return BLUE if m == cand else ORANGE if m == "SizeMedian" else INK if m == "Ridge" else NEUTRAL


def foot(fig, extra=""):
    fig.text(0.01, 0.005, SRC + (" " + extra if extra else ""), fontsize=8, color=MUTED, va="bottom")


def save(fig, name):
    p = os.path.join(G, name)
    fig.savefig(p, facecolor="white", bbox_inches="tight")
    plt.close(fig)
    print(p)


def load():
    F = json.load(open(os.path.join(C.OUT, "f1_fresh.json")))
    P = pd.read_parquet(os.path.join(C.OUT, "f1_fresh_predictions.parquet"))
    runs = [json.loads(l) for l in open(C.RUNLOG)]
    return F, P, runs


# ------------------------------------------------------------------ 1. comparison
def comparison(F):
    cand = F["candidate"]
    fr = F["fresh"]
    order = sorted(fr, key=lambda m: fr[m]["unseen"]["MAE_wd"], reverse=True)
    fig, axes = plt.subplots(1, 3, figsize=(17, 6.2), sharey=True)
    for ax, part, title in [(axes[0], "seen", "Fresh holdout, SEEN workspaces"),
                            (axes[1], "unseen", "Fresh holdout, UNSEEN workspaces")]:
        for i, m in enumerate(order):
            r = fr[m][part]
            lo, hi = r["MAE_wd_90CI"]
            c = colour(m, cand)
            ax.plot([lo, hi], [i, i], color=c, lw=2, solid_capstyle="round")
            ax.plot(r["MAE_wd"], i, "o", color=c, ms=8, mec="white", mew=1.5)
            ax.text(hi, i, f"  {r['MAE_wd']:.2f}", va="center", fontsize=8.5, color=INK)
        b = fr["SizeMedian"][part]["MAE_wd"]
        ax.axvline(b, color=ORANGE, lw=1, ls="--")
        ax.set_title(f"{title}\nn = {fr[order[0]][part]['n']:,} tasks", loc="left", fontsize=11, color=INK)
        ax.set_xlabel("P50 mean absolute error, working days\n(dot = estimate, bar = 90% workspace-bootstrap CI)")
        ax.grid(axis="x", color=GRID)
    cv = F["cv"]
    ax = axes[2]
    for i, m in enumerate(order):
        if m not in cv:
            continue
        files = sorted(glob.glob(os.path.join(C.OUT, f"cv_{m}_cv*.json")))
        v = [json.load(open(f))["val_unseen"]["MAE_wd"] for f in files]
        c = colour(m, cand)
        ax.plot(v, [i] * len(v), "|", color=c, ms=12, mew=2)
        ax.plot(np.mean(v), i, "o", color=c, ms=8, mec="white", mew=1.5)
    ax.set_title("Grouped time-series CV, unseen projects\n3 folds (ticks) and mean (dot)", loc="left", fontsize=11)
    ax.set_xlabel("P50 MAE, working days")
    ax.grid(axis="x", color=GRID)
    axes[0].set_yticks(range(len(order)), [NICE.get(m, m) for m in order])
    fig.suptitle("F1 task duration: every model vs Reckon's current method (orange) and ridge (black); "
                 f"pre-registered candidate in blue: {NICE.get(cand, cand)}", x=0.01, ha="left", fontsize=12.5,
                 weight="bold", color=INK)
    foot(fig, "Lower is better. Fresh holdout = tasks started in 2020, scored once.")
    fig.tight_layout(rect=(0, 0.03, 1, 0.95))
    save(fig, "01_comparison_models.png")

    # logMAE + coverage table-like plot
    fig, axes = plt.subplots(1, 3, figsize=(17, 6.2), sharey=True)
    for ax, key, lab, target in [(axes[0], "logMAE", "logMAE (mean |log error|), unseen", None),
                                 (axes[1], "cov_P10_P90", "P10-P90 coverage, unseen (target 0.80)", .8),
                                 (axes[2], "cov_P85", "P85 coverage, unseen (target 0.85)", .85)]:
        for i, m in enumerate(order):
            r = fr[m]["unseen"]
            s = fr[m]["seen"]
            c = colour(m, cand)
            ax.plot(s[key], i, "D", color=c, ms=6, mfc="white", mew=1.5)
            ax.plot(r[key], i, "o", color=c, ms=8, mec="white", mew=1.5)
            ax.text(r[key], i + .28, f"{r[key]:.3f}", fontsize=8, color=INK, ha="center")
        if target:
            ax.axvline(target, color=MUTED, lw=1, ls=":")
        ax.set_xlabel(lab + "\n(dot = unseen, open diamond = seen)")
        ax.grid(axis="x", color=GRID)
    axes[0].set_yticks(range(len(order)), [NICE.get(m, m) for m in order])
    fig.suptitle("F1 fresh holdout: log error and interval calibration", x=0.01, ha="left", fontsize=12.5, weight="bold")
    foot(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 0.95))
    save(fig, "02_comparison_logmae_coverage.png")


# ------------------------------------------------------------------ 2. errors
def errors(F, P):
    cand = F["candidate"]
    show = [m for m in dict.fromkeys([cand, "Ridge", "SizeMedian"]) if f"q50::{m}" in P]
    U = P[P.part == "unseen"]
    fig, axes = plt.subplots(1, len(show), figsize=(5.6 * len(show), 5.4), sharex=True, sharey=True)
    for ax, m in zip(np.atleast_1d(axes), show):
        ax.hexbin(U.cycle_wd, U[f"q50::{m}"], gridsize=45, xscale="log", yscale="log", cmap="Blues", mincnt=1,
                  linewidths=0)
        ax.plot([1, 1000], [1, 1000], color=INK, lw=1)
        ax.set_title(NICE.get(m, m), loc="left", fontsize=11, color=colour(m, cand) if m != "Ridge" else INK)
        ax.set_xlabel("actual cycle time, working days (log)")
    np.atleast_1d(axes)[0].set_ylabel("predicted P50, working days (log)")
    fig.suptitle(f"Actual vs predicted, fresh holdout UNSEEN workspaces (n = {len(U):,}); darker = more tasks",
                 x=0.01, ha="left", fontsize=12.5, weight="bold")
    foot(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 0.94))
    save(fig, "03_actual_vs_predicted.png")

    fig, ax = plt.subplots(figsize=(11, 5.4))
    bins = np.linspace(-5, 5, 81)
    for m in show:
        e = np.log(U[f"q50::{m}"]) - np.log(U.cycle_wd)
        ax.hist(e, bins=bins, histtype="step", lw=2, color=colour(m, cand),
                label=f"{NICE.get(m, m)}  (median {np.median(e):+.2f}, MAD {np.median(np.abs(e)):.2f})")
    ax.axvline(0, color=MUTED, lw=1)
    ax.set_xlabel("log error = log(predicted P50) - log(actual)   (0 = exact; +0.69 = 2x too long)")
    ax.set_ylabel("tasks")
    ax.legend(frameon=False, fontsize=9)
    ax.set_title("Error distribution, fresh holdout UNSEEN workspaces", loc="left", fontsize=12.5, weight="bold")
    foot(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 1))
    save(fig, "04_error_distribution.png")

    fig, axes = plt.subplots(1, 2, figsize=(15, 5.4), sharey=True)
    order = ["XS", "S", "M", "L", "XL"]
    for ax, part in zip(axes, ["seen", "unseen"]):
        D = P[P.part == part]
        sizes = [s for s in order if s in set(D.size_class)] or sorted(D.size_class.dropna().unique())
        w = 0.8 / len(show)
        for j, m in enumerate(show):
            v = [np.mean(np.abs(D[D.size_class == s][f"q50::{m}"] - D[D.size_class == s].cycle_wd)) for s in sizes]
            x = np.arange(len(sizes)) + (j - (len(show) - 1) / 2) * w
            ax.bar(x, v, width=w - 0.02, color=colour(m, cand), label=NICE.get(m, m))
            for xi, vi in zip(x, v):
                ax.text(xi, vi, f"{vi:.0f}", ha="center", va="bottom", fontsize=7.5, color=INK)
        n = [int((D.size_class == s).sum()) for s in sizes]
        ax.set_xticks(range(len(sizes)), [f"{s}\nn={k:,}" for s, k in zip(sizes, n)])
        ax.set_title(f"{part.upper()} workspaces", loc="left", fontsize=11)
        ax.grid(axis="y", color=GRID)
    axes[0].set_ylabel("P50 MAE, working days")
    axes[0].legend(frameon=False, fontsize=9)
    fig.suptitle("Error by task size class (fresh holdout)", x=0.01, ha="left", fontsize=12.5, weight="bold")
    foot(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 0.94))
    save(fig, "05_error_by_size.png")

    fr = F["fresh"]
    ms = sorted(fr, key=lambda m: fr[m]["unseen"]["MAE_wd"])
    fig, ax = plt.subplots(figsize=(13, 5.6))
    x = np.arange(len(ms))
    for j, (part, mk) in enumerate([("seen", "D"), ("unseen", "o")]):
        for key, tgt, col in [("cov_P10_P90", .8, "#3b3b3b"), ("cov_P85", .85, "#8a63d2")]:
            ax.plot(x + (j - .5) * .25, [fr[m][part][key] for m in ms], mk, color=col, ms=7,
                    mfc="white" if part == "seen" else col, mew=1.5,
                    label=f"{'P10-P90 (target .80)' if key == 'cov_P10_P90' else 'P85 (target .85)'}, {part}")
    ax.axhline(.8, color="#3b3b3b", lw=1, ls=":")
    ax.axhline(.85, color="#8a63d2", lw=1, ls=":")
    ax.set_xticks(x, [NICE.get(m, m) for m in ms], rotation=25, ha="right")
    ax.set_ylabel("share of tasks inside the range")
    ax.legend(frameon=False, fontsize=8.5, ncol=2)
    ax.grid(axis="y", color=GRID)
    ax.set_title("Range coverage on the fresh holdout (intervals from split-conformal shifts on the inner slice)",
                 loc="left", fontsize=12.5, weight="bold")
    foot(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 1))
    save(fig, "06_range_coverage.png")


# ------------------------------------------------------------------ 3. training
def training(F, runs):
    final = {r["model"]: r for r in runs if r.get("stage") == "final"}
    with_curve = [m for m in NICE if m != "AutoGluon" and m in final and final[m].get("curve") and any(c.get("val") is not None or c.get("train") is not None for c in final[m]["curve"])]
    n = len(with_curve)
    cols = 3
    rows_ = int(np.ceil(n / cols))
    fig, axes = plt.subplots(rows_, cols, figsize=(17, 4.1 * rows_))
    axes = np.atleast_1d(axes).ravel()
    for ax, m in zip(axes, with_curve):
        c = final[m]["curve"]
        it = [r["it"] for r in c]
        tr = [r["train"] for r in c]
        va = [r["val"] for r in c]
        if any(v is not None for v in tr):
            ax.plot(it, tr, color=NEUTRAL, lw=2, label="train")
        if any(v is not None for v in va):
            ax.plot(it, va, color=BLUE, lw=2, label="validation (inner slice)")
        b = final[m].get("best_iter")
        if b is not None and m not in ("AFT", "AutoGluon"):
            bi = min(range(len(it)), key=lambda i: abs(it[i] - b))
            yb = va[bi] if va[bi] is not None else tr[bi]
            ax.plot(it[bi], yb, "o", color=ORANGE, ms=9, mec="white", mew=1.5, zorder=5)
            ax.annotate(f"best {'epoch' if m in ('TabMModel', 'FTT', 'RealMLP') else 'round'} {b}", (it[bi], yb),
                        textcoords="offset points", xytext=(-10, -16), ha="right", fontsize=8.5, color=INK)
        unit = "epoch" if m in ("TabMModel", "FTT", "RealMLP") else "L-BFGS evaluation" if m == "AFT" else \
            "model (leaderboard order)" if m == "AutoGluon" else "boosting round"
        lr = next((r["lr"] for r in c if r.get("lr") is not None), None)
        ax.set_title(f"{NICE[m]}  ({final[m]['n_iter']} {unit}s run, " + ("400 max" if unit == "epoch" else "5,000 max" if unit == "boosting round" else "no cap, converged") + (f", best {b}" if b is not None and m != "AFT" else "") + (f", lr {lr:.3g}" if lr else "") + ")",
                     loc="left", fontsize=10)
        ax.set_xlabel(unit)
        ax.set_ylabel("loss: MAE of log time" if m not in ("AFT", "XGBAFT") else "neg. log-likelihood")
        ax.grid(color=GRID)
        ax.legend(frameon=False, fontsize=8)
    for ax in axes[n:]:
        ax.axis("off")
    fig.suptitle("Training curves of the final fits (train and inner-validation loss; orange = best point kept by early stopping)",
                 x=0.01, ha="left", fontsize=12.5, weight="bold")
    foot(fig, "RealMLP (pytabkit) reports only validation loss; the AFT curve is the training objective (no early stopping). AutoGluon is an ensemble of separately trained models and has no single loss curve (its member losses are in runs.jsonl).")
    fig.tight_layout(rect=(0, 0.02, 1, 0.97))
    save(fig, "07_training_curves.png")

    srch = {}
    for f in glob.glob(os.path.join(C.OUT, "search_*.json")):
        r = json.load(open(f))
        if len(r["trials"]) > 1:
            srch[r["model"]] = r["trials"]
    ms = [m for m in NICE if m in srch]
    fig, axes = plt.subplots(int(np.ceil(len(ms) / 3)), 3, figsize=(17, 3.6 * int(np.ceil(len(ms) / 3))))
    axes = np.atleast_1d(axes).ravel()
    for ax, m in zip(axes, ms):
        t = srch[m]
        s = [r["score"] for r in t]
        ax.plot(range(len(s)), s, "o", color=NEUTRAL, ms=5)
        ax.plot(range(len(s)), np.minimum.accumulate(s), color=BLUE, lw=2, drawstyle="steps-post", label="best so far")
        bi = int(np.argmin(s))
        ax.plot(bi, s[bi], "o", color=ORANGE, ms=9, mec="white", mew=1.5)
        ax.set_title(f"{NICE[m]}: {len(s)} trials, best {s[bi]:.4f} (trial {bi})", loc="left", fontsize=10)
        ax.set_xlabel("trial (Optuna TPE; trial 0 = library defaults)")
        ax.set_ylabel("search-split logMAE")
        lo, hi = np.min(s), np.quantile(s, .9)
        ax.set_ylim(lo - .01, hi + .02)
        ax.grid(color=GRID)
    for ax in axes[len(ms):]:
        ax.axis("off")
    fig.suptitle("Hyper-parameter search history (objective = mean of seen and unseen logMAE on the 2017H2 search split)",
                 x=0.01, ha="left", fontsize=12.5, weight="bold")
    foot(fig, "y-axis clipped at the 90th percentile of trials.")
    fig.tight_layout(rect=(0, 0.02, 1, 0.96))
    save(fig, "08_search_history.png")


# ------------------------------------------------------------------ 4. importance, learning curve
def importance(F):
    imp = F.get("importance", {})
    ms = [m for m in imp if imp[m].get("share")]
    fig, axes = plt.subplots(1, len(ms), figsize=(6.2 * len(ms), 8.5))
    for ax, m in zip(np.atleast_1d(axes), ms):
        sh = imp[m]["share"]
        fs = sorted(sh, key=lambda f: sh[f])[-20:]
        ax.barh(range(len(fs)), [sh[f] for f in fs], color=colour(m, F["candidate"]) if m != "Ridge" else INK, height=.7)
        for i, f in enumerate(fs):
            ax.text(sh[f], i, f" {sh[f]:.1%}", va="center", fontsize=8, color=INK)
        ax.set_yticks(range(len(fs)), fs)
        ax.set_title(f"{NICE.get(m, m)}\n{imp[m]['kind']} (share, top 20)", loc="left", fontsize=10.5)
        ax.grid(axis="x", color=GRID)
    fig.suptitle("Variable importance (normalised to 100% per model)", x=0.01, ha="left", fontsize=12.5, weight="bold")
    foot(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 0.95))
    save(fig, "09_variable_importance.png")


def learning_curve():
    p = os.path.join(C.OUT, "learning_curve.json")
    if not os.path.exists(p):
        return
    L = json.load(open(p))
    fig, axes = plt.subplots(1, 2, figsize=(15, 5.4), sharey=True)
    for ax, part in zip(axes, ["seen", "unseen"]):
        ends = []
        for m, pts in L["curves"].items():
            x = [r["n_fit"] for r in pts]
            y = [r[part]["MAE_wd"] for r in pts]
            c = colour(m, L["candidate"])
            ax.plot(x, y, "-o", color=c, lw=2, ms=6, mec="white", mew=1.2)
            ends.append([y[-1], x[-1], NICE.get(m, m)])
        ends.sort()
        lo_, hi_ = ax.get_ylim()
        gap = (hi_ - lo_) * 0.045
        for k in range(1, len(ends)):
            ends[k][0] = max(ends[k][0], ends[k - 1][0] + gap)
        for yy, xx, nm in ends:
            ax.text(xx * 1.08, yy, nm, va="center", fontsize=8.5, color=INK)
        ax.set_xscale("log")
        ax.set_xlabel("training tasks (log scale)")
        ax.set_title(f"{part.upper()} workspaces (CV fold cut {L['cut']})", loc="left", fontsize=11)
        ax.grid(color=GRID)
    axes[0].set_ylabel("P50 MAE, working days")
    fig.suptitle("Accuracy vs amount of training data (random subsets of the fold's training rows; validation = CV fold, not the fresh holdout)",
                 x=0.01, ha="left", fontsize=12, weight="bold")
    foot(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 0.94))
    save(fig, "10_learning_curve.png")


def pipeline():
    fig, ax = plt.subplots(figsize=(17, 7.2))
    ax.axis("off")
    ax.set_xlim(0, 100)
    ax.set_ylim(0, 44)
    boxes = [
        (1, 30, 15, 10, "Public Jira Dataset v7\nZenodo 15719919 (CC BY 4.0)\n2.69 M issues, 16 repos\nstreamed mongodump"),
        (19, 30, 15, 10, "Extract + filters\n281,508 tasks\n229 workspaces\n(02_extract, 04_features)"),
        (37, 30, 16, 10, "Leak-free features at t0\n36 variables (task, text,\npeople, time) replayed\nfrom changelog"),
        (56, 30, 19, 10, "Splits\nUNSEEN: 45 workspaces (r2 hash)\nsearch 2017H2 | CV 2018-19 x3\nFRESH holdout: 2020"),
        (78, 30, 21, 10, "Model zoo (12)\nbaselines: median-by-size, ridge\nsurvival: hier. AFT, XGB-AFT\nGBDT: LGBM, XGB, CatBoost\nDL: RealMLP, TabM, FT-T; AutoGluon"),
        (1, 12, 22, 11, "Hyper-parameter search\nOptuna TPE, 1-40 trials/model\nearly stopping on inner slice\n(boosting <= 5000 rounds,\nneural <= 400 epochs)"),
        (26, 12, 22, 11, "Grouped time-series CV\n3 folds, projects held out\nper fold -> pick ONE\ncandidate (unseen logMAE)"),
        (51, 12, 22, 11, "Fresh holdout, scored once\nseen + unseen workspaces\nsplit-conformal intervals\nworkspace-bootstrap 90% CIs"),
        (76, 12, 23, 11, "Decision (pre-registered)\ncandidate must beat Reckon's\nmedian-by-size AND ridge on\nunseen projects (CI < 0)"),
        (26, 0.5, 47, 8, "F2 finish date: same design on fix-version origins; 10,000-run MC x 9/8 (current), MC x fitted factor,\ntask-level MC (AFT / LightGBM) + conformal, linear quantile regression, LightGBM quantile on origin features"),
    ]
    for x, y, w, h, t in boxes:
        ax.add_patch(plt.Rectangle((x, y), w, h, fc="#f3f4f6", ec=MUTED, lw=1.2))
        ax.text(x + w / 2, y + h / 2, t, ha="center", va="center", fontsize=9, color=INK)
    arrows = [((16, 35), (19, 35)), ((34, 35), (37, 35)), ((53, 35), (56, 35)), ((75, 35), (78, 35)),
              ((88, 30), (12, 23)), ((23, 17.5), (26, 17.5)), ((48, 17.5), (51, 17.5)), ((73, 17.5), (76, 17.5)),
              ((49.5, 12), (49.5, 8.5))]
    for a, b in arrows:
        ax.annotate("", xy=b, xytext=a, arrowprops=dict(arrowstyle="-|>", color=MUTED, lw=1.4))
    ax.set_title("Round 2 pipeline (all data REAL; the client-feedback score part remains synthetic-only and is not part of this pipeline)",
                 loc="left", fontsize=12.5, weight="bold")
    save(fig, "11_pipeline.png")


def f2_graph():
    p = os.path.join(C.OUT, "f2_r2.json")
    if not os.path.exists(p):
        return
    R = json.load(open(p))
    names = dict(MC98="MC x 9/8 (Reckon current)", MCF="MC x fitted factor", TAFT="Task MC (hier. AFT) + conformal",
                 TGBM="Task MC (LightGBM) + conformal", LQR="Linear quantile regression", DGBM="LightGBM quantile (origin feats)")
    ms = list(names)
    cand = R["decision"]["candidate"]
    fig, axes = plt.subplots(1, 3, figsize=(18, 5.6), sharey=True)
    for ax, key, lab, tgt in [(axes[0], "cov_P85", "P85 coverage (target 0.85)", .85),
                              (axes[1], "pinball85", "P85 pinball loss, working days (lower better)", None),
                              (axes[2], "MAE_P50_wd", "P50 MAE, working days (lower better)", None)]:
        for i, m in enumerate(ms):
            c = BLUE if m == cand else ORANGE if m == "MC98" else INK if m == "LQR" else NEUTRAL
            for part, mk in [("seen", "D"), ("unseen", "o")]:
                v = R["fresh"][part][m][key]
                ax.plot(v, i, mk, color=c, ms=8, mfc="white" if part == "seen" else c, mew=1.5)
            a = R["fresh"]["all"][m]
            ax.plot(a[key], i, "|", color=c, ms=14, mew=2)
            ax.text(a[key], i + .32, f"{a[key]:.2f}", fontsize=8, ha="center", color=INK)
            if key != "cov_P85":
                ci = a["ci"].get(("pinball85" if key == "pinball85" else "AE50") + "_diff_vs_MC98_90CI")
        if tgt:
            ax.axvline(tgt, color=MUTED, ls=":", lw=1)
        ax.set_xlabel(lab + "\n(dot = unseen, open diamond = seen, tick + value = all origins)")
        ax.grid(axis="x", color=GRID)
    axes[0].set_yticks(range(len(ms)), [names[m] for m in ms])
    n = R["fresh"]["all"]["MC98"]["n"]
    fig.suptitle(f"F2 finish date, fresh holdout (origins in 2020, n = {n} origins); candidate from CV in blue",
                 x=0.01, ha="left", fontsize=12.5, weight="bold")
    foot(fig, "10,000 Monte Carlo runs per origin.")
    fig.tight_layout(rect=(0, 0.03, 1, 0.94))
    save(fig, "12_f2_comparison.png")


if __name__ == "__main__":
    pipeline()
    if os.path.exists(os.path.join(C.OUT, "f1_fresh.json")):
        F, P, runs = load()
        comparison(F)
        errors(F, P)
        training(F, runs)
        importance(F)
    learning_curve()
    f2_graph()
