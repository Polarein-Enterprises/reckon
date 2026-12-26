import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import pandas as pd
from progress import snapshot
from variables import fixed_weight_rows, CATALOGUE
f1=json.load(open('ml/out/f1_results.json')); f2=json.load(open('ml/out/f2_results.json')); d=json.load(open('ml/out/d_results.json'))
fc=json.load(open('ml/out/filter_counts.json')); ce=pd.read_json('ml/out/client_experiment.json')
A=f1['test']['TEST_A (time split, seen workspaces)']; B=f1['test']['TEST_B (time split + held-out workspaces)']; t2=f2['test']
k=['n','MAE_wd','MedAE_wd','within50','pinball50','cov_P10_P90','cov_P85']
M={'F1 LightGBM [A]':{x:A['LightGBM'][x] for x in k},'F1 LightGBM [B]':{x:B['LightGBM'][x] for x in k},
   'F1 AFT [A]':{x:A['AFT'][x] for x in k},'F1 AFT [B]':{x:B['AFT'][x] for x in k},
   'F2 task MC+conformal':{'n':t2['Task-level MC with AFT + conformal']['n'],'MAE_wd':t2['Task-level MC with AFT + conformal']['MAE_P50_wd'],'MedAE_wd':t2['Task-level MC with AFT + conformal']['MedAE_P50_wd'],'within50':t2['Task-level MC with AFT + conformal']['within50'],'cov_P85':t2['Task-level MC with AFT + conformal']['cov_P85']},
   'D learned ratio':{'n':d['test']['learned']['n'],'MAE_wd':d['test']['learned']['MAE_wd']}}
Bs={'ridge [A]':{x:A['baseline: ridge'][x] for x in k},'median by size [A]':{x:A['baseline: median by size'][x] for x in k},
    'ridge [B]':{x:B['baseline: ridge'][x] for x in k},
    'F2 MC x 9/8':{'n':t2['MC x 9/8 (baseline)']['n'],'MAE_wd':t2['MC x 9/8 (baseline)']['MAE_P50_wd'],'MedAE_wd':t2['MC x 9/8 (baseline)']['MedAE_P50_wd'],'within50':t2['MC x 9/8 (baseline)']['within50'],'cov_P85':t2['MC x 9/8 (baseline)']['cov_P85']},
    'D published 5/2':{'n':d['test']['published 5/2']['n'],'MAE_wd':d['test']['published 5/2']['MAE_wd']}}
w=f1['weights']; shp=w['gbm_mean_abs_shap_P50']
var=[dict(name=f'{f}: AFT coef (SHAP {shp[f]:.3f})',group='F1',weight=w['AFT_coef_per_sd_log_time'][f],kind='coef',source='real') for f in sorted(shp,key=lambda f:-shp[f])]
var+=fixed_weight_rows()
var+=[dict(name='D scope ratio learned',group='D',weight=d['ratio_learned_unbounded'],kind='coef',source='real'),
      dict(name='F2 P85 factor task MC',group='F2',weight=f2['conformal_factor_model']['0.85'],kind='factor',source='real')]
var+=[dict(name=n,group=g,weight=None,kind='dropped',source='dropped') for n,g,u,s,why in CATALOGUE if s=='unavailable']
s=dict(stage='FINAL',percent=100,rows_used=fc['kept_tasks'],data_label='mixed',metrics=M,baselines=Bs,variables=var,
 analysis=[f"REAL: Public Jira Dataset v7 (CC BY 4.0), {fc['raw_issues']:,} issues -> {fc['kept_tasks']:,} tasks, {fc['workspaces']} workspaces. Test sets scored once.",
 "F1: LightGBM wins on the time split (CI below 0) but not on held-out workspaces, and its intervals are too wide; AFT is calibrated but loses to ridge. NOTHING SHIPS; ridge is the best simple candidate.",
 f"F2: the product's MC x 9/8 covers only {t2['MC x 9/8 (baseline)']['cov_P85']:.0%} at P85 on real data. Task-level MC + conformal reaches {t2['Task-level MC with AFT + conformal']['cov_P85']:.0%} with the best P50, but worse P85 pinball -> not shipped.",
 f"D: the real scope ratio is {d['ratio_learned_unbounded']:.2f} per story-point level, not 2.5; it fails the Spearman rule, so 5/2 stays.",
 "Client feedback (SYNTHETIC): score = base + 15% x client share x (client-corrected, shrunk CF - mean). Identical internal/client twins with average feedback: gap 0.00 (draft formula 1.48). Max individual move at 15%: 4.9 pts.",
 "Biggest drivers of task time: workspace pace (SHAP 0.68), person pace (0.24), person experience (0.19), project open-issue load (0.15). Person random effect variance 0.025 vs workspace 0.35.",
 "Not run: Mendeley sanity check (Cloudflare challenge), DL-T (skipped by brief). No real Reckon data reachable; no performance accuracy claimed.",
 "Report: ml/reports/REPORT.md. Spec proposal: ml/reports/PROPOSED_MATH_SPEC_client_feedback.md. 11 tests pass (leakage, AFT recovery, fairness)."],
 next_step='Owner review: adopt the client-feedback spec, and act on the MC x 9/8 under-coverage finding.',blockers=['Mendeley sanity set needs a manual download (Cloudflare).'])
print(snapshot(s,'final'))
