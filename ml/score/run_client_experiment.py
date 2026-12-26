"""Client-feedback design experiment (ALL SYNTHETIC). Writes ml/out/client_experiment.json."""
import json, os, sys
import numpy as np, pandas as pd
from scipy.stats import spearmanr
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from client_feedback import blend, fit_effects, ratings_table
from score import base_components
from synth import generate

VARIANTS = {  # name: (client_correction, shrink, blend variant)
    "centered+client+shrink (proposed)": (True, True, "centered"),
    "centered, no client correction": (False, True, "centered"),
    "centered, no shrinkage": (True, False, "centered"),
    "flat weight (ignores client share)": (True, True, "flat"),
    "naive raw CF component (brief draft)": (False, False, "naive"),
}
WEIGHTS = [0, .05, .10, .15, .20, .25]
SEEDS = range(20)

def twin_gap(base, fx, var, W):
    """Mean |score(client person with average feedback) - score(identical internal twin)|."""
    fx2 = dict(fx); fx2["person"] = fx["person"] * 0
    o = blend(base, fx2, W=W, variant=var)
    r = o[o.cf_status == "rated"]
    return float((r.score - r.base).abs().mean())  # twin's score == base (weight 0)

rows = []
for seed in SEEDS:
    w = generate(seed=seed, client_sd=0.8)
    base = base_components(w["tasks"], w["people"])
    truth = w["people"].set_index("person")
    rt = ratings_table(w["tasks"])
    for name, (cc, sh, var) in VARIANTS.items():
        fx = fit_effects(rt, client_correction=cc, shrink=sh)
        pe = fx["person"]
        rec = float(np.corrcoef(pe, truth.phi.reindex(pe.index))[0, 1])
        rmse = float(np.sqrt(np.mean((pe / pe.std() - truth.phi.reindex(pe.index) / truth.phi.reindex(pe.index).std()) ** 2)))
        for W in WEIGHTS:
            o = blend(base, fx, W=W, variant=var).join(truth[["mix", "theta", "phi"]])
            gap = float(o[o.mix == "client"].score.mean() - o[o.mix == "internal"].score.mean())
            basegap = float(o[o.mix == "client"].base.mean() - o[o.mix == "internal"].base.mean())
            rows.append(dict(seed=seed, variant=name, W=W, recovery_corr=rec, recovery_rmse_z=rmse,
                             twin_gap=twin_gap(base, fx, var, W), client_minus_internal=gap - basegap,
                             mean_abs_change=float((o.score - o.base).abs().mean()),
                             max_abs_change=float((o.score - o.base).abs().max()),
                             spearman_theta=float(spearmanr(o.score, o.theta).statistic),
                             spearman_theta_phi=float(spearmanr(o.score, o.theta + np.where(o.cf_weight > 0, o.phi, 0)).statistic)))
df = pd.DataFrame(rows)
summ = df.groupby(["variant", "W"]).mean(numeric_only=True).drop(columns="seed").round(4)
os.makedirs("../out", exist_ok=True)
summ.reset_index().to_json("../out/client_experiment.json", orient="records", indent=1)
pd.set_option("display.width", 250)
print(summ.xs(0.15, level="W"))
print(summ.xs("centered+client+shrink (proposed)", level="variant"))
