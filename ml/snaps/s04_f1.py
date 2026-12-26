import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from progress import snapshot
from variables import fixed_weight_rows, CATALOGUE
r=json.load(open('ml/out/f1_results.json')); fc=json.load(open('ml/out/filter_counts.json'))
keys=['n','MAE_wd','MedAE_wd','within50','pinball50','cov_P10_P90','cov_P85']
metrics,base={},{}
for tn,short in [('TEST_A (time split, seen workspaces)','A'),('TEST_B (time split + held-out workspaces)','B')]:
    v=r['test'][tn]
    for m in ['AFT','LightGBM']: metrics[f'{m} [test {short}]']={k:v[m][k] for k in keys}
    for b in ['baseline: median by size','baseline: ridge']: base[f"{b.replace('baseline: ','')} [test {short}]"]={k:v[b][k] for k in keys}
gain=r['weights']['gbm_gain_share_P50']; shp=r['weights'].get('gbm_mean_abs_shap_P50') or {}; coef=r['weights']['AFT_coef_per_sd_log_time']
var=[]
for f in sorted(coef,key=lambda f:-abs(coef[f])):
    var.append(dict(name=f'{f}: AFT coef | SHAP',group='F1',weight=coef[f],kind=f"shap {shp.get(f,0):.3f}",source='real'))
vp=r['weights']['AFT_variance_parts']
var+=[dict(name=f'AFT var: {k}',group='F1',weight=v,kind='var',source='real') for k,v in vp.items()]
var+=fixed_weight_rows()
var+=[dict(name=n,group=g,weight=None,kind='dropped',source='dropped') for n,g,u,s,why in CATALOGUE if s=='unavailable']
A=r['test']['TEST_A (time split, seen workspaces)']; B=r['test']['TEST_B (time split + held-out workspaces)']
ci=lambda x:f"[{x[0]:.2f}, {x[1]:.2f}]"
s=dict(stage='F1 task duration: final held-out test (REAL)',percent=62,rows_used=fc['kept_tasks'],data_label='mixed',
 metrics=metrics,baselines=base,variables=var,
 analysis=[f"REAL Public Jira data: {fc['raw_issues']:,} issues -> {fc['kept_tasks']:,} tasks, {fc['workspaces']} workspaces, {fc['people']:,} people, {fc['repos']} repos. Test touched once (sha256 {r['test_ids_sha256'][:12]}).",
 f"Test A (2019, seen workspaces, n={A['AFT']['n']:,}): LightGBM MAE {A['LightGBM']['MAE_wd']:.2f} wd vs ridge {A['baseline: ridge']['MAE_wd']:.2f}, size-median {A['baseline: median by size']['MAE_wd']:.2f}; diff 90% CI {ci(A['LightGBM']['MAE_diff_vs_best_baseline_90CI'])} (wins).",
 f"Test B (held-out workspaces, n={B['AFT']['n']:,}): LightGBM {B['LightGBM']['MAE_wd']:.2f} vs ridge {B['baseline: ridge']['MAE_wd']:.2f}; CI {ci(B['LightGBM']['MAE_diff_vs_best_baseline_90CI'])} crosses 0 -> no proven win.",
 f"AFT: MAE {A['AFT']['MAE_wd']:.2f}/{B['AFT']['MAE_wd']:.2f} -- beats size-median but not ridge. Best calib log-pinball, but the person effect variance is tiny (0.025 vs team 0.35, residual 2.79): who does a task explains little; the project explains more.",
 f"Coverage after CQR: AFT P10-P90 {A['AFT']['cov_P10_P90']:.2f}/{B['AFT']['cov_P10_P90']:.2f} (nominal 0.80, OK); LightGBM {A['LightGBM']['cov_P10_P90']:.2f}/{B['LightGBM']['cov_P10_P90']:.2f} (too wide).",
 "SHIP DECISION: neither learned model passes every rule (beat both baselines on BOTH tests, CI<0, coverage +-5 pts). Nothing ships; the product keeps its size-median method, and ridge is the strongest simple candidate.",
 "Ablation (calib): removing people features hurts LightGBM most (log-pinball 0.633 -> 0.718); for AFT, task and people matter, time features slightly hurt.",
 "Errors are dominated by a heavy tail: median absolute error is ~5-6 wd while MAE is 22-26 wd; JFrog and Jira repos have the worst error."],
 next_step='F2 finish date: 10,000-run Monte Carlo per fix version (AFT task durations + throughput) vs MC x 9/8, then REPORT.md.',blockers=['Mendeley sanity set: Cloudflare challenge blocks scripted download.'])
print(snapshot(s,'f1_final_test'))
