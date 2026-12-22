import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from progress import snapshot
from variables import fixed_weight_rows
f2=json.load(open('ml/out/f2_results.json')); d=json.load(open('ml/out/d_results.json')); fc=json.load(open('ml/out/filter_counts.json'))
k=['n','MAE_P50_wd','MedAE_P50_wd','within50','pinball85','cov_P85','cov_P95']
M={'F2 task-level MC + conformal':{x:f2['test']['Task-level MC with AFT + conformal'][x] for x in k},
   'F2 task-level MC (raw)':{x:f2['test']['Task-level MC with AFT (raw)'][x] for x in k},
   'D learned scope ratio (bounded 2.0)':{'n':d['test']['learned']['n'],'MAE_P50_wd':d['test']['learned']['MAE_wd'],'MAE_log':d['test']['learned']['MAE_log'],'spearman':d['test']['learned']['spearman']}}
B={'F2 MC x 9/8 (product)':{x:f2['test']['MC x 9/8 (baseline)'][x] for x in k},
   'F2 MC x fitted factor':{x:f2['test']['MC x fitted factor (baseline b)'][x] for x in k},
   'D published 5/2':{'n':d['test']['published 5/2']['n'],'MAE_P50_wd':d['test']['published 5/2']['MAE_wd'],'MAE_log':d['test']['published 5/2']['MAE_log'],'spearman':d['test']['published 5/2']['spearman']},
   'D no size':{'n':d['test']['no size (b=0)']['n'],'MAE_P50_wd':d['test']['no size (b=0)']['MAE_wd'],'MAE_log':d['test']['no size (b=0)']['MAE_log']}}
var=[dict(name=f'F2 conformal factor P{int(float(q)*100)} (task MC)',group='F2',weight=v,kind='factor',source='real') for q,v in f2['conformal_factor_model'].items()]
var+=[dict(name=f'F2 conformal factor P{int(float(q)*100)} (thr MC)',group='F2',weight=v,kind='factor',source='real') for q,v in f2['conformal_factor_throughput'].items()]
var+=[dict(name='F2 MC runs',group='F2',weight=10000,kind='fixed',source='n/a'),
      dict(name='D scope ratio learned (unbounded)',group='D',weight=d['ratio_learned_unbounded'],kind='coef',source='real'),
      dict(name='D scope ratio bounded/snapped',group='D',weight=d['ratio_bounded'],kind='coef',source='real'),
      dict(name='D scope ratio published',group='D',weight=2.5,kind='fixed',source='n/a')]
r=json.load(open('ml/out/f1_results.json'))
coef=r['weights']['AFT_coef_per_sd_log_time']
var+=[dict(name=f'{f} (F1 AFT coef/SD, used in F2)',group='F1',weight=coef[f],kind='coef',source='real') for f in sorted(coef,key=lambda f:-abs(coef[f]))[:12]]
var+=fixed_weight_rows()
t=f2['test']
s=dict(stage='F2 finish date (10k-run MC) + D difficulty (REAL)',percent=78,rows_used=fc['kept_tasks'],data_label='mixed',metrics=M,baselines=B,variables=var,
 analysis=[f"F2: {t['MC x 9/8 (baseline)']['n']} test forecast origins over {t['MC x 9/8 (baseline)']['versions']} fix versions (2019), 10,000 runs each; calibration on {f2['n_calib']} earlier origins.",
 f"KEY FINDING: the product's MC x 9/8 covers only {t['MC x 9/8 (baseline)']['cov_P85']:.0%} at P85 on real Jira (nominal 85%). The 9/8 factor was fitted on synthetic data.",
 f"Task-level MC (AFT durations for started work + throughput for unstarted) + conformal: P85 coverage {t['Task-level MC with AFT + conformal']['cov_P85']:.0%} (in the 82-90% band), best P50 MAE {t['Task-level MC with AFT + conformal']['MAE_P50_wd']:.0f} wd vs {t['MC x 9/8 (baseline)']['MAE_P50_wd']:.0f}.",
 f"But its P85 pinball is worse ({t['Task-level MC with AFT + conformal']['pinball85']:.1f} vs {t['MC x 9/8 (baseline)']['pinball85']:.1f}): honest coverage costs very wide intervals (mean P85 {t['Task-level MC with AFT + conformal']['mean_P85_wd']:.0f} wd). Not shipped.",
 f"Re-fitting the throughput factor (P85 x{f2['conformal_factor_throughput']['0.85']:.2f}) gives {t['MC x fitted factor (baseline b)']['cov_P85']:.0%} coverage: the per-workspace factor (MATH_SPEC 7.6) is what fixes coverage.",
 f"D: within a person, one story-point scope level multiplies cycle time by {d['ratio_learned_unbounded']:.2f} (published 2.5; bound floor 2.0). Learned cuts log-MAE {1-d['test']['learned']['MAE_log']/d['test']['published 5/2']['MAE_log']:.1%} but Spearman drops {d['test']['published 5/2']['spearman']-d['test']['learned']['spearman']:.3f} (>0.01) -> not shipped; 5/2 stays.",
 f"D sample is small: {d['n_train']:,} train tasks from {d['people']} people with points + >=5 solo tasks.",
 "Example burn-up (actual vs P50/P85/P95 of all three methods) committed at ml/reports/f2_example_burnup.png."],
 next_step='Write REPORT.md, DECISIONS/MODEL_CARD updates, proposed MATH_SPEC client-feedback section, final snapshot, PR.',blockers=['Mendeley sanity set: Cloudflare challenge.'])
print(snapshot(s,'f2_finish_and_D'))
