"""Task-level backtest of MATH_SPEC.md section 19 on a SYNTHETIC corpus -> the "Task and milestone forecasts" section
of math-ref/BACKTEST.md.

Usage: python3 -I math-ref/backtest_m4.py [N_WORKSPACES]

What it measures, through the reference implementation itself (taskfc.py, not a re-implementation):
1. Per-task chance of finishing by the due date (19.1, Kaplan-Meier with censoring): reliability diagram in ten
   bins and the Brier score against three baselines.
2. Per-milestone Monte Carlo (19.3): P50 / P85 / P95 coverage of the milestone's actual finish, sequential (spec)
   against each milestone simulated alone on the whole team's throughput (parallel), and the Brier score of the
   chance by the milestone date.
3. Throughput predictability (19.4): the weekly coefficient of variation against the error of the project Monte
   Carlo forecast made at the same moment, to place the stable / variable / erratic thresholds.

The corpus is generated here from stated assumptions; it is not real project data. Deterministic given SEED.
"""
from __future__ import annotations

import math
import os
import random
import sys
import time
from datetime import date, timedelta
from fractions import Fraction as F

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)  # -I does not add the script directory to sys.path

from forecast import QUANTILES  # noqa: E402
from metrics import ceil_frac, quantile_type1  # noqa: E402
from metrics import Project, history  # noqa: E402
from taskfc import MILESTONE_FACTOR, milestone_forecast, straggler_bound, simulate_milestones, task_chance, throughput_predictability  # noqa: E402

SEED = 20261212
N_WORKSPACES = 40
PROJECTS_PER_WS = 3
STAGGER = 25            # working days between project starts in a workspace
ORIGIN_EVERY = 10       # working days between forecast origins
MC_RUNS = 1000          # per forecast in the backtest (the product uses 10,000)
FACTOR = F(9, 8)        # product default conformal factor (7.6)
BASE_DAY = date(2025, 1, 6)  # a Monday; the calendar is Monday-Friday without holidays
SIZES = ["XS", "S", "M", "L", "XL"]
SIZE_P = [0.12, 0.25, 0.33, 0.20, 0.10]
POINTS_C = {"XS": 100, "S": 200, "M": 300, "L": 500, "XL": 800}
BASE_CT = {"XS": 1.5, "S": 2.5, "M": 4.0, "L": 7.0, "XL": 11.0}  # median working days for an average person
# generator knobs (the ablation in the report switches them off one at a time)
KNOBS = {"stuck_p": 0.07, "shift_p": 0.3, "grow_p": 0.5, "sigma": 0.6, "interleave": 0.25}
BEGIN = "<!-- task-forecast-backtest:start -->"
END = "<!-- task-forecast-backtest:end -->"


