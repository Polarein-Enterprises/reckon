"""Rolling-origin backtest of the forecast methods on a SYNTHETIC corpus -> math-ref/BACKTEST.md.

The corpus is generated here from stated assumptions; it is not real project data.
The Monte Carlo here is a vectorised NumPy re-implementation of forecast.simulate (same
algorithm and quantile rule, NumPy PCG64 stream instead of sfc32): statistically identical,
not bit-identical. Deterministic given SEED.
"""
from __future__ import annotations

import math
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SEED = 20261211
N_PROJECTS = 200
ORIGIN_FRACS = (0.2, 0.35, 0.5, 0.65, 0.8)
RUNS = 2000
HORIZON = 1500
ALPHA = 0.15
TAUS = (0.5, 0.85, 0.95)
# (name, window, scope mode, bootstrap block length)
VARIANTS = (("mc60", 60, "none", 1), ("mc30", 30, "none", 1), ("mc60_paired", 60, "paired", 1),
            ("mc60_recent10", 60, "recent10", 1), ("mc60_block5", 60, "none", 5))
SIZES = np.array([1, 2, 3, 5, 8])
SIZE_P = np.array([0.15, 0.25, 0.30, 0.20, 0.10])


# ---------------------------------------------------------------- corpus

def gen_project(rng: np.random.Generator, scenario: str) -> dict:
    n0 = int(rng.integers(25, 121))
    team = int(rng.integers(2, 9))
    per_person = float(rng.lognormal(math.log(0.9), 0.35))   # points per person per working day
    mu = team * per_person
    if scenario == "iid":
        phi, sigma, ramp, p_stall, gamma, tau = 0.0, 0.0, 0, 0.0, 0.0, 30.0
    else:
        phi = float(rng.uniform(0.5, 0.95))
        sigma = float(rng.uniform(0.15, 0.5))
        ramp = int(rng.integers(0, 16))
        p_stall = 1 / 100
        gamma = 0.0 if rng.random() < 0.3 else float(rng.uniform(0.05, 0.6))
        tau = float(rng.uniform(10, 60))
    queue = list(rng.choice(SIZES, size=n0, p=SIZE_P))
    done, added = [], []
    x, carry, stall_left, t = 0.0, 0.0, 0, 0
    head = 0
    while head < len(queue) and t < 1500:
        t += 1
        # scope arrivals (known at the end of day t)
        a = 0
        if gamma > 0:
            k = int(rng.poisson(gamma * n0 / tau * math.exp(-t / tau)))
            if k:
                new = list(rng.choice(SIZES, size=k, p=SIZE_P))
                queue.extend(new)
                a = int(sum(new))
        # capacity
        if sigma > 0:
            x = phi * x + sigma * math.sqrt(1 - phi * phi) * float(rng.standard_normal())
        cap = mu * math.exp(x - sigma * sigma / 2)
        if ramp and t <= ramp:
            cap *= 0.5 + 0.5 * t / ramp
        if stall_left > 0:
            stall_left -= 1
            cap *= 0.15
        elif p_stall and rng.random() < p_stall:
            stall_left = int(rng.geometric(1 / 6)) - 1
            cap *= 0.15
        carry += float(rng.gamma(2.0, cap / 2.0))
        dpts = 0
        while head < len(queue) and carry >= queue[head]:
            carry -= queue[head]
            dpts += int(queue[head])
            head += 1
        done.append(dpts)
        added.append(a)
    done_a, added_a = np.array(done), np.array(added)
    scope = n0_pts = int(sum(queue[:n0]))
    return {"T": t, "done": done_a, "added": added_a, "initial_pts": n0_pts, "n0": n0, "scope_total": int(sum(queue)),
            "done_items_cum": None, "queue": np.array(queue), "_": scope}


def items_done_by(p: dict, o: int) -> int:
    cum = np.cumsum(p["queue"])
    return int(np.searchsorted(cum, p["done"][:o].sum(), side="right"))


# ---------------------------------------------------------------- forecasters

