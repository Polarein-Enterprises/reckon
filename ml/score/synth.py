"""SYNTHETIC people/tasks/client ratings with a known truth, for testing the score and client-feedback maths.

Nothing here is real data. Every table produced carries data_label = "synthetic".
Truth: each person has a latent skill theta (also drives speed and quality) and a latent client-facing quality phi
(correlated with theta). Clients have a strictness offset. Ratings r = clip(round(3 + 0.9 phi + client + noise), 1, 5).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

LEVELS = ["junior", "mid", "senior", "lead"]
SIZES = np.array(["XS", "S", "M", "L", "XL"])
CATS = ["core", "tests", "sql", "markup", "css", "config", "docs", "generated"]
DATA_LABEL = "synthetic"


def generate(n_people=120, n_clients=12, n_internal=6, n_client_projects=24, days=112, seed=7,
             client_sd=0.6, rating_noise=0.7, p_rated=0.7):
    rng = np.random.default_rng(seed)
    people = pd.DataFrame({
        "person": [f"p{i:03d}" for i in range(n_people)],
        "level": rng.choice(LEVELS, n_people, p=[.3, .35, .25, .1]),
        "team": rng.choice([f"t{i}" for i in range(8)], n_people),
        "theta": rng.normal(0, 1, n_people),
    })
    people["phi"] = 0.6 * people.theta + 0.8 * rng.normal(0, 1, n_people)
    # who works where: 30% internal only, 30% client only, 40% mixed
    kind = rng.choice(["internal", "client", "mixed"], n_people, p=[.3, .3, .4])
    people["mix"] = kind
    clients = pd.DataFrame({"client_id": [f"c{i:02d}" for i in range(n_clients)],
                            "strictness": rng.normal(0, client_sd, n_clients)})
    projects = pd.DataFrame({
        "project": [f"P{i:02d}" for i in range(n_internal + n_client_projects)],
        "project_kind": ["internal"] * n_internal + ["client"] * n_client_projects,
        "client_id": [None] * n_internal + list(rng.choice(clients.client_id, n_client_projects)),
    })
    avail = np.clip(days * 5 / 7 - rng.poisson(3, n_people), 20, None)  # working days minus leave
    people["available_days"] = avail.astype(int)
    lvl_speed = {"junior": .8, "mid": 1.0, "senior": 1.15, "lead": 1.2}

    rows = []
    tid = 0
    for _, p in people.iterrows():
        n_tasks = max(3, int(rng.poisson(14 * lvl_speed[p.level] * np.exp(0.25 * p.theta)) * p.available_days / 80))
        if p.mix == "internal":
            pool = projects[projects.project_kind == "internal"]
        elif p.mix == "client":
            pool = projects[projects.project_kind == "client"]
        else:
            pool = projects
        mine = pool.sample(min(3, len(pool)), random_state=int(rng.integers(1e9)))
        for _ in range(n_tasks):
            pr = mine.iloc[rng.integers(len(mine))]
            s = int(rng.choice(5, p=[.15, .3, .3, .18, .07]))
            f = {k: int(rng.integers(1, 6)) for k in ["novelty", "skill_gap", "iteration", "coordination", "risk"]}
            ai = rng.choice(["none", "partial", "heavy"], p=[.6, .3, .1])
            code = rng.random() < .75
            base_lines = 40 * 2.5 ** s * np.exp(rng.normal(0, .5))
            mix = rng.dirichlet(np.ones(len(CATS)))
            lines = {c: base_lines * m * 3 for c, m in zip(CATS, mix)} if code else {c: 0.0 for c in CATS}
            q_lat = 0.4 * p.theta
            reviews = int(rng.poisson(np.exp(.3 - .3 * q_lat))) + (1 if code else 0)
            reopens = int(rng.poisson(.15 * np.exp(-.6 * q_lat)))
            bugs = int(rng.poisson(.2 * np.exp(-.5 * q_lat)))
            tests = int(code and rng.random() < 1 / (1 + np.exp(-(q_lat))))
            est = 0.5 * 2.2 ** s
            actual = est * np.exp(rng.normal(-0.15 * p.theta, .45))
            done_day = int(rng.integers(0, days))
            due_slack = rng.normal(1.0, .4)
            on_time = actual <= est * max(due_slack, .3) * 1.4
            rated = pr.project_kind == "client" and rng.random() < p_rated
            r = None
            if rated:
                strict = float(clients.set_index("client_id").strictness[pr.client_id])
                r = int(np.clip(np.round(3 + .9 * p.phi + strict + rng.normal(0, rating_noise)), 1, 5))
            rows.append(dict(task=f"T{tid:05d}", person=p.person, project=pr.project, project_kind=pr.project_kind,
                             client_id=pr.client_id, size_s=s, ai=ai, **f, code=code,
                             **{f"lines_{c}": v for c, v in lines.items()}, review_rounds=reviews, reopens=reopens,
                             linked_bugs=bugs, tests_added=tests, est_days=est, actual_days=actual,
                             done_day=done_day, on_time=bool(on_time), share=1.0, rating=r,
                             helped_others=int(rng.poisson(max(.1, .4 + .15 * p.theta)))))
            tid += 1
    tasks = pd.DataFrame(rows)
    return dict(people=people, clients=clients, projects=projects, tasks=tasks, data_label=DATA_LABEL)