def wd(i: int) -> date:
    """Working day index -> date (Monday-Friday grid from BASE_DAY)."""
    return BASE_DAY + timedelta(days=7 * (i // 5) + i % 5)


def iso(i: int) -> str:
    return wd(i).isoformat()


# ---------------------------------------------------------------- corpus

def gen_project(r: random.Random, pid: str, start: int) -> dict:
    """Simulate one project to completion on the working-day grid; returns tasks with true dates (day indices)."""
    team = r.randint(2, 6)
    speed = [math.exp(r.gauss(0, 0.25)) for _ in range(team)]
    wip = [r.choice([1, 1, 2]) for _ in range(team)]
    n_ms = r.randint(2, 4)
    optimism = math.exp(r.gauss(-0.15, 0.25))     # project-level estimate bias for due dates
    shift_day = start + r.randint(20, 80) if r.random() < KNOBS["shift_p"] else None
    shift = r.choice([0.6, 1.5])
    tasks: list[dict] = []
    for m in range(n_ms):
        for _ in range(r.randint(8, 28)):
            s = r.choices(SIZES, SIZE_P)[0]
            tasks.append({"id": f"{pid}_{len(tasks):03d}", "ms": m, "size": s, "created": start, "start": None,
                          "done": None, "due": None, "who": None})
    grow = r.random() < KNOBS["grow_p"]
    queue = list(range(len(tasks)))
    r.shuffle(queue)
    queue.sort(key=lambda k: tasks[k]["ms"])
    busy: list[list[int]] = [[] for _ in range(team)]
    day = start
    while (queue or any(busy)) and day < start + 2000:
        if grow and day < start + 60 and r.random() < 0.15:  # discovered work, early in the project
            open_ms = sorted({tasks[k]["ms"] for k in queue} | {tasks[k]["ms"] for b in busy for k in b})
            if open_ms:
                s = r.choices(SIZES, SIZE_P)[0]
                tasks.append({"id": f"{pid}_{len(tasks):03d}", "ms": r.choice(open_ms), "size": s, "created": day,
                              "start": None, "done": None, "due": None, "who": None})
                queue.append(len(tasks) - 1)
                queue.sort(key=lambda k: tasks[k]["ms"])
        for p in range(team):
            while len(busy[p]) < wip[p] and queue:
                # pull the next task in milestone order; 25% of the time one from a later milestone (interleaving)
                j = 0
                if r.random() < KNOBS["interleave"]:
                    later = [i for i, k in enumerate(queue) if tasks[k]["ms"] > tasks[queue[0]]["ms"]]
                    if later:
                        j = later[0]
                k = queue.pop(j)
                t = tasks[k]
                mult = shift if shift_day is not None and day >= shift_day else 1.0
                ct = BASE_CT[t["size"]] / speed[p] / mult * math.exp(r.gauss(0, KNOBS["sigma"])) * wip[p] ** 0.5
                if r.random() < KNOBS["stuck_p"]:
                    ct *= r.uniform(2, 4)  # stuck: waiting on someone, rework
                ct = max(1, round(ct))
                t["start"], t["who"] = day, f"{pid}_u{p}"
                t["done"] = day + ct - 1
                if r.random() < 0.75:
                    est = BASE_CT[t["size"]] * optimism * math.exp(r.gauss(0, 0.5))
                    t["due"] = day + max(1, round(est)) - 1
                busy[p].append(k)
        day += 1
        for p in range(team):
            busy[p] = [k for k in busy[p] if tasks[k]["done"] >= day]
    end = max(t["done"] for t in tasks)
    # milestone dates: planned from the initial scope at a guessed pace, with noise
    pace = sum(speed) / team * team / 4.0  # points (x100) per working day, rough
    ms = []
    cum = 0
    for m in range(n_ms):
        cum += sum(POINTS_C[t["size"]] / 100 for t in tasks if t["ms"] == m and t["created"] == start)
        ms.append({"id": f"{pid}_m{m}", "name": f"M{m + 1}", "order": m, "weight": 1, "status": "active",
                   "due": start + max(5, round(cum / pace * r.uniform(0.8, 1.3)))})
    return {"id": pid, "start": start, "end": end, "tasks": tasks, "milestones": ms}


def snapshot(p: dict, o: int) -> dict:
    """reckon.project.v1 as of working day o (state as of o; nothing after it)."""
    tasks = []
    for t in p["tasks"]:
        if t["created"] > o:
            continue
        started = t["start"] is not None and t["start"] <= o
        done = started and t["done"] <= o
        tasks.append({
            "id": t["id"], "parent_id": None, "milestone_id": f"{p['id']}_m{t['ms']}",
            "status": "done" if done else "in_progress" if started else "todo",
            "points_c": POINTS_C[t["size"]], "size": None,
            "created_at": f"{iso(t['created'])}T09:00:00Z", "created_date": iso(t["created"]),
            "started_at": f"{iso(t['start'])}T10:00:00Z" if started else None,
            "started_date": iso(t["start"]) if started else None,
            "completed_at": f"{iso(t['done'])}T16:00:00Z" if done else None,
            "completed_date": iso(t["done"]) if done else None,
            "due_date": iso(t["due"]) if started and t["due"] is not None else None,
            "assignees": [t["who"]] if started else [],
        })
    return {"schema": "reckon.project.v1", "as_of": iso(o),
            "project": {"id": p["id"], "start_date": iso(p["start"]), "target_date": None,
                        "progress_method": "effort"},
            "calendar": {"working_weekdays": [1, 2, 3, 4, 5], "holidays": []},
            "settings": {"mc": {"runs": MC_RUNS}},
            "milestones": [{"id": m["id"], "name": m["name"], "order": m["order"], "weight": 1, "status": "active",
                            "due_date": iso(m["due"])} for m in p["milestones"]],
            "tasks": tasks, "events": [], "status_updates": [], "baseline": None}


# ---------------------------------------------------------------- evaluation

def evaluate(n_ws: int):
    r = random.Random(SEED)
    task_rows, ms_rows, pred_rows = [], [], []
    for w in range(n_ws):
        projects = [gen_project(r, f"w{w}p{k}", STAGGER * k) for k in range(PROJECTS_PER_WS)]
        byid = {t["id"]: t for p in projects for t in p["tasks"]}
        last = max(p["end"] for p in projects)
        for o in range(20, last, ORIGIN_EVERY):
            live = [p for p in projects if p["start"] <= o]
            snaps = {p["id"]: snapshot(p, o) for p in live}
            for p in live:
                if p["end"] <= o:
                    continue
                pj = snaps[p["id"]]
                # 19.1: every open started task with a due date
                tc = task_chance({"schema": "reckon.task_risk.v1", "project_id": p["id"], "projects": list(snaps.values())})
                hist_done = [byid[t["id"]] for q in snaps.values() for t in q["tasks"]
                             if t["status"] == "done" and t["due_date"]]
                for row in tc["tasks"]:
                    t = byid[row["task_id"]]
                    if row["status"] in ("no_due_date", "overdue", "due_now"):
                        continue
                    y = int(t["done"] <= t["due"])
                    rec = {"status": row["status"], "y": y, "source": row["source"], "ws": w}
                    if row["status"] == "estimated":
                        rec["p"] = F(row["chance"]["exact"]) if "exact" in row["chance"] else None
                        rec["lo"], rec["hi"] = F(row["interval"]["lo"]), F(row["interval"]["hi"])
                        # baselines: workspace on-time rate so far; unconditional class CDF at the same horizon
                        rec["base_rate"] = (F(sum(1 for h in hist_done if h["done"] <= h["due"]), len(hist_done))
                                            if hist_done else F(1, 2))
                        age, rem = row["age_days"], row["remaining_days"]
                        same = [h for h in byid.values() if h["size"] == t["size"] and h["done"] is not None
                                and h["start"] is not None and h["done"] <= o and h["done"] >= o - 126
                                and any(h["id"].startswith(q + "_") for q in snaps)]
                        rec["uncond"] = (F(sum(1 for h in same if h["done"] - h["start"] + 1 <= age + rem), len(same))
                                         if same else F(1, 2))
                    task_rows.append(rec)
                # 19.3 and 19.4
                mf = milestone_forecast(pj)
                pr = throughput_predictability(pj)
                if not mf["available"]:
                    continue
                ms_true = {}
                for t in p["tasks"]:
                    k = f"{p['id']}_m{t['ms']}"
                    ms_true[k] = max(ms_true.get(k, 0), t["done"])
                seed = mf["seed"]
                prj = Project(pj)
                h = history(prj)
                fc_rows = [row for row in mf["milestones"] if row["status"] == "forecast"]
                # the same throughput simulation without the straggler bound (sequential, throughput only)
                seq_raw, _ = simulate_milestones(mf["remaining_c"], h["done_c"], None, MC_RUNS, 2000, seed,
                                                 [row["cumulative_c"] for row in fc_rows])
                ids = [row["milestone_id"] for row in fc_rows]
                with_bound = straggler_bound(prj, ids, seq_raw, MC_RUNS)  # the engine's durations before the factor
                for k, row in enumerate(fc_rows):
                    actual = ms_true[row["milestone_id"]] - o  # working days from as_of to the milestone's last finish
                    seq85 = quantile_type1(sorted(10 ** 9 if x is None else x for x in seq_raw[k]), QUANTILES["p85"])
                    # parallel alternative: this milestone alone on the whole team's throughput
                    raw, _ = simulate_milestones(row["remaining_c"], h["done_c"], None, MC_RUNS, 2000, seed,
                                                 [row["remaining_c"]])
                    par85 = quantile_type1(sorted(10 ** 9 if x is None else x for x in raw[0]), QUANTILES["p85"])
                    ms_rows.append({"pos": row["position"], "actual": actual, "p50": row["p50_days"],
                                    "p85": row["p85_days"], "p95": row["p95_days"], "raw85": row["p85_days_raw"],
                                    "seq85": None if seq85 == 10 ** 9 else seq85,
                                    "par85": None if par85 == 10 ** 9 else par85,
                                    # the chance by the milestone date the engine no longer reports (19.3)
                                    "chance": None if row["target_days"] is None else F(sum(
                                        1 for x in with_bound[k] if x is not None and row["target_days"] > 0
                                        and ceil_frac(MILESTONE_FACTOR * x) <= row["target_days"]), MC_RUNS),
                                    "target": row["target_days"], "ws": w})
                if pr["available"]:
                    raw, proj = simulate_milestones(mf["remaining_c"], h["done_c"], None, MC_RUNS, 2000, seed, [])
                    cor = sorted(10 ** 9 if x is None else ceil_frac(FACTOR * x) for x in proj)
                    p50 = quantile_type1(cor, QUANTILES["p50"])
                    p85 = quantile_type1(cor, QUANTILES["p85"])
                    actual = p["end"] - o
                    pred_rows.append({"cv": math.sqrt(F(pr["cv_squared"])), "label": pr["label"], "actual": actual,
                                      "p50": p50, "p85": p85, "ws": w})
    return task_rows, ms_rows, pred_rows


# ---------------------------------------------------------------- report

def brier(rows, key):
    return sum(float((r[key] - r["y"]) ** 2) for r in rows) / len(rows)


def cluster_ci(rows, stat, n_boot=500, seed=SEED):
    """90% cluster-bootstrap interval over workspaces."""
    rr = random.Random(seed)
    ws = sorted({r["ws"] for r in rows})
    by = {w: [r for r in rows if r["ws"] == w] for w in ws}
    vals = []
    for _ in range(n_boot):
        pick = [x for _ in ws for x in by[rr.choice(ws)]]
        if pick:
            vals.append(stat(pick))
    vals.sort()
    return vals[int(0.05 * len(vals))], vals[int(0.95 * len(vals)) - 1]


def pct(x):
    return f"{100 * x:.1f}%"


def section(n_ws: int = N_WORKSPACES) -> str:
    t0 = time.time()
    task_rows, ms_rows, pred_rows = evaluate(n_ws)
    est = [r for r in task_rows if r["status"] == "estimated"]
    for r in est:
        r["clim"] = F(sum(x["y"] for x in est), len(est))
    md = [BEGIN, "## Task and milestone forecasts (MATH_SPEC.md section 19)", "",
          "Generated by `python3 -I math-ref/backtest_m4.py` (deterministic, seed "
          f"{SEED}). **All data in this section is synthetic**: {n_ws} simulated workspaces of "
          f"{PROJECTS_PER_WS} overlapping projects, generated from the assumptions below, not from real teams. "
          "Forecasts are made by the reference implementation (`taskfc.py`) at an origin every "
          f"{ORIGIN_EVERY} working days, with the state as of that day, and scored against the simulated outcome. "
          f"Monte Carlo uses {MC_RUNS:,} runs per forecast here (the product uses 10,000) the project factor 9/8, and the milestone factors compared in the table below (the spec default is 19/10).", "",
          "| Assumption | Value | Why |", "|---|---|---|",
          "| Team | 2-6 people, speed lognormal(0, 0.25), 1-2 tasks in progress each | small teams, mixed work styles |",
          "| Scope | 2-4 milestones of 8-28 tasks, sizes XS-XL (p .12/.25/.33/.20/.10); half the projects add tasks during the first 60 days | discovered work |",
          "| Cycle time | median 1.5/2.5/4/7/11 working days by size, / person speed, x lognormal(0, 0.6), x sqrt(WIP); 7% stuck x U(2, 4) | heavy right tail, as on real boards |",
          "| Change | 30% of projects change pace x0.6 or x1.5 partway through | people leave, join or are pulled away |",
          "| Order | milestone order; 25% of pulls take a task from a later milestone | interleaving across milestones |",
          "| Due dates | 75% of tasks, set at start: size median x project optimism lognormal(-0.15, 0.25) x lognormal(0, 0.5) | estimates are noisy and lean optimistic |",
          "| Milestone dates | initial scope / a rough pace x U(0.8, 1.3) | plans are rough |", ""]
    # 19.1
    statuses: dict[str, int] = {}
    for r in task_rows:
        statuses[r["status"]] = statuses.get(r["status"], 0) + 1
    md += ["### Chance of finishing a task by its due date (19.1)", "",
           f"Open started tasks with a due date still ahead, over all origins: {len(task_rows):,}. Status: " +
           ", ".join(f"{k} {v:,}" for k, v in sorted(statuses.items())) + ". Scored: the estimated ones.", "",
           "Reliability (ten bins of the predicted chance):", "",
           "| Predicted | Tasks | Mean predicted | Observed on time |", "|---|---|---|---|"]
    for b in range(10):
        lo_b, hi_b = F(b, 10), F(b + 1, 10)
        rows = [r for r in est if lo_b <= r["p"] < hi_b or (b == 9 and r["p"] == 1)]
        if rows:
            md.append(f"| {b * 10}-{(b + 1) * 10}% | {len(rows):,} | {pct(sum(float(r['p']) for r in rows) / len(rows))} | "
                      f"{pct(sum(r['y'] for r in rows) / len(rows))} |")
    md += ["", "By display band (19.1):", "", "| Band | Tasks | Mean predicted | Observed on time |", "|---|---|---|---|"]
    for name, lo_b, hi_b in (("unlikely", F(0), F(3, 10)), ("toss-up", F(3, 10), F(7, 10)), ("likely", F(7, 10), F(2))):
        rows = [r for r in est if lo_b <= r["p"] < hi_b]
        if rows:
            md.append(f"| {name} | {len(rows):,} | {pct(sum(float(r['p']) for r in rows) / len(rows))} | "
                      f"{pct(sum(r['y'] for r in rows) / len(rows))} |")
    bs = {k: brier(est, k) for k in ("p", "uncond", "base_rate", "clim")}
    ci = cluster_ci(est, lambda rows: brier(rows, "p") - brier(rows, "clim"))
    md += ["", "| Forecast | Brier score (lower is better) |", "|---|---|",
           f"| Kaplan-Meier conditional on age (spec) | {bs['p']:.4f} |",
           f"| Same class history, not conditioned on age | {bs['uncond']:.4f} |",
           f"| Workspace on-time rate so far | {bs['base_rate']:.4f} |",
           f"| Overall on-time rate of the scored tasks (in-sample constant) | {bs['clim']:.4f} |", "",
           f"Brier skill against the in-sample constant: {1 - bs['p'] / bs['clim']:.3f} "
           f"(difference {bs['p'] - bs['clim']:+.4f}, 90% cluster-bootstrap CI {ci[0]:+.4f} to {ci[1]:+.4f}).", ""]
    # 19.3
    def cov_f(rows, key, f):
        ok = [r for r in rows if r[key] is not None]
        return sum(1 for r in ok if r["actual"] <= ceil_frac(f * r[key])) / len(ok)

    def is85(rows, key, f):
        ok = [r for r in rows if r[key] is not None]
        tot = 0.0
        for r in ok:
            u = ceil_frac(f * r[key])
            tot += u + max(r["actual"] - u, 0) / 0.15
        return tot / len(ok), sum(ceil_frac(f * r[key]) for r in ok) / len(ok)

    def fit(rows, key):
        """Smallest multiple of 1/40 with at least 85% of actuals <= ceil(f x raw P85) (split conformal)."""
        f = F(1)
        while cov_f(rows, key, f) < 0.85:
            f += F(1, 40)
        return f

    def cov(rows, key):
        ok = [r for r in rows if r[key] is not None]
        return sum(1 for r in ok if r["actual"] <= r[key]) / len(ok) if ok else float("nan")

    even = [r for r in ms_rows if r["ws"] % 2 == 0]
    odd = [r for r in ms_rows if r["ws"] % 2 == 1]
    f_even = fit(even, "raw85")
    f_all = fit(ms_rows, "raw85")
    variants = [("Sequential, throughput only", "seq85", FACTOR),
                ("Each milestone alone on the whole throughput (parallel)", "par85", FACTOR),
                ("Sequential with the straggler bound", "raw85", FACTOR),
                ("Sequential with the straggler bound, milestone factor (spec)", "raw85", MILESTONE_FACTOR)]
    md += ["### Per-milestone forecasts (19.3)", "",
           f"Milestone forecasts scored: {len(ms_rows):,}. Target: working days from the origin until the "
           "milestone's last task finished, including tasks added to it later. Interval score: the one-sided "
           "score for 'done within P85' (`P85 + max(actual - P85, 0) / 0.15`, lower is better).", "",
           "| Method | Factor | P85 coverage (90% CI) | Interval score | Mean P85 (days) |", "|---|---|---|---|---|"]
    for name, key, f in variants:
        ci_v = cluster_ci([r for r in ms_rows if r[key] is not None], lambda rows, k=key, ff=f: cov_f(rows, k, ff))
        sc, mean85 = is85(ms_rows, key, f)
        md.append(f"| {name} | {float(f):.3f} | {pct(cov_f(ms_rows, key, f))} ({pct(ci_v[0])}-{pct(ci_v[1])}) | "
                  f"{sc:.1f} | {mean85:.1f} |")
    md += ["", "Factor sweep for the spec method (coverage rises with the factor; the interval score is lowest near "
           "the middle, so reaching 85% costs sharpness):", "", "| Factor | P85 coverage | Interval score |", "|---|---|---|"]
    sweep = {}
    for f in (F(9, 8), F(5, 4), F(11, 8), F(3, 2), F(13, 8), F(7, 4), F(19, 10), F(2)):
        sweep[f] = (cov_f(ms_rows, "raw85", f), is85(ms_rows, "raw85", f)[0])
        md.append(f"| {f.numerator}/{f.denominator} | {pct(sweep[f][0])} | {sweep[f][1]:.1f} |")
    md += ["", f"Spec P50 / P85 / P95 coverage: {pct(cov(ms_rows, 'p50'))} / {pct(cov(ms_rows, 'p85'))} / "
           f"{pct(cov(ms_rows, 'p95'))}.", "",
           f"Split conformal check: the factor fitted on even-numbered workspaces is {float(f_even):.3f} "
           f"({f_even.numerator}/{f_even.denominator}); on the odd-numbered workspaces it gives P85 coverage "
           f"{pct(cov_f(odd, 'raw85', f_even))} (out of sample). Fitted on all: {float(f_all):.3f} "
           f"({f_all.numerator}/{f_all.denominator}); the spec default is {MILESTONE_FACTOR.numerator}/"
           f"{MILESTONE_FACTOR.denominator}.", ""]
    chance_rows = [dict(r, p=r["chance"], y=int(r["actual"] <= r["target"])) for r in ms_rows
                   if r["chance"] is not None and r["target"] and r["target"] > 0]
    if chance_rows:
        clim = F(sum(x["y"] for x in chance_rows), len(chance_rows))
        for r in chance_rows:
            r["clim"] = clim
        md += [f"Chance by the milestone date (computed here as 7.4 would; the engine does not report it): "
               f"{len(chance_rows):,} forecasts, Brier "
               f"{brier(chance_rows, 'p'):.4f} against {brier(chance_rows, 'clim'):.4f} for the in-sample constant.", "",
               "| Predicted chance | Forecasts | Mean predicted | Observed by the date |", "|---|---|---|---|"]
        for lo_b, hi_b in ((0, 2), (2, 4), (4, 6), (6, 8), (8, 11)):
            rows = [r for r in chance_rows if F(lo_b, 10) <= r["p"] < F(hi_b, 10)]
            if rows:
                md.append(f"| {lo_b * 10}-{min(hi_b * 10, 100)}% | {len(rows):,} | "
                          f"{pct(sum(float(r['p']) for r in rows) / len(rows))} | {pct(sum(r['y'] for r in rows) / len(rows))} |")
        md.append("")
    # 19.4
    proj_cov = sum(1 for r in pred_rows if r["actual"] <= r["p85"]) / len(pred_rows)
    md += ["### Throughput predictability thresholds (19.4)", "",
           f"Project forecasts with at least four weeks of throughput: {len(pred_rows):,}. Weekly CV of completed "
           "points against the project Monte Carlo (7.2, factor 9/8) made at the same origin. Error = "
           "|ln(actual / P50)|. Overall project P85 coverage in this corpus: " + pct(proj_cov) + ".", "",
           "| Weekly CV | Forecasts | P85 coverage | Median error | Share of forecasts |", "|---|---|---|---|---|"]
    edges = [0, 0.25, 0.5, 0.75, 1.0, 1.5, 99]
    for a, b in zip(edges, edges[1:]):
        rows = [r for r in pred_rows if a <= r["cv"] < b]
        if not rows:
            continue
        errs = sorted(abs(math.log(max(r["actual"], 1) / max(r["p50"], 1))) for r in rows)
        md.append(f"| {a:g}-{'' if b == 99 else f'{b:g}'} | {len(rows):,} | "
                  f"{pct(sum(1 for r in rows if r['actual'] <= r['p85']) / len(rows))} | {errs[len(errs) // 2]:.2f} | "
                  f"{pct(len(rows) / len(pred_rows))} |")
    for lab in ("stable", "variable", "erratic"):
        rows = [r for r in pred_rows if r["label"] == lab]
        if rows:
            errs = sorted(abs(math.log(max(r["actual"], 1) / max(r["p50"], 1))) for r in rows)
            md.append(f"| label {lab} | {len(rows):,} | {pct(sum(1 for r in rows if r['actual'] <= r['p85']) / len(rows))} | "
                      f"{errs[len(errs) // 2]:.2f} | {pct(len(rows) / len(pred_rows))} |")
    seq = (cov_f(ms_rows, "seq85", FACTOR), is85(ms_rows, "seq85", FACTOR)[0])
    par = (cov_f(ms_rows, "par85", FACTOR), is85(ms_rows, "par85", FACTOR)[0])
    stb = (cov_f(ms_rows, "raw85", FACTOR), is85(ms_rows, "raw85", FACTOR)[0])
    spec = (cov_f(ms_rows, "raw85", MILESTONE_FACTOR), is85(ms_rows, "raw85", MILESTONE_FACTOR)[0])
    best_f = min(sweep, key=lambda f: sweep[f][1])
    def pred_err(lo_cv, hi_cv):
        e = sorted(abs(math.log(max(r["actual"], 1) / max(r["p50"], 1))) for r in pred_rows if lo_cv <= r["cv"] < hi_cv)
        return e[len(e) // 2] if e else float("nan")
    likely = [r for r in est if r["p"] >= F(7, 10)]
    md += ["", "### Findings and decisions (task level)", "",
           f"1. **Task chance (19.1): kept.** Kaplan-Meier conditional on age beats every baseline (Brier {bs['p']:.3f} "
           f"vs {bs['uncond']:.3f} without conditioning on age, {bs['base_rate']:.3f} for the on-time rate so far, "
           f"{bs['clim']:.3f} for the in-sample constant; skill {1 - bs['p'] / bs['clim']:.2f}, 90% CI of the difference {ci[0]:+.3f} to {ci[1]:+.3f}). It is "
           "well calibrated below 50% and over-confident above 60% (pace changes and stuck tasks make history "
           f"optimistic): tasks put at 70% or more finished on time {pct(sum(r['y'] for r in likely) / len(likely))} of "
           "the time. **Decision:** the display leads with the band (unlikely / toss-up / likely), whose observed "
           "frequencies match the words; the percentage is secondary.",
           f"2. **Milestones (19.3): sequential, not parallel.** Simulating each milestone alone on the whole "
           f"throughput covers P85 {pct(par[0])} (interval score {par[1]:.1f}) against {pct(seq[0])} ({seq[1]:.1f}) "
           "for the sequential model.",
           f"3. **Straggler bound: kept, small gain.** {pct(seq[0])} -> {pct(stb[0])} P85 coverage at the same factor, "
           f"interval score {seq[1]:.1f} -> {stb[1]:.1f}. A first version that assumed a task older than all history "
           "needs as long again made forecasts constant and far too late and was dropped.",
           f"4. **Milestone factor {MILESTONE_FACTOR.numerator}/{MILESTONE_FACTOR.denominator} (conformal, as 7.6).** "
           f"With the project factor 9/8 milestone P85 covers only {pct(stb[0])}; the smallest multiple of 1/40 "
           f"reaching 85% on all forecasts is {f_all.numerator}/{f_all.denominator} (spec: {pct(spec[0])}, interval "
           f"score {spec[1]:.1f}); fitted on half the workspaces and checked on the other half: "
           f"{pct(cov_f(odd, 'raw85', f_even))}. The interval score is lowest near {float(best_f):.3f} "
           f"({pct(sweep[best_f][0])} coverage): honest 85% dates are wide in a world with heavy-tailed tasks.",
           f"5. **Chance by the milestone date: dropped.** Brier {brier(chance_rows, 'p'):.3f} against "
           f"{brier(chance_rows, 'clim'):.3f} for a constant: worse than saying nothing. The engine reports instead "
           "whether the P85 date is after the milestone's date.",
           f"6. **Project forecasts in this world under-cover too:** project P85 coverage {pct(proj_cov)} with 9/8 "
           "(the project-level backtest above, without task-level tails, gives about 86%). Section 7 is unchanged "
           "here; this is a finding for the next review of 7.6.",
           f"7. **Predictability thresholds (19.4).** Weekly CV does not predict forecast error below 1 (median "
           f"error {pred_err(0.25, 0.5):.2f} at CV 0.25-0.5, {pred_err(0.5, 1.0):.2f} at 0.5-1), and low CV forecasts "
           f"cover worst (narrow and over-confident). From CV 1 the error grows ({pred_err(1.0, 99):.2f}). "
           f"**Decision:** erratic from CV 1 (the error step; {pct(sum(1 for r in pred_rows if r['cv'] >= 1) / len(pred_rows))} "
           "of forecasts); stable below 1/2 describes the weekly "
           "pattern only and must never be shown as 'the forecast is reliable'.",
           "", f"_Run time {time.time() - t0:.0f} s._", END]
    text = "\n".join(md)
    globals()["_LAST"] = {"bs": bs, "ci": ci, "ms": ms_rows, "pred": pred_rows, "est": est, "f_even": f_even,
                          "f_all": f_all}
    return text


def write(text: str) -> None:
    path = os.path.join(HERE, "BACKTEST.md")
    with open(path, encoding="utf-8") as fh:
        doc = fh.read()
    if BEGIN in doc and END in doc:
        doc = doc[: doc.index(BEGIN)] + text + doc[doc.index(END) + len(END):]
    else:
        doc = doc.rstrip("\n") + "\n\n" + text + "\n"
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(doc)


if __name__ == "__main__":
    n = int(sys.argv[1]) if len(sys.argv) > 1 else N_WORKSPACES
    out = section(n)
    if "--print" in sys.argv:
        print(out)
    else:
        write(out)
        print(out)
