"""Performance score from the brief (float reference, ml/ only; not the app engine).

D = 2.5^s x novelty x skill_gap x iteration x coordination x risk x AI,  s = 0..4
    each multiplier m applies as m^(level-3) on the 1-5 rubric, so level 3 = 1 (MATH_SPEC 25.3 form);
    AI: none 1, partial 0.75, heavy 0.5.
Q = clip(1 - 0.15 reopens - 0.10 bugs - 0.05 (review_rounds - 1)+ + 0.05 tests_added, 0.5, 1.1)
C = clip((Lw / median Lw for that size)^0.2, 0.85, 1.15); 1 for non-code tasks
U = D x Q x C x share
rate = sum U over the window (28 days) / available days in the window
P = rate / median rate at the person's level (seniority sets the bar, never multiplies)
Composite = weighted mean of delivery (P capped at 1.5, mapped 0-100 as 100 x min(P,1.5)/1.5), reliability,
quality, estimate accuracy and collaboration; provisional when fewer than 10 done tasks.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from variables import D_MULT, LINE_WEIGHTS, SCORE_WEIGHTS  # noqa: E402

AI = {"none": D_MULT["ai_none"], "partial": D_MULT["ai_partial"], "heavy": D_MULT["ai_heavy"]}
FACTORS = ["novelty", "skill_gap", "iteration", "coordination", "risk"]
WINDOW = 28
PROVISIONAL_BELOW = 10
HELP_TARGET_PER_28D = 4


def difficulty(t: pd.DataFrame) -> pd.Series:
    d = D_MULT["scope_base"] ** t["size_s"].astype(float)
    for f in FACTORS:
        if f in t:
            d = d * D_MULT[f] ** (t[f].astype(float).fillna(3) - 3)  # unrated factor = neutral (round 7)
    return d * t["ai"].map(AI).fillna(1.0)


QSRC = ["reopens", "linked_bugs", "review_rounds", "tests_added"]


def quality(t: pd.DataFrame) -> pd.Series:
    """Quality multiplier; a missing signal counts as neutral, a task with no signal at all is NaN (no data)."""
    g = {c: (t[c].astype(float) if c in t else pd.Series(np.nan, index=t.index)) for c in QSRC}
    q = (1 - .15 * g["reopens"].fillna(0) - .10 * g["linked_bugs"].fillna(0)
         - .05 * (g["review_rounds"].fillna(1) - 1).clip(lower=0) + .05 * g["tests_added"].fillna(0))
    none = pd.concat(g.values(), axis=1).isna().all(axis=1)
    return q.clip(.5, 1.1).where(~none)


def weighted_lines(t: pd.DataFrame) -> pd.Series:
    lw = 0.0
    for c, w in LINE_WEIGHTS.items():
        col = f"lines_{c}"
        if col in t:
            lw = lw + w * t[col]
    return lw if not isinstance(lw, float) else pd.Series(0.0, index=t.index)


def code_factor(t: pd.DataFrame) -> pd.Series:
    lw = weighted_lines(t)
    med = lw.where(lw > 0).groupby(t.size_s).transform("median")
    c = ((lw / med) ** 0.2).clip(.85, 1.15)
    return c.where(t.code & (lw > 0), 1.0).fillna(1.0)


def units(t: pd.DataFrame) -> pd.DataFrame:
    t = t.copy()
    t["D"] = difficulty(t)
    t["Q"] = quality(t)
    t["C"] = code_factor(t)
    t["U"] = t.D * t.Q.fillna(1.0) * t.C * t.share  # no quality data: units unscaled
    return t


def base_components(t: pd.DataFrame, people: pd.DataFrame, weights: dict | None = None) -> pd.DataFrame:
    """Per person: rate, P (vs level median), five components, base composite (no client feedback)."""
    weights = weights or SCORE_WEIGHTS
    t = units(t)
    win_days = people.set_index("person").available_days.astype(float)
    g = t.groupby("person")
    out = pd.DataFrame({"U": g.U.sum(), "n_done": g.size()})
    out = out.join(people.set_index("person")[["level"]], how="right").fillna({"U": 0, "n_done": 0})
    out["rate"] = out.U / win_days.reindex(out.index)
    out["P"] = out.rate / out.groupby("level").rate.transform("median")
    out["delivery"] = 100 * out.P.clip(upper=1.5) / 1.5

    def rate_over(num, have):
        """Unit-weighted mean over the tasks that HAVE the signal; NaN (no data) when none has it (round 7: the
        denominator was all units, so a task without a due date or estimate counted as a miss)."""
        tt = t.assign(n=t.U * num.fillna(0), d=t.U * have)
        gg = tt.groupby("person")
        d = gg.d.sum().reindex(out.index)
        return (100 * gg.n.sum().reindex(out.index) / d).where(d > 0)
    on_time = t.on_time.astype(float) if "on_time" in t else pd.Series(np.nan, index=t.index)
    out["reliability"] = rate_over(on_time, on_time.notna())
    out["quality"] = rate_over((t.Q - .5) / .6, t.Q.notna())
    ratio = np.minimum(t.actual_days, t.est_days) / np.maximum(t.actual_days, t.est_days)
    out["estimate_accuracy"] = rate_over(ratio, ratio.notna())
    target = HELP_TARGET_PER_28D * win_days / 20  # 20 working days ~ 28 calendar days
    if "helped_others" in t and t.helped_others.notna().any():
        help_ = t.groupby("person").helped_others.sum(min_count=1)
        known = t.groupby("person").helped_others.apply(lambda x: x.notna().any()).reindex(out.index).fillna(False)
        coll = 100 * (help_.reindex(out.index).fillna(0) / target.reindex(out.index)).clip(upper=1)
        out["collaboration"] = coll.where(known.astype(bool))
    else:  # no collaboration source at all: no data, not zero (MATH_SPEC 11.2)
        out["collaboration"] = np.nan
    comps = list(weights)
    w = pd.Series(weights, dtype=float)
    vals = out[comps]
    mask = vals.notna()
    out["base"] = ((vals.fillna(0) * w).sum(axis=1) / (mask * w).sum(axis=1)).where(mask.any(axis=1))
    out["coverage"] = (mask * w).sum(axis=1) / w.sum()
    out["low_coverage"] = out.coverage < 0.5
    out["provisional"] = out.n_done < PROVISIONAL_BELOW
    # client-unit shares (rated / unrated) for the client-feedback weight
    cu = t[t.project_kind == "client"].groupby("person").U.sum()
    rated = t[(t.project_kind == "client") & t.rating.notna()].groupby("person").U.sum()
    out["client_unit_share"] = (cu.reindex(out.index).fillna(0) / out.U).fillna(0)
    out["rated_client_unit_share"] = (rated.reindex(out.index).fillna(0) / out.U).fillna(0)
    return out
