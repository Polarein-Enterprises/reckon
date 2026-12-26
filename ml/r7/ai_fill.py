"""Round 7: the AI step between messy sources and the model ("AI fill").

In production an LLM reads a task from any source (Notion, Jira, Slack, a PRD line) and returns the JSON below; the
model (ml/r7/predict.py) takes whatever subset it gets. A field the source cannot support is left out (null), never
guessed: the model was trained to work with fields missing (ml/r7/51_train_eval.py), so an honest gap costs little
and a guess can cost a lot.

For this round Claude played that LLM. Claude read every Polarein Notion task title (read-only queries, raw titles in
gitignored data/notion/v2/titles.json) and wrote down its reading as the rules in `classify` below, so the same
reading can be re-run and checked. Phrases found in only one or two titles were taken out on 26 Dec 2026: they quoted
a task rather than described a kind of work. start-inputs.test.ts checks this wherever the titles are present. The production prompt is PROMPT.

Units are the units of the training data (Public Jira Dataset), listed in SCHEMA.
"""
from __future__ import annotations

import math
import re

# name: (unit / meaning, how an AI or the app fills it). 46 fields, the model's full input.
SCHEMA = {
    "log_points": ("ln(1 + story points)", "source field only, never guessed"),
    "has_points": ("1 if the team gave points, else 0", "source field; null if the tool has no points at all"),
    "prio": ("1 lowest .. 5 blocker (Jira scale)", "map the tool's priority: P0->5, P1->4, P2->3, P3->2; none->null"),
    "n_labels": ("count of labels/tags", "source field"),
    "n_components": ("count of components/modules", "source field"),
    "log_est_h": ("ln(1 + estimate hours)", "source field only"),
    "has_est": ("1 if an hours estimate exists", "source field; null if the tool has none"),
    "n_deps": ("count of 'blocks'/'depends on' links", "source field or explicit dependency text"),
    "blocked": ("1 if blocked at start (trained on 'is blocked by' links)", "status or a blocker note present on the start day"),
    "type_bug": ("issue type one-hot", "AI: from the title/description"),
    "type_story": ("issue type one-hot", "AI: new user-facing capability"),
    "type_task": ("issue type one-hot", "AI: research, writing, design, ops, review"),
    "type_improvement": ("issue type one-hot", "AI: change/refine something that exists"),
    "type_feature": ("issue type one-hot", "AI: Jira 'New Feature' if the tool uses it"),
    "type_epic": ("issue type one-hot", "AI: a container of many tasks"),
    "type_other": ("issue type one-hot", "AI: none of the above"),
    "title_len": ("title length in WORDS", "count"),
    "log_desc_len": ("ln(1 + description characters)", "count; 0 if empty, null if the tool has no description"),
    "has_acceptance": ("1 if acceptance criteria / UAT written before start (trained on ACCEPT in ml/02_extract.py)",
                       "the ACCEPT pattern on the description, or a filled UAT field"),
    "n_comments_t0": ("comments before the start day", "source field"),
    "log_wip": ("ln(1 + assignee's open tasks on the start day)", "app: from task history"),
    "person_pace": ("assignee's shrunk mean ln(days) minus team pace", "app: from task history"),
    "person_n": ("ln(1 + assignee's finished tasks)", "app"),
    "team_pace": ("project's shrunk mean ln(days) (prior ln 5)", "app"),
    "has_reviewer": ("1 if the project's workflow uses a review status (the training definition)", "app: from task history"),
    "assignee_is_reporter": ("1 if the assignee wrote the task", "source field"),
    "log_wait": ("ln(1 + working days created -> start)", "app"),
    "log_assign_lag": ("ln(1 + working days created -> first assignee)", "app, if assignment history exists"),
    "has_due": ("1 if a due date was set before start", "source field"),
    "due_slack": ("working days start -> due (0 if none)", "app"),
    "thr_regime": ("ln(project finishes last 10 wd / per-10-wd rate of the 30 before)", "app"),
    "scope_week": ("ln(1 + tasks created per week, last 4 weeks)", "app"),
    "log_open": ("ln(1 + project's open tasks)", "app"),
    "log_age": ("ln(1 + working days since the project's first task)", "app"),
    "dow": ("start weekday, 0 = Monday", "app"),
    "person_type_pace": ("assignee's pace on this type minus team pace on it", "app, needs type"),
    "team_type_pace": ("team pace on this type minus team pace", "app, needs type"),
    "team_prio_pace": ("team pace at this priority minus team pace", "app, needs prio"),
    "person_recent_pace": ("assignee's last-60-days pace minus team pace", "app"),
    "person_tenure": ("ln(1 + working days since the assignee's first task here)", "app"),
    "person_idle": ("ln(1 + working days since the assignee's last finish)", "app; null before the first"),
    "team_people": ("ln(1 + people seen in the project)", "app"),
    "ws_wip": ("ln(1 + project's tasks in progress)", "app"),
    "has_fixversion": ("1 if a release/version was set before start", "source field"),
    "month_sin": ("sin(2 pi month / 12) of the start", "app"),
    "month_cos": ("cos(2 pi month / 12) of the start", "app"),
}

