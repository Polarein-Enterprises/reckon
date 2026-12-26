"""Runs inside the separate AutoGluon venv (autogluon.tabular 1.6.x, Apache-2.0).
fit:     ag_worker.py fit <dir> <time_limit>   reads <dir>/fit.parquet, <dir>/inner.parquet (columns: features + y)
predict: ag_worker.py predict <dir> <in.parquet> <out.parquet>
"""
import json
import sys

import pandas as pd
from autogluon.tabular import TabularPredictor

cmd, d = sys.argv[1], sys.argv[2]
if cmd == "fit":
    fit = pd.read_parquet(f"{d}/fit.parquet")
    inner = pd.read_parquet(f"{d}/inner.parquet")
    p = TabularPredictor(label="y", problem_type="regression", eval_metric="mean_absolute_error", path=f"{d}/model",
                         verbosity=1)
    p.fit(fit, tuning_data=inner, time_limit=int(sys.argv[3]), presets="medium_quality", num_cpus=4,
          use_bag_holdout=False)
    lb = p.leaderboard(silent=True)
    json.dump(dict(leaderboard=lb[["model", "score_val", "fit_time"]].to_dict("records"), best=p.model_best),
              open(f"{d}/fit_info.json", "w"), default=float)
else:
    p = TabularPredictor.load(f"{d}/model")
    x = pd.read_parquet(sys.argv[3])
    pd.DataFrame({"pred": p.predict(x).to_numpy()}).to_parquet(sys.argv[4])
