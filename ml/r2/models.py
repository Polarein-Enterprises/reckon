"""Round 2 model zoo for F1 (task duration, log working days). Every model exposes the same interface:

    m = Model(**params).fit(fit_df, inner_df)      # inner_df: early stopping + split-conformal shifts
    q = m.predict(df)                              # {tau: log-quantile array}, tau in TAUS
    m.curve                                        # [{"it", "train", "val", "lr"}] per epoch / boosting round
    m.best_iter, m.n_iter                          # best epoch/round and rounds actually run

All models predict a centre (median of log time, or the model's own quantiles) and get P10/P85/P90 from split-conformal
shifts on the inner slice, so intervals are comparable across families.
"""
from __future__ import annotations

import copy
import importlib.util
import io
import os
import re
import sys
import time
from contextlib import redirect_stdout

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from r2.common import ALL, SEED, TAUS, conformal, quantiles  # noqa: E402
from models.aft import HierAFT  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_s = importlib.util.spec_from_file_location("r1train", os.path.join(HERE, "06_train.py"))
r1 = importlib.util.module_from_spec(_s)
_s.loader.exec_module(r1)

NTHREADS = 4
MAX_ROUNDS = 5000      # boosting ceiling (early stopping decides)
ES_ROUNDS = 200
MAX_EPOCHS = int(os.environ.get("R2_MAX_EPOCHS", 400))       # neural ceiling (early stopping decides)
PATIENCE = 16          # epochs without inner-val improvement (TabM paper uses 16)


def X_of(d):
    return d[ALL].to_numpy(np.float32)


def done(d):
    return d[d.ev_obs] if "ev_obs" in d else d


def ylog(d):
    col = "y_obs" if "y_obs" in d else "cycle_wd"
    return np.log(d[col].to_numpy(float))


class Base:
    name = "base"
    family = ""
    native_quantiles = False

    def __init__(self, **params):
        self.params = dict(params)
        # 'drop_year' is searched like any other hyper-parameter: 'year' lets trees learn the censoring artefact
        # "recent tasks are short" (only short ones had finished by the cut) and extrapolate it to the future.
        drop_year = bool(self.params.pop("drop_year", False))  # popped ONCE (an earlier version popped inside the
        # comprehension, so only the first feature saw True and 'year' was never dropped: see REPORT R2.10)
        self.feats = [f for f in ALL if not (drop_year and f == "year")]
        self.budget = self.params.pop("_budget", None)  # wall-clock seconds (search trials only)
        self.budget_hit = False
        self.curve, self.best_iter, self.n_iter = [], None, None

    def X(self, d):
        return d[self.feats].to_numpy(np.float32)

    def fit(self, fit, inner):
        t = time.time()
        self._fit(fit, inner)
        self.fit_seconds = time.time() - t
        c, q = self._center(inner)
        self.shifts = conformal(c, ylog(inner), q)
        return self

    def predict(self, d):
        c, q = self._center(d)
        return quantiles(c, self.shifts, q)

    def _center(self, d):  # -> (centre log, native quantile dict or None)
        raise NotImplementedError


# ------------------------------------------------------------------ Reckon's current method and baselines
class SizeMedian(Base):
    name, family = "Reckon current: median by size", "baseline"
    native_quantiles = True

    def _fit(self, fit, inner):
        cut = fit.loc[fit.ev_obs, "done"].max()  # = training cut (latest observed completion)
        self.m = r1.SizeMedian().fit(fit, cut)

    def _center(self, d):
        q = self.m.predict(d)
        return q[0.5], q


class Ridge(Base):
    name, family = "Ridge (log time)", "baseline"

    def _fit(self, fit, inner):
        from sklearn.linear_model import Ridge as R
        c = done(fit)
        X = self.X(c).astype(float)
        self.mu, self.sd = X.mean(0), X.std(0) + 1e-9
        self.m = R(alpha=self.params.get("alpha", 10.0)).fit((X - self.mu) / self.sd, ylog(c))

    def _center(self, d):
        return self.m.predict((self.X(d) - self.mu) / self.sd), None

    def importance(self):
        return dict(zip(self.feats, np.abs(self.m.coef_)))


