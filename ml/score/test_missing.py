"""Round 7: missing data is not zero (MATH_SPEC 11.2) in the research score (synthetic rows, a unit test only)."""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from score import base_components  # noqa: E402
from variables import SCORE_WEIGHTS  # noqa: E402


def _tasks(**over):
    t = pd.DataFrame(dict(person=["a", "a", "b", "b"], size_s=[1, 2, 1, 2], ai=["none"] * 4, reopens=[0, 1, 0, 0],
                          linked_bugs=[0] * 4, review_rounds=[1] * 4, tests_added=[0] * 4, code=[False] * 4,
                          share=[1.0] * 4, on_time=[1, 0, 1, 1], actual_days=[2, 3, 2, 4], est_days=[2, 2, 2, 4],
                          project_kind=["internal"] * 4, rating=[np.nan] * 4, helped_others=[1, 0, 2, 0]))
    for k, v in over.items():
        if v is None:
            t = t.drop(columns=k)
        else:
            t[k] = v
    return t


PEOPLE = pd.DataFrame(dict(person=["a", "b"], level=[1, 1], available_days=[20, 20]))


def test_no_collaboration_source_is_null_and_renormalised():
    full = base_components(_tasks(), PEOPLE)
    none = base_components(_tasks(helped_others=None), PEOPLE)
    assert none.collaboration.isna().all()
    assert (none.coverage < full.coverage).all()
    comps = ["delivery", "reliability", "estimate_accuracy", "quality"]
    w = pd.Series({c: SCORE_WEIGHTS[c] for c in comps}, dtype=float)
    expect = (none[comps] * w).sum(axis=1) / w.sum()
    assert np.allclose(none.base, expect)


def test_missing_due_dates_do_not_count_as_misses():
    out = base_components(_tasks(on_time=[1, np.nan, np.nan, np.nan]), PEOPLE)
    assert out.loc["a", "reliability"] == 100
    assert np.isnan(out.loc["b", "reliability"])


def test_unrated_factor_is_neutral():
    t = _tasks()
    t["novelty"] = [np.nan, 3, np.nan, 3]
    a = base_components(t, PEOPLE)
    b = base_components(_tasks(), PEOPLE)
    assert np.allclose(a.U, b.U)