def mc_durations(rng, R, done_w, added_w, use_scope, runs=RUNS, block=1, added_recent=None):
    """Vectorised Monte Carlo; returns float array of durations (inf = beyond horizon).

    use_scope: paired sampling of (done, added) from the same historical day.
    added_recent: if given, added scope is drawn independently from this (recent) array instead.
    """
    w = len(done_w)
    net = done_w - (added_w if use_scope else 0)
    res = np.full(runs, np.inf)
    rem = np.full(runs, float(R))
    alive = np.ones(runs, dtype=bool)
    day0 = 0
    chunk = 128
    while alive.any() and day0 < HORIZON:
        idx_alive = np.nonzero(alive)[0]
        m = len(idx_alive)
        if block == 1:
            draws = rng.integers(0, w, size=(m, chunk))
        else:
            nb = chunk // block
            starts = rng.integers(0, max(w - block + 1, 1), size=(m, nb))
            draws = (starts[:, :, None] + np.arange(block)[None, None, :]).reshape(m, nb * block)
            draws = np.minimum(draws, w - 1)
        steps = net[draws]
        if added_recent is not None:
            steps = steps - added_recent[rng.integers(0, len(added_recent), size=steps.shape)]
        cs = np.cumsum(steps, axis=1)
        hit = cs >= rem[idx_alive][:, None]
        any_hit = hit.any(axis=1)
        first = hit.argmax(axis=1)
        res[idx_alive[any_hit]] = day0 + first[any_hit] + 1
        rem[idx_alive] -= cs[:, -1]
        alive[idx_alive[any_hit]] = False
        day0 += chunk
    return res


def q_type1(sorted_x, p):
    n = len(sorted_x)
    k = min(max(math.ceil(p * n - 1e-12), 1), n)
    return sorted_x[k - 1]


def ewma_point(done_w, R, alpha=0.2):
    if done_w.sum() == 0:
        return np.inf
    s = done_w.mean()
    for x in done_w:
        s = s + alpha * (x - s)
    return math.ceil(R / s) if s > 0 else np.inf


def naive_point(done_hist, R):
    tot = done_hist.sum()
    if tot == 0:
        return np.inf
    return math.ceil(R / (tot / len(done_hist)))


# ---------------------------------------------------------------- scores

def pinball(q, y, tau):
    return tau * max(y - q, 0) + (1 - tau) * max(q - y, 0)


def interval_score_upper(u, y, alpha=ALPHA):
    """One-sided interval score for the claim 'done within u days' at level 1 - alpha."""
    return u + (1 / alpha) * max(y - u, 0)


def crps_sample(x_sorted, y):
    n = len(x_sorted)
    i = np.arange(1, n + 1)
    e_xy = np.abs(x_sorted - y).mean()
    e_xx = 2.0 * np.sum((2 * i - n - 1) * x_sorted) / (n * n)
    return e_xy - 0.5 * e_xx


# ---------------------------------------------------------------- evaluation

def evaluate(scenario: str, seed: int):
    rng = np.random.default_rng(seed)
    projects = [gen_project(rng, scenario) for _ in range(N_PROJECTS)]
    rows = []
    sim_rng = np.random.default_rng(seed + 1)
    for pi, p in enumerate(projects):
        T = p["T"]
        for f in ORIGIN_FRACS:
            o = int(round(f * T))
            if o < 5:
                continue
            hist_done = p["done"][:o]
            items_done = items_done_by(p, o)
            if not (items_done >= 10 or o >= 15):
                continue
            known = p["initial_pts"] + int(p["added"][:o].sum())
            R = known - int(hist_done.sum())
            if R <= 0:
                continue
            y = T - o
            row = {"project": pi, "frac": f, "origin": o, "y": y, "R": R, "hist": o}
            for name, W, scope, block in VARIANTS:
                w = min(o, W)
                dw, aw = p["done"][o - w:o], p["added"][o - w:o]
                if dw.sum() == 0:
                    row[name] = None
                    continue
                rec = None
                if scope == "recent10":
                    use, rec = False, p["added"][max(0, o - 10):o].astype(float)
                else:
                    use = (aw.sum() > 0) if scope == "paired" else False
                durs = np.sort(mc_durations(sim_rng, R, dw.astype(float), aw.astype(float), use, block=block,
                                            added_recent=rec))
                capped = np.minimum(durs, HORIZON + 1)
                row[name] = {"q": {t: q_type1(capped, t) for t in (0.5, 0.85, 0.95)},
                             "crps": crps_sample(capped, y), "durs": capped}
            for a in (0.1, 0.2, 0.3):
                row[f"ewma{a}"] = ewma_point(p["done"][max(0, o - 60):o].astype(float), R, a)
            row["naive"] = naive_point(hist_done, R)
            rows.append(row)
    return projects, rows