# ------------------------------------------------------------------ survival models
class AFT(Base):
    name, family = "Hierarchical log-normal AFT (survival)", "survival"

    def _fit(self, fit, inner):
        lam = self.params.get("lam", 8.0)
        self.m = HierAFT(groups=("person", "team"), lam={"person": lam, "team": lam}, maxiter=self.params.get("maxiter", 400))
        self.m.fit(self.X(fit), fit, ylog(fit), fit.ev_obs.to_numpy())
        self.curve = [dict(it=i, train=v, val=None, lr=None) for i, v in enumerate(self.m.trace_)]
        self.n_iter = int(self.m.opt_.nit)
        self.best_iter = self.n_iter

    def _center(self, d):
        q = self.m.predict_quantiles(self.X(d), d, TAUS)
        return q[0.5], q

    def importance(self):
        return dict(zip(self.feats, np.abs(self.m.beta_[1:])))


class XGBAFT(Base):
    name, family = "XGBoost AFT (survival, censored)", "survival"

    def _fit(self, fit, inner):
        import xgboost as xgb
        p = self.params
        lo = fit.y_obs.to_numpy(float)
        hi = np.where(fit.ev_obs, lo, np.inf)
        dtr = xgb.DMatrix(self.X(fit), label_lower_bound=lo, label_upper_bound=hi)
        li = inner.y_obs.to_numpy(float)
        dva = xgb.DMatrix(self.X(inner), label_lower_bound=li, label_upper_bound=li)
        prm = dict(objective="survival:aft", eval_metric="aft-nloglik", aft_loss_distribution=p.get("dist", "normal"),
                   aft_loss_distribution_scale=p.get("scale", 1.0), tree_method="hist", learning_rate=p.get("lr", .05),
                   max_depth=p.get("max_depth", 6), min_child_weight=p.get("min_child_weight", 5),
                   subsample=p.get("subsample", .8), colsample_bytree=p.get("colsample", .8),
                   reg_lambda=p.get("l2", 1.0), nthread=NTHREADS, seed=SEED)
        ev = {}
        self.m = xgb.train(prm, dtr, MAX_ROUNDS, evals=[(dtr, "train"), (dva, "val")], early_stopping_rounds=ES_ROUNDS,
                           evals_result=ev, verbose_eval=False)
        tr_, va_ = ev["train"]["aft-nloglik"], ev["val"]["aft-nloglik"]
        self.curve = [dict(it=i, train=a, val=b, lr=prm["learning_rate"]) for i, (a, b) in enumerate(zip(tr_, va_))]
        self.best_iter, self.n_iter = int(self.m.best_iteration), len(tr_)

    def _center(self, d):
        import xgboost as xgb
        p = self.m.predict(xgb.DMatrix(self.X(d)), iteration_range=(0, self.best_iter + 1))
        return np.log(np.maximum(p, 1e-3)), None

    def importance(self):
        g = self.m.get_score(importance_type="total_gain")
        return {f: g.get(f"f{i}", 0.0) for i, f in enumerate(self.feats)}


# ------------------------------------------------------------------ gradient-boosted trees (centre on log time)
class LGBM(Base):
    name, family = "LightGBM (tuned)", "gbdt"

    def _fit(self, fit, inner):
        import lightgbm as lgb
        p = self.params
        c = done(fit)
        rec = {}
        self.m = lgb.LGBMRegressor(objective=p.get("objective", "l1"), n_estimators=MAX_ROUNDS,
                                   learning_rate=p.get("lr", .05), num_leaves=p.get("num_leaves", 63),
                                   min_child_samples=p.get("min_child_samples", 50), subsample=p.get("subsample", .8),
                                   subsample_freq=1, colsample_bytree=p.get("colsample", .8),
                                   reg_lambda=p.get("l2", 1.0), reg_alpha=p.get("l1", 0.0),
                                   max_bin=p.get("max_bin", 255), random_state=SEED, verbose=-1, n_jobs=NTHREADS)
        self.m.fit(self.X(c), ylog(c), eval_set=[(self.X(c), ylog(c)), (self.X(inner), ylog(inner))],
                   eval_names=["train", "val"], eval_metric="l1",
                   callbacks=[lgb.early_stopping(ES_ROUNDS, verbose=False), lgb.record_evaluation(rec)])
        tr_, va_ = rec["train"]["l1"], rec["val"]["l1"]
        self.curve = [dict(it=i, train=a, val=b, lr=p.get("lr", .05)) for i, (a, b) in enumerate(zip(tr_, va_))]
        self.best_iter, self.n_iter = int(self.m.best_iteration_), len(tr_)

    def _center(self, d):
        return self.m.predict(self.X(d), num_iteration=self.best_iter), None

    def importance(self):
        return dict(zip(self.feats, self.m.booster_.feature_importance("gain")))


