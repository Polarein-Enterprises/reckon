import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from progress import snapshot
from variables import fixed_weight_rows
r=json.load(open('ml/out/f1_results.json')); fc=json.load(open('ml/out/filter_counts.json'))
keys=['n','MAE_wd','MedAE_wd','within50','pinball50','cov_P10_P90','cov_P85']
cm=r['calib_metrics_raw']
metrics={k+' (calib, raw)':{kk:cm[k][kk] for kk in keys} for k in ['AFT','LightGBM']}
base={k.replace('baseline: ','')+' (calib)':{kk:cm[k][kk] for kk in keys} for k in cm if k.startswith('baseline')}
gain=r['weights']['gbm_gain_share_P50']; coef=r['weights']['AFT_coef_per_sd_log_time']
var=[]
for f in sorted(coef,key=lambda f:-abs(coef[f])):
    var.append(dict(name=f+' (AFT coef/SD)',group='F1',weight=coef[f],kind='coef',source='real'))
for f in sorted(gain,key=lambda f:-gain[f])[:14]:
    var.append(dict(name=f+' (GBM gain)',group='F1',weight=gain[f],kind='gain',source='real'))
var+=fixed_weight_rows()
s=dict(stage='Extract + features + debug fit (71% of stream)',percent=40,rows_used=fc['kept_tasks'],data_label='mixed',
 metrics=metrics,baselines=base,variables=var,
 analysis=[f"REAL Jira data, DEBUG run on first 2.0M of ~2.8M issues; metrics shown are the CALIBRATION slice (t0 2017-07..2018-01), not test.",
 f"Filters: {fc['raw_issues']:,} raw -> {fc['kept_tasks']:,} tasks ({fc['kept_completed']:,} done, {fc['kept_censored_open']:,} open/censored), {fc['workspaces']} workspaces, {fc['people']:,} people. Biggest drops: cancelled {fc['drop_cancelled']:,}, never started {fc['drop_never_started']:,}, bots {fc['drop_bot_assignee_gt30_per_day']:,}.",
 'Streaming parser reads the 5.8 GB mongodump archive straight from the zip at ~7k issues/s; no mongod, no extra disk.',
 'Leakage test (3,000 issues, features with vs without post-t0 events) passes; expanding pools are strictly-before.',
 'Calib: all models ~29-30 wd MAE (heavy tail: median 9 wd). AFT best on log pinball (0.593 vs ridge 0.606, size-median 0.618).',
 'LightGBM raw P10-P90 under-covers (65%) -> CQR will widen. LightGBM monotone constraint unsupported for quantile objective; dropped.',
 'Mendeley sanity set blocked by a Cloudflare browser challenge (cannot download from a script).',
 'Synthetic-only variables (rubric, AI help, code lines, client) are not in Jira: they feed the score only.'],
 next_step='Finish extraction on the full stream, rebuild features, run the single final test pass.',
 blockers=['Mendeley 249h53865h: Cloudflare challenge on download; sanity check skipped unless a direct file becomes available.'])
print(snapshot(s,'pipeline_debug'))
