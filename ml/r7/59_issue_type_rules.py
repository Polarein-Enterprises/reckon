"""Round 7d: how often the title rules of ai_fill.py agree with the issue type a Jira team filed (REAL labels).

The rules are the fallback of the app's AI step (apps/web/src/server/ai/start-inputs.ts holds the same patterns). They were
written from another source and are scored here as they stand: nothing is tuned on this. The parquet files of rounds 1-7
hold no titles, so the titles are streamed from the raw Public Jira Dataset (CC BY 4.0) for a random sample of the
training tasks. Titles stay in memory: only counts are written.

Limits: the title is the last one, not the start-day one; the filed type is a team's habit, not a truth; "New Feature"
(type_feature) can never be answered by the rules, so results are also given with it counted as story.

    python ml/r7/59_issue_type_rules.py [--n 40000] -> ml/out/r7/r7d_issue_type_rules.json
"""
import argparse
import json
import os
import re
import sys
from collections import Counter

import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path[:0] = [os.path.join(ROOT, "ml"), os.path.join(ROOT, "ml", "r7")]
import ai_fill as AI  # noqa: E402
from archive_reader import iter_docs  # noqa: E402

KINDS = ["bug", "story", "task", "improvement", "feature", "epic"]
KEY = re.compile(rb"\x02key\x00....([A-Za-z][A-Za-z0-9_]*-\d+)\x00", re.S)


def filed(name):
    """The training one-hot (ml/04_features.py): the first kind the type's name contains, else other."""
    n = (name or "").lower()
    return next((k for k in KINDS if k in n), "other")


def rule(title):
    t = title.strip()
    return next((k for k, rx in AI._RX if rx.search(t)), None)


def scores(c, merge):
    m = (lambda k: "story" if merge and k == "feature" else k)
    d = Counter()
    for (y, p), n in c.items():
        d[m(y), m(p)] += n
    total = sum(d.values())
    said = sum(n for (_, p), n in d.items() if p)
    right = sum(n for (y, p), n in d.items() if y == p)
    ys = Counter()
    ps = Counter()
    for (y, p), n in d.items():
        ys[y] += n
        ps[p] += n
    top = ys.most_common(1)[0]
    return dict(n=total, answered=round(said / total, 4), accuracy_when_answered=round(right / said, 4),
                accuracy_all=round(right / total, 4), majority_class=top[0], majority_accuracy=round(top[1] / total, 4),
                majority_when_answered=round(sum(n for (y, p), n in d.items() if p and y == top[0]) / said, 4),
                per_type={k: dict(filed=ys[k], predicted=ps[k], precision=round(d[k, k] / ps[k], 4) if ps[k] else None,
                                  recall=round(d[k, k] / ys[k], 4) if ys[k] else None) for k in sorted(ys)})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=40000)
    a = ap.parse_args()
    import bson
    t = pd.read_parquet(os.path.join(ROOT, "data", "tasks_r7.parquet"), columns=["repo", "key", "issuetype"])
    t = t.sample(a.n, random_state=7)
    want = {(r.repo, r.key): r.issuetype for r in t.itertuples()}
    keys = {k.encode() for _, k in want}
    c, seen, docs = Counter(), set(), 0
    for ns, raw, prog in iter_docs(os.path.join(ROOT, "data", "raw", "jira.zip")):
        docs += 1
        if docs % 200000 == 0:
            print(docs, round(prog, 3), len(seen), flush=True)
        if not any(m in keys for m in KEY.findall(raw)):
            continue
        d = bson.decode(raw)
        k = (ns, d.get("key"))
        if k not in want or k in seen:
            continue
        seen.add(k)
        c[filed(want[k]), rule((d.get("fields") or {}).get("summary") or "")] += 1
    out = dict(data="REAL: Public Jira Dataset, random sample of the training tasks", asked=len(want), found=len(seen),
               strict=scores(c, False), feature_as_story=scores(c, True),
               confusion=[dict(filed=y, rule=p, n=n) for (y, p), n in sorted(c.items(), key=lambda x: (x[0][0], str(x[0][1])))])
    with open(os.path.join(ROOT, "ml", "out", "r7", "r7d_issue_type_rules.json"), "w") as f:
        json.dump(out, f, indent=1)
    print(json.dumps({k: out[k] for k in ("asked", "found", "strict", "feature_as_story")}, indent=1))


if __name__ == "__main__":
    main()