# The app (apps/web/src/server/ai/start-inputs.ts) asks its model for issue_type only, with these definitions, and reads the
# other fields in code. A test there fails when the names, definitions or rules below change on one side only.
PROMPT = """You turn one task from a work tool into the JSON fields below, for a duration model.
Return only fields the task supports. Leave a field out when the source does not say it; do not guess numbers.
issue_type: one of bug | story | improvement | task | epic | other
  bug = something broken or wrong is fixed; story = a new capability for users; improvement = an existing thing is
  changed, refined, redesigned, upgraded; task = research, planning, writing, design assets, content, testing,
  review, deployment, meetings, sending or posting; epic = a container of many tasks or a whole phase.
priority: the tool's priority mapped to 1..5 (P0 = 5, P1 = 4, P2 = 3, P3 = 2), else leave out.
has_acceptance: 1 if acceptance criteria / a UAT test were written before work started, 0 if the tool has the
  field and it is empty.
blocked: 1 if the task was blocked when it started.
Task: {task_json}"""

# Claude's reading of the titles, written as ordered rules (first match wins). Checked against every title.
_RULES = [
    ("epic", r"^(module \d)"),
    ("bug", r"\b(bug|bugs|fix|fixes|fixed|fixing|error|errors|failure|failures|failing|crash|broken|typo"
            r"|issue[s]? with|defect|repair|leak|lost)\b"),
    ("task", r"\b(research|plan|planning|prd|audit|analysis|analyse|study|studied|studying|docs?|documentation|sop"
             r"|requirements|brief|questionnaire|discuss|discussion|meeting|call|review|reviewed|test|testing|tests"
             r"|verify|verified|verification|qa|proofread|handoff|hand-off|deploy|deployed|deployment|release"
             r"|merged?|pushed|send|sent|share|post|posts|schedule|scheduled|script|scripts|scripting|copywriting"
             r"|banner|banners|video|videos|reels?|carousel|wireframes?|shoot|presentation|decision|decisions"
             r"|recorded|backup|housekeeping|maintenance|outreach|webinar|workshop|reading)\b"),
    ("improvement", r"\b(redesign|redesigned|refine|refinement|refinements|optimi[sz]ation|optimi[sz]e|improve"
                    r"|improved|upgrade|update|updated|rework|rebuilt|rebuild|restructure|polish|tidier|simplified"
                    r"|easier|faster|speed|performance|hardening|cleanup|clean-up|changes|change|modification"
                    r"|rewritten|rewrite|renamed|moved|migrat\w*|switch\w*|replace\w*|redesign\w*)\b"),
    ("story", r"\b(add|added|build|built|create|created|creating|new|implement|implemented|implementation|feature"
              r"|enable|support|connect|connected|integration|integrate|introduce|launch|live|portal|page"
              r"|dashboard|api|connector|flow|form|forms|system|engine|module|view|views|tab|button|alerts?"
              r"|notifications?|sync|export|import|search|sign-in|login)\b"),
    ("task", r"\b(content|copy|template|templates|images?|photos?|logo|logos|brand|branding|figma|calendar|log"
             r"|install|setup|set up|configure|collect|gather|check|read)\b"),
]
_RX = [(k, re.compile(p, re.I)) for k, p in _RULES]
KIND = {"bug": "fix", "story": "build", "improvement": "build", "task": "other", "epic": "other", "other": "other"}


def classify(title: str) -> str:
    """Issue type for a title (Claude's reading as rules). Returns bug|story|improvement|task|epic|other."""
    t = (title or "").strip()
    if not t:
        return "other"
    for k, rx in _RX:
        if rx.search(t):
            return k
    return "other"


def type_onehot(kind: str) -> dict:
    out = {f"type_{k}": 0 for k in ("bug", "story", "task", "improvement", "feature", "epic", "other")}
    out[f"type_{kind}" if f"type_{kind}" in out else "type_other"] = 1
    return out


PRIO = {"P0": 5, "P1": 4, "P2": 3, "P3": 2}


def words(title: str) -> int:
    return max(1, len(re.findall(r"\w+", title or "")))


def clean(feat: dict) -> dict:
    """Drop None/NaN and unknown names: what is left is what the source really supports."""
    return {k: float(v) for k, v in feat.items() if k in SCHEMA and v is not None and not (isinstance(v, float) and math.isnan(v))}
