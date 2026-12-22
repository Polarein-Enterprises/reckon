import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import pandas as pd
from progress import snapshot
from variables import catalogue_rows, fixed_weight_rows
d=pd.read_json(os.path.join(os.path.dirname(__file__),'..','out','client_experiment.json'))
m={}
for _,r in d[d.W==0.15].iterrows():
    m[r.variant]={'twin_gap_pts':r.twin_gap,'client-internal':r.client_minus_internal,'recovery_r':r.recovery_corr,'mean_|chg|':r.mean_abs_change,'max_|chg|':r.max_abs_change}
p=d[d.variant.str.startswith('centered+')]
sens={f'proposed, W={int(round(r.W*100))}%':{'client-internal':r.client_minus_internal,'mean_|chg|':r.mean_abs_change,'max_|chg|':r.max_abs_change,'spearman_theta':r.spearman_theta} for _,r in p.iterrows()}
naive=m.pop('naive raw CF component (brief draft)')
s=dict(stage='Score + client feedback (synthetic)',percent=18,rows_used=None,data_label='synthetic',
metrics={**m,**sens},baselines={'naive raw CF (brief draft)':naive},
variables=fixed_weight_rows()+catalogue_rows(),
analysis=['ALL NUMBERS ON THIS PAGE ARE SYNTHETIC (20 seeds x 120 people). No real performance labels exist; no accuracy claimed.',
'Brief draft (CF=(r-1)x25 used directly as a 0-100 component) is UNFAIR: identical internal vs client twin with average feedback differ by 1.48 pts at 15% (= w x |base - mean CF|).',
'Fix (proposed): feedback enters as a deviation, score = base + w x (CF_adj - mean). Average feedback -> exactly the internal twin score (gap 0.00).',
'Client strictness correction raises recovery of true person feedback quality r 0.80 -> 0.93; EB shrinkage cuts RMSE 0.42 -> 0.39.',
'w = 15% x rated-client-unit share. Internal-only: weight 0 (N/A). Client work not yet rated: weight 0 (missing), never 0 or 5.',
'Sensitivity: each +5% of W moves the client-vs-internal mean gap by -0.08 pts and the max individual move by ~1.6 pts. 15% max move 4.9 pts.',
'Data download at ~2 MB/s; 7 pytest fairness tests pass.'],
next_step='Inspect zip layout when download completes; stream-extract issues + changelog to parquet.',blockers=[])
print(snapshot(s,'score_client_feedback'))
