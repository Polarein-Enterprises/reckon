"""Client feedback as a score component, normalised so internal-only people are never penalised.

Rating r in 1..5 -> CF = (r - 1) x 25 (0..100, the Notion policy's customer-acceptance scale).

Model (crossed random effects, empirical Bayes by alternating moment estimates):
    CF_ij = mu + client_c(j) + person_i + e_ij
    client effect removes strict/lenient clients; person effect is shrunk toward 0 by n_i / (n_i + k_p),
    k_p = sigma_e^2 / tau_p^2.  Adjusted person feedback CF_adj_i = mu + person_i.
Blend (variant "centered", chosen by the fairness tests):
    w_i = W x rated_client_unit_share_i        (W = 15% by default; internal work = N/A, unrated = missing -> weight 0)
    score_i = (1 - w_i) base_i + w_i clip(base_i + (CF_adj_i - mu), 0, 100)  =  base_i + w_i (CF_adj_i - mu) (unclipped)
So average feedback leaves the score exactly where the person's own work puts it; good feedback lifts it, poor
feedback lowers it, by at most W x 100 points times the share.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

ITERS = 30


def to_cf(r):
    return (np.asarray(r, dtype=float) - 1) * 25


def fit_effects(ratings: pd.DataFrame, client_correction=True, shrink=True) -> dict:
    """ratings: columns person, client_id, cf. Returns mu, person effects, client effects, variance parts."""
    y = ratings.cf.to_numpy(float)
    P = ratings.person.to_numpy()
    Cl = ratings.client_id.to_numpy()
    mu = y.mean()
    pe = pd.Series(0.0, index=pd.unique(P))
    ce = pd.Series(0.0, index=pd.unique(Cl))
    s2e, tau_p, tau_c = y.var(), y.var() / 2, y.var() / 4
    for _ in range(ITERS):
        if client_correction:
            r = pd.Series(y - mu - pe.reindex(P).to_numpy()).groupby(Cl)
            n_c = r.size()
            raw_c = r.mean()
            tau_c = max(raw_c.var() - (s2e / n_c).mean(), 1e-6) if len(raw_c) > 1 else 1e-6
            kc = s2e / tau_c if shrink else 0.0
            ce = r.sum() / (n_c + kc)
        r = pd.Series(y - mu - ce.reindex(Cl).to_numpy()).groupby(P)
        n_p = r.size()
        raw_p = r.mean()
        tau_p = max(raw_p.var() - (s2e / n_p).mean(), 1e-6) if len(raw_p) > 1 else 1e-6
        kp = s2e / tau_p if shrink else 0.0
        pe = r.sum() / (n_p + kp)
        mu = float(np.mean(y - pe.reindex(P).to_numpy() - ce.reindex(Cl).to_numpy()))
        resid = y - mu - pe.reindex(P).to_numpy() - ce.reindex(Cl).to_numpy()
        s2e = max(float(resid.var()), 1e-6)
    return dict(mu=mu, person=pe, client=ce, n=n_p, sigma2_e=s2e, tau2_p=tau_p, tau2_c=tau_c,
                k_p=(s2e / tau_p) if shrink else 0.0)


def blend(base: pd.DataFrame, fx: dict, W=0.15, variant="centered") -> pd.DataFrame:
    """base: output of score.base_components (index person). Returns base + client columns and final score."""
    out = base.copy()
    adj = fx["mu"] + fx["person"]
    out["cf_adj"] = adj.reindex(out.index)
    has = out.cf_adj.notna()
    share = out.rated_client_unit_share if variant != "flat" else (out.rated_client_unit_share > 0).astype(float)
    out["cf_weight"] = np.where(has, W * share, 0.0)
    out["cf_status"] = np.where(out.client_unit_share == 0, "not_applicable",
                                np.where(has & (out.rated_client_unit_share > 0), "rated", "missing"))
    if variant in ("centered", "flat"):
        comp = (out.base + (out.cf_adj - fx["mu"])).clip(0, 100)
    elif variant == "naive":
        comp = out.cf_adj  # raw 0-100 CF used as a component: NOT fair when base != mu
    else:
        raise ValueError(variant)
    out["cf_component"] = comp
    out["score"] = np.where(out.cf_weight > 0, (1 - out.cf_weight) * out.base + out.cf_weight * comp.fillna(0), out.base)
    return out


def ratings_table(tasks: pd.DataFrame) -> pd.DataFrame:
    r = tasks[tasks.rating.notna() & (tasks.project_kind == "client")]
    return pd.DataFrame({"person": r.person.values, "client_id": r.client_id.values, "cf": to_cf(r.rating.values)})