class LGBMQ(Base):
    """Round-1 challenger, unchanged: one LightGBM quantile model per tau, 75 trees, no early stopping."""
    name, family = "LightGBM quantile (round-1 config)", "gbdt"
    native_quantiles = True

    def _fit(self, fit, inner):
        self.m = r1.GBM(n_estimators=self.params.get("n", 75)).fit(fit)
        self.n_iter = self.best_iter = self.params.get("n", 75)

    def _center(self, d):
        q = self.m.predict(d)
        return q[0.5], q


class XGB(Base):
    name, family = "XGBoost (tuned)", "gbdt"

    def _fit(self, fit, inner):
        import xgboost as xgb
        p = self.params
        c = done(fit)
        dtr = xgb.DMatrix(self.X(c), label=ylog(c))
        dva = xgb.DMatrix(self.X(inner), label=ylog(inner))
        obj = p.get("objective", "reg:absoluteerror")
        prm = dict(objective=obj, eval_metric="mae", tree_method="hist", learning_rate=p.get("lr", .05),
                   max_depth=p.get("max_depth", 6), min_child_weight=p.get("min_child_weight", 5),
                   subsample=p.get("subsample", .8), colsample_bytree=p.get("colsample", .8),
                   reg_lambda=p.get("l2", 1.0), reg_alpha=p.get("l1", 0.0), gamma=p.get("gamma", 0.0),
                   nthread=NTHREADS, seed=SEED)
        if obj == "reg:pseudohubererror":
            prm["huber_slope"] = p.get("huber_slope", 1.0)
        ev = {}
        self.m = xgb.train(prm, dtr, MAX_ROUNDS, evals=[(dtr, "train"), (dva, "val")], early_stopping_rounds=ES_ROUNDS,
                           evals_result=ev, verbose_eval=False)
        tr_, va_ = ev["train"]["mae"], ev["val"]["mae"]
        self.curve = [dict(it=i, train=a, val=b, lr=prm["learning_rate"]) for i, (a, b) in enumerate(zip(tr_, va_))]
        self.best_iter, self.n_iter = int(self.m.best_iteration), len(tr_)

    def _center(self, d):
        import xgboost as xgb
        return self.m.predict(xgb.DMatrix(self.X(d)), iteration_range=(0, self.best_iter + 1)), None

    def importance(self):
        g = self.m.get_score(importance_type="total_gain")
        return {f: g.get(f"f{i}", 0.0) for i, f in enumerate(self.feats)}


class Cat(Base):
    name, family = "CatBoost (tuned)", "gbdt"

    def _fit(self, fit, inner):
        from catboost import CatBoostRegressor
        p = self.params
        c = done(fit)
        self.m = CatBoostRegressor(loss_function=p.get("loss", "MAE"), eval_metric="MAE", iterations=MAX_ROUNDS,
                                   learning_rate=p.get("lr", .08), depth=p.get("depth", 6),
                                   l2_leaf_reg=p.get("l2", 3.0), random_strength=p.get("random_strength", 1.0),
                                   bagging_temperature=p.get("bagging_temperature", 1.0),
                                   border_count=p.get("border_count", 254), od_type="Iter", od_wait=ES_ROUNDS,
                                   use_best_model=True, random_seed=SEED, thread_count=NTHREADS, verbose=False,
                                   allow_writing_files=False)
        self.m.fit(self.X(c), ylog(c), eval_set=(self.X(inner), ylog(inner)))
        ev = self.m.get_evals_result()
        tr_, va_ = ev["learn"]["MAE"], ev["validation"]["MAE"]
        self.curve = [dict(it=i, train=a, val=b, lr=self.m.learning_rate_) for i, (a, b) in enumerate(zip(tr_, va_))]
        self.best_iter, self.n_iter = int(self.m.get_best_iteration()), len(tr_)

    def _center(self, d):
        return self.m.predict(self.X(d)), None

    def importance(self):
        return dict(zip(self.feats, self.m.get_feature_importance()))


# ------------------------------------------------------------------ deep tabular models (CPU, own training loop)
def _torch():
    import torch
    if not hasattr(torch.jit, "script"):  # pytabkit imports torch.jit.script, removed in torch 2.16
        torch.jit.script = lambda f=None, *a, **k: f
    torch.set_num_threads(NTHREADS)
    return torch


