"""Round 7 chart: error and P85 coverage by number of known variables (REAL Jira labels, 2021 Q4)."""
import json
import os

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
d = json.load(open(os.path.join(ROOT, "ml", "out", "r7", "r7_eval.json")))["summary"]
order = [("full", "46"), ("notion_ai", "33\nNotion+AI"), ("k20", "20\n(5 draws)"), ("engine18", "18\nengine"),
         ("k10", "10\n(5 draws)"), ("k5", "5\n(5 draws)")]
C = {"masked": "#257de0", "plain": "#f47230"}
NAME = {"masked": "Trained with variables hidden (new)", "plain": "Trained on all 46 only"}
fig, ax = plt.subplots(1, 2, figsize=(11, 4.2), dpi=150)
x = range(len(order))
for m in ("plain", "masked"):
    ax[0].plot(x, [d[k]["MAE"][m] for k, _ in order], color=C[m], lw=2, marker="o", ms=7, label=NAME[m])
    ax[1].plot(x, [d[k]["cov85"][m] for k, _ in order], color=C[m], lw=2, marker="o", ms=7, label=NAME[m])
ax[1].axhspan(0.82, 0.88, color="#e8e8e8", zorder=0)
ax[1].axhline(0.85, color="#666666", lw=1, ls="--")
ax[1].text(5.2, 0.855, "target 85%", color="#666666", fontsize=8, ha="right", va="bottom")
ax[0].set_title("P50 error (working days, lower is better)", fontsize=10, loc="left", color="#191919")
ax[1].set_title("Share of tasks finished by P85 (target 0.85)", fontsize=10, loc="left", color="#191919")
for a in ax:
    a.set_xticks(list(x), [lbl for _, lbl in order], fontsize=8, color="#666666")
    a.set_xlabel("variables known at prediction time", fontsize=8, color="#666666")
    a.spines[["top", "right"]].set_visible(False)
    a.grid(axis="y", color="#eeeeee")
    a.tick_params(axis="y", labelsize=8, colors="#666666")
ax[0].legend(frameon=False, fontsize=8, loc="upper left")
fig.suptitle("Duration model, 2021 Q4 tasks (6,502, real finish dates, Public Jira Dataset, never used in training)",
             fontsize=10, color="#191919", x=0.01, ha="left")
fig.tight_layout()
out = os.path.join(ROOT, "ml", "reports", "progress", "r7_variables.png")
fig.savefig(out)
print(out)
