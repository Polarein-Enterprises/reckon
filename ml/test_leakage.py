"""ML_PLAN 3.4.7: a feature built at t0 must not change when every event after t0 is removed."""
import importlib.util, json, os, sys
import numpy as np, pandas as pd, pytest
HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("feat", os.path.join(HERE, "04_features.py"))
feat = importlib.util.module_from_spec(spec); spec.loader.exec_module(feat)
T0_KEYS = ["t0", "assignee", "points", "est_s", "due", "prio", "n_deps", "blocked", "n_comments_t0"]


def _truncate(r, t0):
    r = r.copy()
    for col, now in [("points_events", "points_now"), ("est_events", "est_now"), ("due_events", "due_now"),
                     ("priority_events", "priority_now")]:
        ev = json.loads(r[col])
        val = feat.replay(ev, pd.Timestamp(t0), r[now])
        r[col] = json.dumps([e for e in ev if e[0] <= t0])
        r[now] = val
    ae = json.loads(r["assignee_events"])
    r["assignee_now"] = feat.replay(ae, pd.Timestamp(t0), r["assignee_now"])
    r["assignee_events"] = json.dumps([e for e in ae if e[0] <= t0])
    for col in ["link_events", "status_events"]:
        r[col] = json.dumps([e for e in json.loads(r[col]) if e[0] <= t0])
    r["comment_times"] = json.dumps([c for c in json.loads(r["comment_times"]) if c <= t0])
    return r


@pytest.mark.skipif(not os.path.isdir("data/issues"), reason="needs extracted data")
def test_t0_features_ignore_future():
    df = pd.read_parquet("data/issues").sample(3000, random_state=0)
    smap = feat.status_maps(df)
    checked = 0
    for _, r in df.iterrows():
        full = feat.per_issue(r, smap)
        if full["t0"] is None:
            continue
        cut = feat.per_issue(_truncate(r, full["t0"]), smap)
        for k in T0_KEYS:
            a, b = full[k], cut[k]
            if isinstance(a, float) and np.isnan(a):
                assert isinstance(b, float) and np.isnan(b), (k, a, b)
            else:
                assert a == b, (r["key"], k, a, b)
        checked += 1
    assert checked > 50


def test_expanding_lookup_is_strictly_before():
    k = np.array(["a", "a", "a", "b"])
    t = pd.to_datetime(["2020-01-01", "2020-01-02", "2020-01-03", "2020-01-01"]).values
    n, s = feat.expanding_lookup(k, t, np.array([1., 2., 3., 9.]), np.array(["a", "a", "b"]),
                                 pd.to_datetime(["2020-01-02", "2020-01-04", "2020-01-01"]).values)
    assert list(n) == [1, 3, 0] and list(s) == [1, 6, 0]