class _Prep:
    """Quantile-normal transform of features (fit on training rows), with inputs clipped to the training range first
    (QuantileTransformer would map an unseen larger value, e.g. year 2020, to its extreme +5.2 sd), and standardised
    log target."""

    def fit(self, X, y):
        from sklearn.preprocessing import QuantileTransformer
        self.qt = QuantileTransformer(n_quantiles=1000, output_distribution="normal", subsample=200_000,
                                      random_state=SEED).fit(X + 1e-6 * np.random.default_rng(SEED).standard_normal(X.shape))
        self.ym, self.ys = float(y.mean()), float(y.std())
        self.lo, self.hi = X.min(0), X.max(0)  # out-of-range values (e.g. a later 'year') are clipped to the training range
        self.keep = np.array([len(np.unique(X[:50_000, j])) > 1 for j in range(X.shape[1])])  # drop constant columns
        return self

    def X(self, X):
        return self.qt.transform(np.clip(X, self.lo, self.hi))[:, self.keep].astype(np.float32)


class _Torch(Base):
    family = "deep"

    def _build(self, n_features, Xtr_t):
        raise NotImplementedError

    def _forward(self, net, xb):
        return net(xb)  # (B, k) or (B,)

    def _fit(self, fit, inner):
        torch = _torch()
        torch.manual_seed(SEED)
        p = self.params
        c = done(fit)
        Xr, y = self.X(c), ylog(c)
        self.prep = _Prep().fit(Xr, y)
        Xt = torch.tensor(self.prep.X(Xr))
        yt = torch.tensor(((y - self.prep.ym) / self.prep.ys).astype(np.float32))
        Xv = torch.tensor(self.prep.X(self.X(inner)))
        yv = ylog(inner)
        self.net = self._build(Xt.shape[1], Xt)
        opt = torch.optim.AdamW(self.net.parameters(), lr=p.get("lr", 1e-3), weight_decay=p.get("wd", 1e-4))
        bs = p.get("batch", 1024)
        n = len(Xt)
        g = torch.Generator().manual_seed(SEED)
        best, best_state, bad = np.inf, None, 0
        t_start = time.time()
        for ep in range(MAX_EPOCHS):
            self.net.train()
            perm = torch.randperm(n, generator=g)
            tot = 0.0
            for i in range(0, n, bs):
                b = perm[i:i + bs]
                out = self._forward(self.net, Xt[b])
                tgt = yt[b].unsqueeze(-1) if out.dim() == 2 else yt[b]
                loss = torch.nn.functional.l1_loss(out, tgt.expand_as(out))  # median, averaged over ensemble members
                opt.zero_grad()
                loss.backward()
                opt.step()
                tot += float(loss.detach()) * len(b)
            train_l1 = tot / n * self.prep.ys  # back to log-time units
            val_l1 = float(np.mean(np.abs(self._predict_std(Xv) * self.prep.ys + self.prep.ym - yv)))
            self.curve.append(dict(it=ep, train=train_l1, val=val_l1, lr=opt.param_groups[0]["lr"]))
            if val_l1 < best - 1e-5:
                best, best_state, bad, self.best_iter = val_l1, copy.deepcopy(self.net.state_dict()), 0, ep
            else:
                bad += 1
                if bad >= PATIENCE:
                    break
            if self.budget and time.time() - t_start > self.budget:
                self.budget_hit = True
                break
        self.n_iter = ep + 1
        self.net.load_state_dict(best_state)

    def _predict_std(self, Xt):
        torch = _torch()
        self.net.eval()
        outs = []
        with torch.no_grad():
            for i in range(0, len(Xt), 4096):
                o = self._forward(self.net, Xt[i:i + 4096])
                outs.append((o.mean(-1) if o.dim() == 2 else o).numpy())
        return np.concatenate(outs)

    def _center(self, d):
        torch = _torch()
        return self._predict_std(torch.tensor(self.prep.X(self.X(d)))) * self.prep.ys + self.prep.ym, None


class TabMModel(_Torch):
    name = "TabM (k-ensemble MLP, PLE embeddings)"

    def _build(self, nf, Xt):
        import tabm
        import rtdl_num_embeddings as rne
        p = self.params
        emb = None
        if p.get("embeddings", True):
            bins = rne.compute_bins(Xt[:100_000], n_bins=p.get("n_bins", 32))
            emb = rne.PiecewiseLinearEmbeddings(bins, d_embedding=p.get("d_emb", 16), activation=False, version="B")
        return tabm.TabM.make(n_num_features=nf, cat_cardinalities=[], d_out=1, num_embeddings=emb,
                              n_blocks=p.get("n_blocks", 2), d_block=p.get("d_block", 256), dropout=p.get("dropout", .1),
                              k=p.get("k", 16))  # paper default 32; 16 to fit the CPU budget

    def _forward(self, net, xb):
        return net(xb).squeeze(-1)  # (B, k)