def summarize(rows, name, kind, factor=None):
    sel = [r for r in rows if r.get(name) is not None and (kind == "mc" or np.isfinite(r[name]))]
    if not sel:
        return None
    ys = np.array([r["y"] for r in sel], float)
    if kind == "mc":
        f = factor or 1.0
        q = {t: np.array([math.ceil(f * r[name]["q"][t]) if factor else r[name]["q"][t] for r in sel], float)
             for t in TAUS}
        crps = np.array([crps_sample(np.ceil(f * r[name]["durs"]) if factor else r[name]["durs"], r["y"])
                         for r in sel])
    else:
        pt = np.array([r[name] for r in sel], float)
        q = {t: pt for t in TAUS}
        crps = np.abs(pt - ys)
    cov = {t: float(np.mean(ys <= q[t])) for t in TAUS}
    out = {
        "n": len(sel), "projects": len({r["project"] for r in sel}),
        "cov50": cov[0.5], "cov85": cov[0.85], "cov95": cov[0.95],
        "p85_mean": float(q[0.85].mean()), "w50_95": float((q[0.95] - q[0.5]).mean()),
        "is85": float(np.mean([interval_score_upper(u, y) for u, y in zip(q[0.85], ys)])),
        "pin50": float(np.mean([pinball(a, y, 0.5) for a, y in zip(q[0.5], ys)])),
        "pin85": float(np.mean([pinball(a, y, 0.85) for a, y in zip(q[0.85], ys)])),
        "pin95": float(np.mean([pinball(a, y, 0.95) for a, y in zip(q[0.95], ys)])),
        "crps": float(crps.mean()),
        "rel_abs_err_p50": float(np.median(np.abs(q[0.5] - ys) / ys)),
    }
    # cluster bootstrap CI (by project) for P85 coverage
    br = np.random.default_rng(7)
    by_p: dict[int, list[int]] = {}
    hits = (ys <= q[0.85]).astype(int)
    for i, r in enumerate(sel):
        by_p.setdefault(r["project"], []).append(i)
    keys = list(by_p)
    bs = []
    for _ in range(1000):
        pick = br.choice(len(keys), size=len(keys), replace=True)
        idx = [i for k in pick for i in by_p[keys[k]]]
        bs.append(hits[idx].mean())
    out["cov85_lo"], out["cov85_hi"] = float(np.quantile(bs, 0.05)), float(np.quantile(bs, 0.95))
    return out


def conformal_factor(rows, name, level=0.85):
    s = np.sort([r["y"] / r[name]["q"][0.85] for r in rows if r.get(name) is not None])
    n = len(s)
    k = math.ceil((n + 1) * level)
    return float(s[min(k, n) - 1]), n


def evaluate_fallback(projects):
    """Thin history (not Monte Carlo eligible): point forecasts at days 5, 8, 11, 14."""
    rows = []
    for pi, p in enumerate(projects):
        for o in (5, 8, 11, 14):
            if o >= p["T"] or items_done_by(p, o) >= 10:
                continue
            hd = p["done"][:o].astype(float)
            R = p["initial_pts"] + int(p["added"][:o].sum()) - int(hd.sum())
            if R <= 0 or hd.sum() == 0:
                continue
            row = {"project": pi, "y": p["T"] - o}
            for a in (0.1, 0.2, 0.3):
                row[f"ewma{a}"] = ewma_point(hd, R, a)
            row["naive"] = naive_point(hd, R)
            rows.append(row)
    return rows


