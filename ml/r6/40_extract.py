"""Pull the raw Notion query results of 25 Dec 2026 out of this session's transcript into data/notion/v2/ (git-ignored).
Usage: python3 ml/r6_extract_notion.py <transcript.jsonl>.  Writes tasks_v2.json, pbs.json, activity.json."""
import json, os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "data", "notion", "v2"); os.makedirs(OUT, exist_ok=True)
F = ["id","cr","st","ps","pe","ac","ow","pr","rw","rc","ca","ph","ao","le","tw","fd","ua","bn","ev","rv","kp","og","pg"]
def texts(o):
    if isinstance(o, str): yield o
    elif isinstance(o, dict):
        for v in o.values(): yield from texts(v)
    elif isinstance(o, list):
        for v in o: yield from texts(v)
dbs, pbs, act = {}, {}, None
for line in open(sys.argv[1]):
    try: ev = json.loads(line)
    except Exception: continue
    for t in texts(ev):
        if not t.startswith('{"results"'): continue
        try: res = json.loads(t)["results"]
        except Exception: continue
        for r in res:
            if "db" in r and "r" in r and r["db"] != "x":
                rows = []
                for s in r["r"].split(";"):
                    v = s.split("|")
                    if r["db"] == "internal" and len(v) == len(F) + 1: del v[11]  # that query had one spare empty field
                    if len(v) != len(F): continue
                    d = dict(zip(F, v))
                    for k in ("cr","ps","pe","ac","ao","le"):
                        d[k] = ("20" + d[k]) if d[k] else None
                    rows.append(d)
                print(r["db"], r["n"], len(rows), len(r["r"].split(";")))
                if len(rows) >= len(dbs.get(r["db"], [])): dbs[r["db"]] = rows
            elif "r" in r and "n" in r and "db" not in r:
                rows = [dict(zip(["id","lo","hi","nd","sts"], s.split("|"))) for s in r["r"].split(";")]
                for d in rows: d["lo"], d["hi"] = "20"+d["lo"], "20"+d["hi"]
                act = rows
            elif "md" in r and "ds" in r and "id" in r:
                pbs[r["id"]] = dict(id=r["id"], cr=r["cr"], st=r["st"], ds=r["ds"][:10] if r["ds"] else None, md=r["md"], tw=r["tw"], cl=r.get("cl"))
json.dump(dbs, open(os.path.join(OUT, "tasks_v2.json"), "w"))
json.dump(list(pbs.values()), open(os.path.join(OUT, "pbs.json"), "w"))
json.dump(act, open(os.path.join(OUT, "activity.json"), "w"))
print({k: len(v) for k, v in dbs.items()}, "pbs", len(pbs), "activity", len(act or []))
