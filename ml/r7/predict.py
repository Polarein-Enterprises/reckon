"""Round 7: the duration service. Give it any subset of the 46 variables; get P50/P85 and how much it knew.

    python ml/r7/predict.py '{"prio": 4, "type_bug": 1, "title_len": 7}'

Returns working days in [start, finish] (Mon-Fri, same day = 1), the number of variables it used, a coverage ratio
(used / 46), a confidence band, the variables it ignored (unknown names) and the ones left missing. The interval is
widened for less information: the conformal shift is chosen per availability bucket (>= 30, 15-29, 8-14, <= 7 known
variables), fitted on the masked calibration slice (ml/r7/51_train_eval.py). This is the "normalisation": fewer
variables -> the model routes the missing ones the way it learned in training, and the P85 end moves out so it still
covers about 85% (measured 0.80-0.85 on 2021 Q4, real labels; see ml/r7/REPORT.md).

This is the round 7a model with its finished-only shifts. The refitted one with Kaplan-Meier shifts is in the engine (MATH_SPEC
27.2.5, off by default): packages/metrics/src/learned/masked.json, `partial_duration` in math-ref/learned.py.
"""
from __future__ import annotations

import json
import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.path.join(os.path.dirname(HERE), "out", "r7", "model")
BANDS = ["high", "medium", "low", "very low"]


class DurationModel:
    def __init__(self, model_dir: str = MODEL_DIR):
        import lightgbm as lgb
        meta = json.load(open(os.path.join(model_dir, "masked_meta.json")))
        self.features = meta["features"]
        self.buckets = meta["buckets"]
        self.shifts = {int(b): {float(t): v for t, v in s.items()} for b, s in meta["shifts"].items()}
        self.booster = lgb.Booster(model_file=os.path.join(model_dir, "masked_lgbm.txt"))

    def bucket(self, n: int) -> int:
        for i, (lo, hi) in enumerate(self.buckets):
            if lo <= n <= hi:
                return i
        return len(self.buckets) - 1

    def predict(self, known: dict) -> dict:
        unknown = sorted(k for k in known if k not in self.features)
        x = np.full((1, len(self.features)), np.nan)
        used = []
        for i, f in enumerate(self.features):
            v = known.get(f)
            if v is None or (isinstance(v, float) and math.isnan(v)):
                continue
            x[0, i] = float(v)
            used.append(f)
        c = float(self.booster.predict(x)[0])
        b = self.bucket(len(used))
        sh = self.shifts[b]
        q50, q85 = sorted([c + sh[0.5], c + sh[0.85]])
        return dict(p50=max(1, math.ceil(math.exp(q50) - 1e-9)), p85=max(1, math.ceil(math.exp(q85) - 1e-9)),
                    centre_log=round(c, 4), n_used=len(used), coverage=round(len(used) / len(self.features), 3),
                    confidence=BANDS[b], ignored=unknown, missing=[f for f in self.features if f not in used])


if __name__ == "__main__":
    m = DurationModel()
    print(json.dumps(m.predict(json.loads(sys.argv[1] if len(sys.argv) > 1 else "{}")), indent=1))
