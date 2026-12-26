"""Catalogue of every variable named in the brief, where it comes from and how it is used.

use: "forecast" = known at t0, may enter F1/F2; "score" = known only after the fact, feeds the score only.
source: "jira" (real, Public Jira Dataset), "jira-proxy" (real, approximated), "synthetic" (not in any public
dataset; generated and labelled synthetic), "unavailable" (dropped, reason given).
"""

CATALOGUE = [
    # --- task ---
    ("issue_type", "task", "forecast", "jira", "fields.issuetype.name, top 8 + other"),
    ("priority", "task", "forecast", "jira", "fields.priority.name at t0 (changelog replay)"),
    ("n_labels", "task", "forecast", "jira", "count of labels at creation"),
    ("component", "task", "forecast", "jira", "has component / top components"),
    ("title_len", "task", "forecast", "jira", "title length in words"),
    ("desc_len", "task", "forecast", "jira", "log(1 + description length)"),
    ("has_acceptance", "task", "forecast", "jira-proxy", "description mentions acceptance criteria / 'should' lists"),
    ("size_points", "task", "forecast", "jira", "story points at t0 (per-repository field)"),
    ("size_class", "task", "forecast", "jira-proxy", "XS-XL from points"),
    ("novelty", "task", "both", "synthetic", "rubric factor; no public dataset has it"),
    ("skill_gap", "task", "both", "synthetic", "rubric factor; no public dataset has it"),
    ("iteration", "task", "both", "synthetic", "rubric factor; no public dataset has it"),
    ("coordination", "task", "both", "synthetic", "rubric factor; no public dataset has it"),
    ("risk", "task", "both", "synthetic", "rubric factor; no public dataset has it"),
    ("ai_help", "task", "both", "synthetic", "AI-help level; not recorded in public data"),
    ("n_dependencies", "task", "forecast", "jira", "issue links of type Blocks/Depends at t0"),
    ("blocked_flag", "task", "forecast", "jira-proxy", "linked as blocked by an open issue at t0"),
    ("lead_estimate", "task", "forecast", "jira", "timeoriginalestimate (h) at t0"),
    # --- people ---
    ("n_assignees_share", "people", "score", "unavailable", "Jira has one assignee; share % = 1"),
    ("has_reviewer", "people", "forecast", "jira-proxy", "a review status exists in the workflow"),
    ("team", "people", "forecast", "jira", "Jira project = team (random effect)"),
    ("level", "people", "score", "synthetic", "seniority not in public data"),
    ("availability_leave", "people", "score", "synthetic", "leave not in public data"),
    ("assignee_wip", "people", "forecast", "jira", "assignee's open started issues at t0"),
    ("person_pace", "people", "forecast", "jira", "shrunk mean of past log residuals (random effect)"),
    ("team_pace", "people", "forecast", "jira", "project median log cycle of completions before t0"),
    # --- time ---
    ("wait_time", "time", "forecast", "jira", "created -> start, working days"),
    ("assign_lag", "time", "forecast", "jira", "created -> first assignee, working days"),
    ("has_due", "time", "forecast", "jira", "due date present at t0"),
    ("due_slack", "time", "forecast", "jira", "working days from t0 to due"),
    ("project_planned_end", "time", "forecast", "jira-proxy", "fix version releaseDate"),
    ("cycle_time", "time", "target", "jira", "TARGET: start -> done, working days"),
    ("throughput_regime", "time", "forecast", "jira", "done last 10 wd vs 30 wd before"),
    ("scope_added_week", "time", "forecast", "jira", "issues created in project, last 20 wd / 4"),
    ("spi_t", "time", "forecast", "jira-proxy", "earned schedule on fix version, F2 only"),
    ("project_open", "time", "forecast", "jira", "log(1 + open issues in project)"),
    ("project_age", "time", "forecast", "jira", "log(1 + project age in wd)"),
    # --- code ---
    ("commits_prs", "code", "score", "unavailable", "Jira dump has no linked VCS data"),
    ("weighted_lines", "code", "score", "synthetic", "Lw with path weights core1/tests.8/sql.8/markup.4/css.3/config.2/docs.2/gen0"),
    ("files_touched", "code", "score", "unavailable", "no VCS data"),
    ("churn", "code", "score", "unavailable", "no VCS data"),
    ("complexity_change", "code", "score", "unavailable", "no VCS data"),
    ("review_rounds", "code", "score", "jira", "review -> non-done status bounces (post-hoc)"),
    ("reopens", "code", "score", "jira", "done -> not done (post-hoc)"),
    ("linked_bugs", "code", "score", "jira", "Bug issues linked after done (post-hoc)"),
    ("tests_added", "code", "score", "synthetic", "no VCS data"),
    ("ci_pass_rate", "code", "score", "unavailable", "no CI data"),
    # --- client ---
    ("client_feedback", "client", "score", "synthetic", "no public dataset has client ratings"),
    ("project_kind", "client", "score", "synthetic", "client vs internal"),
    ("client_id", "client", "score", "synthetic", "client random effect"),
]

LINE_WEIGHTS = {"core": 1.0, "tests": 0.8, "sql": 0.8, "markup": 0.4, "css": 0.3, "config": 0.2, "docs": 0.2,
                "lock": 0.0, "generated": 0.0, "vendored": 0.0}

# Fixed score weights (MATH_SPEC §11 base, owner decision 22 Dec) and the D multipliers of the brief.
SCORE_WEIGHTS = {"delivery": 40, "reliability": 25, "estimate_accuracy": 10, "quality": 15, "collaboration": 10}
SCORE_WEIGHTS_BRIEF = {"delivery": 45, "reliability": 20, "quality": 15, "estimate_accuracy": 10, "collaboration": 10}
D_MULT = {"scope_base": 2.5, "novelty": 1.2, "skill_gap": 1.2, "iteration": 1.25, "coordination": 1.1, "risk": 1.1,
          "ai_none": 1.0, "ai_partial": 0.75, "ai_heavy": 0.5}
CLIENT_WEIGHT_BASE = 15  # percent, times the person's client-unit share


def fixed_weight_rows():
    rows = [dict(name=f"score:{k}", group="score", weight=float(v), kind="fixed", source="n/a") for k, v in SCORE_WEIGHTS.items()]
    rows.append(dict(name="score:client_fb (x client share)", group="score", weight=float(CLIENT_WEIGHT_BASE), kind="fixed", source="synthetic"))
    rows += [dict(name=f"D:{k}", group="D", weight=v, kind="fixed", source="n/a") for k, v in D_MULT.items()]
    return rows


def catalogue_rows(weights: dict | None = None, kind: str = "-"):
    weights = weights or {}
    out = []
    for name, group, use, source, _ in CATALOGUE:
        w = weights.get(name)
        out.append(dict(name=f"{name} [{use}]", group=group, weight=w, kind=kind if w is not None else "-",
                        source={"jira": "real", "jira-proxy": "real", "synthetic": "synthetic", "unavailable": "dropped"}[source]))
    return out
