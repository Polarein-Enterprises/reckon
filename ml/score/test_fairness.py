"""Fairness and correctness tests for the score + client feedback (all SYNTHETIC data)."""
import os
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from client_feedback import blend, fit_effects, ratings_table, to_cf  # noqa: E402
from score import base_components, difficulty, quality  # noqa: E402
from synth import generate  # noqa: E402


@pytest.fixture(scope="module")
def world():
    return generate(seed=11)


def _twin(world, avg_feedback=True):
    """Clone one client-only person as an internal-only twin with identical work."""
    t, people = world["tasks"], world["people"]
    cp = people[people.mix == "client"].iloc[0].person
    mine = t[t.person == cp].copy()
    twin = mine.copy()
    twin["person"] = "twin"
    twin["project_kind"] = "internal"
    twin["client_id"] = None
    twin["rating"] = None
    p2 = pd.concat([people, people[people.person == cp].assign(person="twin")], ignore_index=True)
    t2 = pd.concat([t, twin], ignore_index=True)
    return cp, t2, p2


def test_cf_scale():
    assert list(to_cf([1, 2, 3, 4, 5])) == [0, 25, 50, 75, 100]


def test_difficulty_and_quality_examples():
    t = pd.DataFrame(dict(size_s=[2, 4], novelty=[3, 4], skill_gap=[3, 3], iteration=[3, 3], coordination=[3, 3],
                          risk=[3, 3], ai=["none", "heavy"], reopens=[0, 2], linked_bugs=[0, 1], review_rounds=[1, 3],
                          tests_added=[1, 0]))
    d = difficulty(t)
    assert d[0] == pytest.approx(2.5 ** 2)
    assert d[1] == pytest.approx(2.5 ** 4 * 1.2 * 0.5)
    q = quality(t)
    assert q[0] == pytest.approx(1.05)
    assert q[1] == pytest.approx(0.5)  # 1 - .3 - .1 - .1 = .5


def test_internal_vs_client_identical_work_average_feedback(world):
    cp, t2, p2 = _twin(world)
    base = base_components(t2, p2)
    fx = fit_effects(ratings_table(t2))
    fx["person"] = fx["person"].copy()
    fx["person"][cp] = 0.0  # exactly average feedback
    out = blend(base, fx)
    assert out.loc["twin", "cf_status"] == "not_applicable"
    assert out.loc["twin", "cf_weight"] == 0
    assert out.loc[cp, "cf_weight"] > 0
    assert abs(out.loc[cp, "score"] - out.loc["twin", "score"]) < 0.5


def test_naive_variant_is_unfair(world):
    cp, t2, p2 = _twin(world)
    base = base_components(t2, p2)
    fx = fit_effects(ratings_table(t2))
    fx["person"] = fx["person"].copy()
    fx["person"][cp] = 0.0
    out = blend(base, fx, variant="naive")
    gap = abs(out.loc[cp, "score"] - out.loc["twin", "score"])
    expected = out.loc[cp, "cf_weight"] * abs(out.loc[cp, "base"] - fx["mu"])
    assert gap == pytest.approx(expected, rel=1e-6)


def test_missing_and_na_are_never_zero_or_five(world):
    t = world["tasks"].copy()
    cp = world["people"][world["people"].mix == "client"].iloc[1].person
    t.loc[t.person == cp, "rating"] = None  # client work, no rating yet
    base = base_components(t, world["people"])
    out = blend(base, fit_effects(ratings_table(t)))
    assert out.loc[cp, "cf_status"] == "missing"
    assert out.loc[cp, "cf_weight"] == 0
    assert out.loc[cp, "score"] == pytest.approx(out.loc[cp, "base"])


def test_weight_scales_with_client_share(world):
    base = base_components(world["tasks"], world["people"])
    out = blend(base, fit_effects(ratings_table(world["tasks"])))
    rated = out[out.cf_status == "rated"]
    assert np.allclose(rated.cf_weight, 0.15 * rated.rated_client_unit_share)
    assert (out[out.cf_status == "not_applicable"].score == out[out.cf_status == "not_applicable"].base).all()


def test_client_correction_recovers_truth_better():
    w = generate(seed=3, client_sd=1.0)
    rt = ratings_table(w["tasks"])
    truth = w["people"].set_index("person").phi
    c_full = np.corrcoef(fit_effects(rt)["person"], truth.reindex(fit_effects(rt)["person"].index))[0, 1]
    fx_raw = fit_effects(rt, client_correction=False, shrink=False)
    c_raw = np.corrcoef(fx_raw["person"], truth.reindex(fx_raw["person"].index))[0, 1]
    assert c_full > c_raw
