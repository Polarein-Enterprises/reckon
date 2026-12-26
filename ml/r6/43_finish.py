"""Round 6, step 3: project finish-date replay on every Notion task table, with the inferred starts (REAL data).
Same method as 31_notion.py part B: on every 3rd completion day of a table with >= 15 completions, the tasks finished
later are the remaining work; Monte Carlo x 9/8 ("factor") vs the learned correction ("learned", the default)."""
import importlib.util, json, os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "math-ref"))
spec = importlib.util.spec_from_file_location("e42", os.path.join(ROOT, "ml", "r6", "42_train_eval.py"))
e42 = importlib.util.module_from_spec(spec); spec.loader.exec_module(e42)
proj = e42.load()
e42.n31.tasks_of = lambda rows: rows
rows = e42.n31.replay_finish(proj)
res = dict(label="REAL Notion data, 10 task tables, inferred starts", all=e42.n31.summarise_finish(rows),
           excl_pbs=e42.n31.summarise_finish([r for r in rows if r["project"] != "pbs"]),
           tables_replayed=len({r["project"] for r in rows}))
json.dump(res, open(os.path.join(ROOT, "ml", "out", "r6", "r6_finish.json"), "w"), indent=1)
print(json.dumps(res, indent=1))
