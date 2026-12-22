"""AFT recovers known truth on SYNTHETIC data, and censoring removes the bias of dropping open tasks."""
import os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from models.aft import HierAFT


def make(n=6000, seed=0):
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n, 3))
    person = rng.integers(0, 150, n); team = person % 10; proj = rng.integers(0, 30, n)
    up = rng.normal(0, .4, 150); vt = rng.normal(0, .2, 10); wp = rng.normal(0, .3, 30)
    beta = np.array([.5, -.3, 0.0])
    logT = 1.0 + X @ beta + up[person] + vt[team] + wp[proj] + .6 * rng.normal(size=n)
    logC = rng.normal(2.0, .8, n)  # censoring time
    ev = logT <= logC
    y = np.where(ev, logT, logC)
    df = pd.DataFrame(dict(person=person, team=team, project=proj))
    return X, df, y, ev, beta, up


def test_recovers_beta_and_sigma():
    X, df, y, ev, beta, up = make()
    m = HierAFT(lam={"person": .5, "team": .5, "project": .5}).fit(X, df, y, ev)
    b = m.beta_[1:] / m.sd_
    assert np.allclose(b, beta, atol=0.05), b
    assert abs(m.sigma_ - .6) < .05
    est = m.effects_["person"]
    assert np.corrcoef(est, up[np.array(sorted(m.levels_["person"], key=m.levels_["person"].get), int)])[0, 1] > .8


def test_censoring_beats_dropping():
    X, df, y, ev, beta, _ = make(seed=1)
    full = HierAFT().fit(X, df, y, ev)
    drop = HierAFT().fit(X[ev], df[ev], y[ev], ev[ev])
    assert abs(full.beta_[0] - 1.0) < abs(drop.beta_[0] - 1.0)
