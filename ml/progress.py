"""Render a progress snapshot: one PNG + one JSON with the same content.

Usage (library):  from progress import snapshot; snapshot(dict(...))
Usage (CLI):      python -I ml/progress.py path/to/state.json

State keys (null where nothing is measured yet):
  stage, percent, rows_used, data_label ("real" | "synthetic" | "mixed"),
  metrics: {model_name: {metric: value}}, baselines: {name: {metric: value}},
  variables: [{name, group, weight, kind ("coef"|"gain"|"shap"|"fixed"), source ("real"|"synthetic"|"n/a")}],
  analysis: [str], next_step: str, blockers: [str]
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
import textwrap

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "reports", "progress")

INK, MUTED, BG = "#111111", "#666666", "#ffffff"
SERIES = ["#2563eb", "#9ca3af", "#d97706", "#059669", "#7c3aed", "#dc2626"]


def _fmt(v):
    if v is None:
        return "null"
    if isinstance(v, float):
        return f"{v:.3f}" if abs(v) < 100 else f"{v:,.1f}"
    return str(v)


def snapshot(state: dict, name: str | None = None) -> tuple[str, str]:
    os.makedirs(OUT, exist_ok=True)
    state = dict(state)
    state.setdefault("time", dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    existing = sorted(f for f in os.listdir(OUT) if f.endswith(".png"))
    idx = len(existing) + 1
    slug = name or state.get("stage", "stage").lower().replace(" ", "_").replace("/", "-")[:40]
    base = os.path.join(OUT, f"{idx:02d}_{slug}")

    variables = state.get("variables") or []
    metrics = state.get("metrics") or {}
    baselines = state.get("baselines") or {}
    nvar = len(variables)
    var_rows = max(1, (nvar + 1) // 2)
    fig_h = 7.2 + 0.24 * var_rows
    fig = plt.figure(figsize=(16, fig_h), dpi=110, facecolor=BG)

    # header
    pct = state.get("percent")
    label = state.get("data_label") or "n/a"
    fig.text(0.02, 1 - 0.35 / fig_h, f"Reckon ML  -  {state.get('stage')}", fontsize=20, weight="bold", color=INK, va="top")
    fig.text(0.02, 1 - 0.85 / fig_h,
             f"{state['time']}   |   progress {_fmt(pct)}%   |   rows used: {_fmt(state.get('rows_used'))}   |   data: {label.upper()}",
             fontsize=11.5, color=MUTED, va="top")
    if label != "real":
        fig.text(0.98, 1 - 0.35 / fig_h, "CONTAINS SYNTHETIC DATA" if label != "n/a" else "", fontsize=12, weight="bold",
                 color="#dc2626", ha="right", va="top")
    # progress bar
    ax_bar = fig.add_axes([0.02, 1 - 1.35 / fig_h, 0.96, 0.25 / fig_h])
    ax_bar.barh([0], [100], color="#e5e7eb", height=1)
    ax_bar.barh([0], [pct or 0], color=SERIES[0], height=1)
    ax_bar.set_xlim(0, 100)
    ax_bar.axis("off")

    # metrics table (models vs baselines)
    top = 1 - 1.7 / fig_h
    ax_m = fig.add_axes([0.02, top - 3.3 / fig_h, 0.47, 3.3 / fig_h])
    ax_m.axis("off")
    ax_m.set_title("Held-out metrics (models vs baselines)", loc="left", fontsize=12.5, weight="bold", color=INK)
    rows = [(k, v, "model") for k, v in metrics.items()] + [(k, v, "baseline") for k, v in baselines.items()]
    cols = []
    for _, v, _ in rows:
        for c in (v or {}):
            if c not in cols:
                cols.append(c)
    cols = cols[:6]
    if rows and cols:
        cell = [[("" if kind == "model" else "[B] ") + k[:40]] + [_fmt((v or {}).get(c)) for c in cols] for k, v, kind in rows[:12]]
        cw = [0.36] + [0.64 / len(cols)] * len(cols)
        t = ax_m.table(cellText=cell, colLabels=["model"] + [c[:16] for c in cols], loc="upper left", cellLoc="left",
                       colWidths=cw)
        t.auto_set_font_size(False)
        t.set_fontsize(9)
        t.scale(1, 1.25)
        for (r, c), cl in t.get_celld().items():
            cl.set_edgecolor("#e5e7eb")
            if r == 0:
                cl.set_text_props(weight="bold")
    else:
        ax_m.text(0, 0.8, "No held-out metrics measured yet (null).", fontsize=11, color=MUTED)

    # analysis
    ax_a = fig.add_axes([0.52, top - 3.3 / fig_h, 0.46, 3.3 / fig_h])
    ax_a.axis("off")
    ax_a.set_title("Analysis", loc="left", fontsize=12.5, weight="bold", color=INK)
    lines = []
    for a in (state.get("analysis") or []):
        lines += textwrap.wrap("- " + a, 92)
    if state.get("next_step"):
        lines += textwrap.wrap("NEXT: " + state["next_step"], 92)
    for b in (state.get("blockers") or []):
        lines += textwrap.wrap("BLOCKER: " + b, 92)
    ax_a.text(0, 0.97, "\n".join(lines[:17]) or "(none)", fontsize=9.6, color=INK, va="top", family="DejaVu Sans")

    # variables and weights
    vtop = top - 3.6 / fig_h
    ax_v = fig.add_axes([0.02, 0.02, 0.96, vtop - 0.02])
    ax_v.axis("off")
    ax_v.set_title(f"Variables and weights ({nvar})", loc="left", fontsize=12.5, weight="bold", color=INK)
    if variables:
        half = (nvar + 1) // 2
        def rowof(v):
            return [v.get("name", "")[:30], v.get("group", "")[:10], _fmt(v.get("weight")), v.get("kind", ""), v.get("source", "")]
        left = [rowof(v) for v in variables[:half]]
        right = [rowof(v) for v in variables[half:]] + [[""] * 5] * (half - (nvar - half))
        cell = [l + r for l, r in zip(left, right)]
        hdr = ["variable", "group", "weight", "kind", "data"] * 2
        t = ax_v.table(cellText=cell, colLabels=hdr, loc="upper left", cellLoc="left",
                       colWidths=[0.16, 0.06, 0.07, 0.05, 0.06] * 2)
        t.auto_set_font_size(False)
        t.set_fontsize(8.6)
        t.scale(1, 1.18)
        for (r, c), cl in t.get_celld().items():
            cl.set_edgecolor("#e5e7eb")
            if r == 0:
                cl.set_text_props(weight="bold")
            elif cell[r - 1][c - (c % 5) + 4] == "synthetic":
                cl.set_facecolor("#fef3c7")
    else:
        ax_v.text(0, 0.9, "No variables weighted yet.", fontsize=11, color=MUTED)

    png = base + ".png"
    fig.savefig(png, facecolor=BG)
    plt.close(fig)
    js = base + ".json"
    with open(js, "w") as f:
        json.dump(state, f, indent=1, default=str)
    return png, js


if __name__ == "__main__":
    with open(sys.argv[1]) as f:
        print(snapshot(json.load(f)))