def mcse_study(projects, rows):
    """Replicate SD of P50/P85/P95 (working days) at 1k / 5k / 10k runs on three representative origins."""
    rng = np.random.default_rng(99)
    cand = sorted([r for r in rows if r.get("mc60") is not None], key=lambda r: r["mc60"]["q"][0.85])
    picks = [cand[len(cand) // 10], cand[len(cand) // 2], cand[(9 * len(cand)) // 10]]
    out = []
    for r in picks:
        p = projects[r["project"]]
        o = r["origin"]
        w = min(o, 60)
        dw, aw = p["done"][o - w:o].astype(float), p["added"][o - w:o].astype(float)
        use = False
        res = {}
        for n in (1000, 5000, 10000):
            qs = {0.5: [], 0.85: [], 0.95: []}
            for _ in range(100):
                d = np.sort(np.minimum(mc_durations(rng, r["R"], dw, aw, use, runs=n), HORIZON + 1))
                for t in qs:
                    qs[t].append(q_type1(d, t))
            res[n] = {t: (float(np.std(v, ddof=1)), float(np.mean(np.array(v) != np.median(v))), float(np.median(v)))
                      for t, v in qs.items()}
        out.append((r, res))
    return out


def fmt(x, pct=False, d=1):
    if x is None:
        return "-"
    return f"{100 * x:.{d}f}%" if pct else f"{x:.{d}f}"


def table(summaries, title):
    lines = [f"### {title}", "",
             "| Method | Forecasts (projects) | P50 cov. | P85 cov. (90% CI) | P95 cov. | Mean P85 (days ahead) | Mean P50-P95 width | Interval score (one-sided, a=0.15) | Pinball 0.5 | Pinball 0.85 | Pinball 0.95 | CRPS | Median rel. error of P50 |",
             "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for label, s in summaries:
        if s is None:
            continue
        lines.append(f"| {label} | {s['n']} ({s['projects']}) | {fmt(s['cov50'], True)} | {fmt(s['cov85'], True)} "
                     f"({fmt(s['cov85_lo'], True)}-{fmt(s['cov85_hi'], True)}) | {fmt(s['cov95'], True)} | "
                     f"{fmt(s['p85_mean'])} | {fmt(s['w50_95'])} | {fmt(s['is85'])} | {fmt(s['pin50'], d=2)} | "
                     f"{fmt(s['pin85'], d=2)} | {fmt(s['pin95'], d=2)} | {fmt(s['crps'], d=2)} | {fmt(s['rel_abs_err_p50'], True)} |")
    lines.append("")
    return lines


def main():
    t0 = time.time()
    md = ["# Forecast backtest", "",
          "Generated by `python3 -I math-ref/backtest.py` (also `run_all.py --backtest`). Deterministic (seed "
          f"{SEED}).", "",
          "**All data in this report is synthetic.** It comes from the generator in `backtest.py` with the "
          "assumptions listed below; it is not from real teams. Coverage measured here is evidence that the method "
          "behaves sensibly under plausible conditions, not a measured accuracy claim for real projects. The in-app "
          "calibration line (MATH_SPEC.md section 13) is what measures real accuracy.", ""]
    md += ["## Corpus", "",
           f"Two scenarios, {N_PROJECTS} projects each, simulated on a working-day grid until every task is done.", "",
           "| Assumption | Realistic scenario | Why |", "|---|---|---|",
           "| Initial scope | 25-120 tasks, sizes 1/2/3/5/8 points with p = .15/.25/.30/.20/.10 | typical Fibonacci-sized backlogs of a 1-6 month project |",
           "| Team capacity | 2-8 people x lognormal(ln 0.9, 0.35) points/person/day | heterogeneous teams; durations of 1-6 months |",
           "| Day-to-day noise | Gamma(shape 2) around capacity | single days are very noisy (CV ~0.7) |",
           "| Autocorrelation | log-capacity AR(1), phi ~ U(0.5, 0.95), sigma ~ U(0.15, 0.5) | good and bad weeks persist (illness, context switching, focus) |",
           "| Ramp-up | first 0-15 days at 50% -> 100% capacity | onboarding, discovery |",
           "| Stalls | start with p = 1/100 per day, geometric length (mean 6 days), capacity x 0.15 | blocked dependencies, holidays, incidents |",
           "| Scope growth | 30% of projects none; others add gamma ~ U(5%, 60%) of initial tasks as a Poisson stream decaying with time constant tau ~ U(10, 60) days | discovered work arrives early and tails off |",
           "| Completion | FIFO queue; a task finishes when accumulated work covers its size | lumpy point throughput, as in real boards |",
           "", "The **iid scenario** removes autocorrelation, ramp, stalls and scope growth (Gamma noise only). It is a "
           "harness check: a correct Monte Carlo should be close to nominal coverage there.", "",
           "Origins: at 20/35/50/65/80% of each project's true duration, when the Monte Carlo eligibility rule holds "
           "(>= 10 tasks done or >= 15 working days of history, >= 5 days) and work remains. Target: remaining working "
           f"days until the last task finished, including scope that arrived later. Monte Carlo: {RUNS} runs per "
           "forecast in the backtest (the product uses 10,000).", "",
           "## Scoring rules", "",
           "- Coverage at level p: share of forecasts where actual remaining days <= forecast quantile p. Nominal = p.",
           "- One-sided interval score at alpha = 0.15 for the claim 'done within u days' (u = P85): "
           "`IS = u + (1/0.15) * max(y - u, 0)`. Lower is better. It is the Gneiting-Raftery interval score with the "
           "lower bound fixed at today, and equals `pinball_0.85(u, y) / 0.15 + y`, so it is proper for the 85% quantile.",
           "- Pinball loss at tau: `tau * max(y - q, 0) + (1 - tau) * max(q - y, 0)`.",
           "- CRPS from the Monte Carlo sample: `mean|X - y| - 0.5 * mean|X - X'|`; for point forecasts it is the absolute error.",
           "- Point methods (EWMA, naive) use the point as every quantile, which is what showing a single date implies.",
           "- 90% CI on P85 coverage: cluster bootstrap over projects (1,000 resamples).", ""]
    results = {}
    for scen, seed in (("realistic", SEED), ("iid", SEED + 100)):
        projects, rows = evaluate(scen, seed)
        results[scen] = (projects, rows)
        sums = [("Monte Carlo, 60-day window, throughput only (spec, before correction)", summarize(rows, "mc60", "mc")),
                ("Monte Carlo, 30-day window, throughput only", summarize(rows, "mc30", "mc")),
                ("Monte Carlo, 60-day, scope paired with throughput day", summarize(rows, "mc60_paired", "mc")),
                ("Monte Carlo, 60-day, scope from last 10 days", summarize(rows, "mc60_recent10", "mc")),
                ("Monte Carlo, 60-day, 5-day block bootstrap", summarize(rows, "mc60_block5", "mc")),
                ("EWMA velocity, alpha 0.1", summarize(rows, "ewma0.1", "pt")),
                ("EWMA velocity, alpha 0.2 (spec)", summarize(rows, "ewma0.2", "pt")),
                ("EWMA velocity, alpha 0.3", summarize(rows, "ewma0.3", "pt")),
                ("Naive linear (average pace since start)", summarize(rows, "naive", "pt"))]
        results[scen + "_sums"] = sums
        md += table(sums, f"Scenario: {scen}")
        Ts = [p["T"] for p in projects]
        growth = [p["scope_total"] / p["initial_pts"] - 1 for p in projects]
        md += [f"Project durations: median {int(np.median(Ts))} working days (10th-90th percentile "
               f"{int(np.quantile(Ts, 0.1))}-{int(np.quantile(Ts, 0.9))}); scope growth median "
               f"{100 * np.median(growth):.0f}% (90th percentile {100 * np.quantile(growth, 0.9):.0f}%).", ""]
    md += ["### Thin-history fallback (not Monte Carlo eligible), realistic scenario", "",
           "Origins at working days 5, 8, 11 and 14 while fewer than 10 tasks are done. Point forecasts only.", "",
           "| Method | Forecasts | Share finished by the date | Mean absolute error (days) | Median relative error |",
           "|---|---|---|---|---|"]
    fb = evaluate_fallback(results["realistic"][0])
    for name in ("ewma0.1", "ewma0.2", "ewma0.3", "naive"):
        sel = [r for r in fb if np.isfinite(r[name])]
        ys = np.array([r["y"] for r in sel], float)
        pt = np.array([r[name] for r in sel], float)
        md.append(f"| {name} | {len(sel)} | {fmt(np.mean(ys <= pt), True)} | {np.mean(np.abs(pt - ys)):.1f} | "
                  f"{fmt(np.median(np.abs(pt - ys) / ys), True)} |")
    md.append("")
    # coverage by origin and by history length (realistic, mc60)
    projects, rows = results["realistic"]
    md += ["### Monte Carlo (spec) P85 coverage by origin, realistic scenario", "",
           "| Origin (share of duration) | Forecasts | P85 coverage |", "|---|---|---|"]
    for f in ORIGIN_FRACS:
        sel = [r for r in rows if r["frac"] == f and r.get("mc60")]
        if sel:
            md.append(f"| {int(f * 100)}% | {len(sel)} | {fmt(np.mean([r['y'] <= r['mc60']['q'][0.85] for r in sel]), True)} |")
    md += ["", "| History at origin (working days) | Forecasts | P85 coverage |", "|---|---|---|"]
    for lo, hi in ((5, 15), (15, 30), (30, 60), (60, 10 ** 6)):
        sel = [r for r in rows if lo <= r["hist"] < hi and r.get("mc60")]
        if sel:
            md.append(f"| {lo}-{hi if hi < 10 ** 6 else 'more'} | {len(sel)} | "
                      f"{fmt(np.mean([r['y'] <= r['mc60']['q'][0.85] for r in sel]), True)} |")
    md.append("")
    # conformal (split by project: even = calibration, odd = test)
    md += ["## Conformal correction", "",
           "Multiplicative split-conformal on remaining duration: score `s = y / P85`; on the calibration half "
           "(even-numbered projects) take `q = s_(ceil((n+1) * 0.85))`; corrected `P85' = ceil(q * P85)` (and the "
           "same factor on P50/P95 and the sample for CRPS). Evaluated on the odd-numbered projects only.", "",
           "| Scenario | Method | Factor q (n calib.) | Test P85 cov. before | after | P50 / P95 cov. after | Mean P85 before | after | IS before | after | CRPS before | after |",
           "|---|---|---|---|---|---|---|---|---|---|---|---|"]
    conf = {}
    for scen in ("realistic", "iid"):
        _, rows = results[scen]
        for name in ("mc60", "mc60_recent10"):
            cal = [r for r in rows if r["project"] % 2 == 0 and r.get(name)]
            test = [r for r in rows if r["project"] % 2 == 1 and r.get(name)]
            fct, n = conformal_factor(cal, name)
            b, a = summarize(test, name, "mc"), summarize(test, name, "mc", factor=fct)
            conf[(scen, name)] = (fct, b, a)
            md.append(f"| {scen} | {name} | {fct:.3f} ({n}) | {fmt(b['cov85'], True)} | {fmt(a['cov85'], True)} | "
                      f"{fmt(a['cov50'], True)} / {fmt(a['cov95'], True)} | "
                      f"{fmt(b['p85_mean'])} | {fmt(a['p85_mean'])} | {fmt(b['is85'])} | {fmt(a['is85'])} | "
                      f"{fmt(b['crps'], d=2)} | {fmt(a['crps'], d=2)} |")
    # product default: conformal quantile on ALL realistic projects, rounded up to a multiple of 1/40
    _, rows = results["realistic"]
    fct_all, n_all = conformal_factor([r for r in rows if r.get("mc60")], "mc60")
    default = math.ceil(fct_all * 40 - 1e-9) / 40
    conf["default"] = (fct_all, n_all, default)
    full = summarize(rows, "mc60", "mc", factor=default)
    iid_full = summarize(results["iid"][1], "mc60", "mc", factor=default)
    md += ["", f"**Product default factor.** Conformal quantile on all {n_all} realistic-scenario forecasts: "
           f"{fct_all:.4f}, rounded up to a multiple of 1/40: **{default:.3f}** (`{int(round(default * 40))}/40`). With it, "
           f"realistic-scenario P50 / P85 / P95 coverage = {fmt(full['cov50'], True)} / {fmt(full['cov85'], True)} / "
           f"{fmt(full['cov95'], True)} (in-sample), iid scenario = {fmt(iid_full['cov50'], True)} / "
           f"{fmt(iid_full['cov85'], True)} / {fmt(iid_full['cov95'], True)} (out-of-sample, over-covers because that "
           "world has no autocorrelation or growth).", ""]
    # MCSE
    md += ["## Monte Carlo standard error", "",
           "Three origins from the realistic corpus (short, median and long P85). 100 independent replicates per run "
           "count. SD = replicate standard deviation of the quantile in working days; 'differs' = share of "
           "replicates whose quantile differs from the replicate median (i.e. how often the shown date would change "
           "on a re-run with another seed).", "",
           "| Origin | Runs | P50 SD / differs | P85 SD / differs | P95 SD / differs | Median P50 / P85 / P95 |",
           "|---|---|---|---|---|---|"]
    for r, res in mcse_study(*results["realistic"]):
        for n, v in res.items():
            md.append(f"| project {r['project']}, day {r['origin']}, {r['R']} pts left | {n:,} | "
                      f"{v[0.5][0]:.2f} / {100 * v[0.5][1]:.0f}% | {v[0.85][0]:.2f} / {100 * v[0.85][1]:.0f}% | "
                      f"{v[0.95][0]:.2f} / {100 * v[0.95][1]:.0f}% | {v[0.5][2]:.0f} / {v[0.85][2]:.0f} / {v[0.95][2]:.0f} |")
    md.append("")
    md += ["## Public data", "",
           "Not used in this run. The Public Jira Dataset (Montgomery, Lüders, Maalej, MSR 2022; 16 public Jira "
           "repositories, ~2.7M issues; https://arxiv.org/abs/2201.08368, Zenodo concept DOI 10.5281/zenodo.5882881) "
           "is the best candidate for a real-data backtest: per-issue created/resolved timestamps and status "
           "histories give daily throughput and scope per project or fix-version. The 2022 dump was withdrawn for "
           "personal data and replaced by anonymised versions (2025); it ships as a large MongoDB dump, so it was not "
           "downloaded here. Follow-up: rerun this harness on fix-versions with >= 30 issues.", ""]
    md += ["## Findings and decisions", "", "FINDINGS_PLACEHOLDER", ""]
    text = "\n".join(md)
    text = text.replace("FINDINGS_PLACEHOLDER", findings(results, conf))
    path = os.path.join(HERE, "BACKTEST.md")
    # keep the task-level section written by backtest_m4.py (it has its own, separate run)
    begin, end = "<!-- task-forecast-backtest:start -->", "<!-- task-forecast-backtest:end -->"
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            old = fh.read()
        if begin in old and end in old:
            text = text.rstrip("\n") + "\n\n" + old[old.index(begin): old.index(end) + len(end)] + "\n"
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    print(f"backtest: wrote {os.path.join(HERE, 'BACKTEST.md')} in {time.time() - t0:.0f} s")


def findings(results, conf) -> str:
    def get(scen, label_start):
        for lbl, s in results[scen + "_sums"]:
            if lbl.startswith(label_start):
                return s
    mc = get("realistic", "Monte Carlo, 60-day window")
    mc30 = get("realistic", "Monte Carlo, 30-day window")
    pair = get("realistic", "Monte Carlo, 60-day, scope paired")
    rec = get("realistic", "Monte Carlo, 60-day, scope from last 10")
    blk = get("realistic", "Monte Carlo, 60-day, 5-day block")
    iid = get("iid", "Monte Carlo, 60-day window")
    ew1 = get("realistic", "EWMA velocity, alpha 0.1")
    ew = get("realistic", "EWMA velocity, alpha 0.2")
    nv = get("realistic", "Naive")
    fct, b, a = conf[("realistic", "mc60")]
    fct_all, n_all, default = conf["default"]
    return "\n".join([
        f"1. **Monte Carlo on throughput beats both baselines on every proper score.** Realistic scenario: CRPS "
        f"{mc['crps']:.2f} vs naive {nv['crps']:.2f} and EWMA(0.2) {ew['crps']:.2f}; pinball 0.85 {mc['pin85']:.2f} vs "
        f"{nv['pin85']:.2f} / {ew['pin85']:.2f}; one-sided interval score {mc['is85']:.1f} vs {nv['is85']:.1f} / {ew['is85']:.1f}.",
        f"2. **Uncorrected it under-covers:** P85 coverage {fmt(mc['cov85'], True)} (90% CI {fmt(mc['cov85_lo'], True)}-"
        f"{fmt(mc['cov85_hi'], True)}), more than 5 points below nominal, because real-looking throughput is autocorrelated "
        f"and work keeps arriving after the forecast. In the iid harness check it is {fmt(iid['cov85'], True)} (slightly "
        "conservative: whole-day durations and lumpy task completion), so the harness itself is sound.",
        f"3. **Decision: apply a multiplicative split-conformal factor.** Calibrated on half the projects ({fct:.3f}), "
        f"P85 coverage on the other half goes {fmt(b['cov85'], True)} -> {fmt(a['cov85'], True)} for +{a['p85_mean'] - b['p85_mean']:.1f} "
        f"days mean P85. Product default {default:.3f}, replaced by the workspace's own factor once it has enough "
        "resolved forecasts (MATH_SPEC.md 7.6).",
        f"4. **Decision: do not sample added scope by default.** Sampling it paired with throughput reaches "
        f"{fmt(pair['cov85'], True)} P85 coverage but only by pushing mean P85 from {mc['p85_mean']:.0f} to "
        f"{pair['p85_mean']:.0f} days (CRPS {pair['crps']:.1f} vs {mc['crps']:.1f}); drawing it from the last 10 days "
        f"gives {fmt(rec['cov85'], True)} with mean P85 {rec['p85_mean']:.0f} (CRPS {rec['crps']:.1f}). Discovered work "
        "tails off, so replaying early growth forever over-forecasts badly. The conformal factor, fitted to actual "
        "finish dates that include later scope, covers typical growth more sharply. Scope growth stays visible as "
        "its own signal; 'recent' scope sampling is available as a setting.",
        f"5. **Decision: 60-day window.** The 30-day window is worse on coverage ({fmt(mc30['cov85'], True)}) and CRPS "
        f"({mc30['crps']:.2f}). A 5-day block bootstrap did not help ({fmt(blk['cov85'], True)}, CRPS {blk['crps']:.2f}).",
        f"6. **Decision: EWMA alpha = 0.1, labelled rough.** Alpha 0.1 beats 0.2 and 0.3 (CRPS {ew1['crps']:.1f} vs "
        f"{ew['crps']:.1f}); in the thin-history regime it is on par with the naive average. A single date is met "
        f"only about half the time ({fmt(ew1['cov85'], True)}), which is why the fallback is never called '85% likely'.",
        "7. **Decision: 10,000 runs.** At 10,000 runs the replicate SD of P85 is at most about half a working day; at "
        "1,000 runs it exceeds a full day on long forecasts. Seeds are fixed per project and day, so the shown date never flickers between "
        "renders.",
    ])


if __name__ == "__main__":
    sys.path.insert(0, HERE)
    main()
