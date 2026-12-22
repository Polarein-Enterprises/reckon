"""Hierarchical log-normal accelerated failure time (AFT) model with right censoring.

    log T_i = x_i' beta + u_person(i) + v_team(i) + w_project(i) + sigma * eps,   eps ~ N(0, 1)

Random effects have Gaussian priors N(0, tau_g^2); fitted by MAP (penalised likelihood, L-BFGS) with the penalty
lambda_g = 1 / (2 tau_g^2) chosen on a time-ordered validation slice. Censored rows (tasks still open at the training
cut-off, observed age a) contribute log S(log a). Unseen groups at prediction time get effect 0 (the prior mean).
Quantiles: mu + sigma * z_tau.
"""
from __future__ import annotations

import numpy as np
import scipy.sparse as sp
from scipy.optimize import minimize
from scipy.special import log_ndtr, ndtri
from scipy.stats import norm


class HierAFT:
    def __init__(self, groups=("person", "team", "project"), lam=None, l2_beta=1e-3, maxiter=400):
        self.groups = list(groups)
        self.lam = dict(lam or {g: 2.0 for g in self.groups})
        self.l2_beta = l2_beta
        self.maxiter = maxiter

    # --- design -----------------------------------------------------------
    def _index(self, df, fit):
        mats = []
        for g in self.groups:
            keys = df[g].astype(str).to_numpy()
            if fit:
                lv = np.unique(keys)
                self.levels_[g] = {k: i for i, k in enumerate(lv)}
            m = self.levels_[g]
            idx = np.array([m.get(k, -1) for k in keys])
            ok = idx >= 0
            mats.append(sp.csr_matrix((np.ones(ok.sum()), (np.nonzero(ok)[0], idx[ok])), shape=(len(df), len(m))))
        return sp.hstack(mats).tocsr() if mats else sp.csr_matrix((len(df), 0))

    def fit(self, X, df, y_log, event):
        """X: (n, p) dense standardised features; df: frame with group columns; y_log: log time (log age if
        censored); event: 1 = finished, 0 = censored."""
        self.levels_ = {}
        X = np.asarray(X, float)
        self.mean_ = X.mean(0)
        self.sd_ = X.std(0) + 1e-9
        Xs = np.column_stack([np.ones(len(X)), (X - self.mean_) / self.sd_])
        Z = self._index(df, True)
        sizes = [len(self.levels_[g]) for g in self.groups]
        pen = np.concatenate([np.full(s, self.lam[g]) for g, s in zip(self.groups, sizes)])
        p = Xs.shape[1]
        y = np.asarray(y_log, float)
        ev = np.asarray(event, bool)
        n = len(y)

        def f(theta):
            b, u, ls = theta[:p], theta[p:-1], theta[-1]
            s = np.exp(ls)
            mu = Xs @ b + Z @ u
            z = (y - mu) / s
            nll_e = (ls + 0.5 * z ** 2)[ev]
            lsurv = log_ndtr(-z[~ev])
            nll = nll_e.sum() - lsurv.sum()
            g_mu = np.zeros(n)
            g_mu[ev] = -z[ev] / s
            h = np.exp(norm.logpdf(z[~ev]) - lsurv)  # hazard of std normal
            g_mu[~ev] = -h / s
            g_ls = (1 - z[ev] ** 2).sum() + (-h * z[~ev]).sum()
            obj = nll / n + (pen * u ** 2).sum() / n + self.l2_beta * (b[1:] ** 2).sum()
            gb = Xs.T @ g_mu / n
            gb[1:] += 2 * self.l2_beta * b[1:]
            gu = Z.T @ g_mu / n + 2 * pen * u / n
            self.trace_.append(float(obj))
            return obj, np.concatenate([gb, gu, [g_ls / n]])

        self.trace_ = []  # objective at every function evaluation (training loss curve)
        th0 = np.zeros(p + Z.shape[1] + 1)
        th0[0] = y[ev].mean() if ev.any() else y.mean()
        th0[-1] = np.log(y[ev].std() + 1e-3) if ev.sum() > 1 else 0.0
        r = minimize(f, th0, jac=True, method="L-BFGS-B", options=dict(maxiter=self.maxiter))
        self.opt_ = r
        self.beta_ = r.x[:p]
        self.u_ = r.x[p:-1]
        self.sigma_ = float(np.exp(r.x[-1]))
        off = np.cumsum([0] + sizes)
        self.effects_ = {g: self.u_[off[i]:off[i + 1]] for i, g in enumerate(self.groups)}
        return self

    def predict_mu(self, X, df):
        Xs = np.column_stack([np.ones(len(X)), (np.asarray(X, float) - self.mean_) / self.sd_])
        return Xs @ self.beta_ + self._index(df, False) @ self.u_

    def predict_quantiles(self, X, df, taus=(0.1, 0.5, 0.85, 0.9)):
        mu = self.predict_mu(X, df)
        return {t: mu + self.sigma_ * ndtri(t) for t in taus}

    def coef_table(self, names):
        """Coefficients per 1 SD of each feature (log-time scale) and as a time ratio exp(b)."""
        return [dict(name=n, coef=float(b), time_ratio=float(np.exp(b))) for n, b in zip(names, self.beta_[1:])]

    def variance_parts(self):
        return {g: float(np.var(v)) if len(v) else 0.0 for g, v in self.effects_.items()} | {"residual": self.sigma_ ** 2}