class FTT(_Torch):
    name = "FT-Transformer"

    def _build(self, nf, Xt):
        from rtdl_revisiting_models import FTTransformer
        p = self.params
        d = p.get("d_block", 64)
        return FTTransformer(n_cont_features=nf, cat_cardinalities=[], d_out=1, n_blocks=p.get("n_blocks", 2),
                             d_block=d, attention_n_heads=8, attention_dropout=p.get("att_drop", .1),
                             ffn_d_hidden=None, ffn_d_hidden_multiplier=4 / 3, ffn_dropout=p.get("ffn_drop", .1),
                             residual_dropout=0.0)

    def _forward(self, net, xb):
        return net(xb, None).squeeze(-1)


class RealMLP(Base):
    """Official RealMLP-TD (pytabkit). pytabkit reports only the validation metric per epoch, not the training loss."""
    name, family = "RealMLP (pytabkit, TD defaults)", "deep"

    def _fit(self, fit, inner):
        _torch()
        from pytabkit import RealMLP_TD_Regressor
        p = self.params
        c = done(fit)
        kw = dict(n_epochs=p.get("n_epochs", MAX_EPOCHS), verbosity=2, device="cpu", random_state=SEED,
                  n_threads=NTHREADS, use_early_stopping=True, early_stopping_additive_patience=PATIENCE,
                  early_stopping_multiplicative_patience=1, val_metric_name="mae")
        for k in ("lr", "p_drop", "wd", "hidden_width", "n_hidden_layers", "plr_sigma", "batch_size"):
            if k in p:
                kw[k] = p[k]
        self.m = RealMLP_TD_Regressor(**kw)
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.m.fit(self.X(c), ylog(c), self.X(inner), ylog(inner))
        vals = [float(v) for v in re.findall(r"Epoch \d+/\d+: val mae = ([0-9.eE+-]+)", buf.getvalue())]
        self.curve = [dict(it=i, train=None, val=v, lr=kw.get("lr")) for i, v in enumerate(vals)]
        self.n_iter = len(vals)
        self.best_iter = int(np.argmin(vals)) if vals else None

    def _center(self, d):
        return np.asarray(self.m.predict(self.X(d)), float).ravel(), None


REGISTRY = {c.__name__: c for c in [SizeMedian, Ridge, AFT, XGBAFT, LGBM, LGBMQ, XGB, Cat, TabMModel, FTT, RealMLP]}


class AutoGluon(Base):
    """AutoGluon-Tabular 'medium_quality' (its own model zoo + weighted ensemble, inner slice as tuning data), run in a
    separate venv. No per-epoch curve: AutoGluon's per-model validation scores are logged instead."""
    name, family = "AutoGluon (medium_quality ensemble)", "automl"
    PY = os.environ.get("AG_PY", "/tmp/claude-0/s/726226781571/scratchpad/agvenv/bin/python")

    def _fit(self, fit, inner):
        import json
        import subprocess
        import tempfile
        c = done(fit)
        self.dir = tempfile.mkdtemp(prefix="ag_", dir=os.path.join(HERE, "out", "cache"))
        c[self.feats].assign(y=ylog(c)).to_parquet(f"{self.dir}/fit.parquet")
        inner[self.feats].assign(y=ylog(inner)).to_parquet(f"{self.dir}/inner.parquet")
        subprocess.run([self.PY, "-I", os.path.join(HERE, "r2", "ag_worker.py"), "fit", self.dir,
                        str(self.params.get("time_limit", 600))], check=True)
        info = json.load(open(f"{self.dir}/fit_info.json"))
        self.leaderboard = info["leaderboard"]
        self.curve = [dict(it=i, train=None, val=-r["score_val"], lr=None, model=r["model"]) for i, r in enumerate(self.leaderboard)]
        self.n_iter = len(self.leaderboard)
        self.best_iter = 0

    def _center(self, d):
        import subprocess
        d[self.feats].to_parquet(f"{self.dir}/x.parquet")
        subprocess.run([self.PY, "-I", os.path.join(HERE, "r2", "ag_worker.py"), "predict", self.dir,
                        f"{self.dir}/x.parquet", f"{self.dir}/p.parquet"], check=True)
        return pd.read_parquet(f"{self.dir}/p.parquet").pred.to_numpy(float), None


REGISTRY["AutoGluon"] = AutoGluon
