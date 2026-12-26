# Proposed MATH_SPEC section: client feedback in the personal score (draft, not yet in the spec)

Status: proposal. It is backed by synthetic tests only (`ml/score/`). The TypeScript engine is unchanged. The owner
reversed the 13 Dec "no customer-acceptance input" rule on 22 Dec, so this needs a spec version bump and goldens before
it ships.

## Inputs
- A rating r in 1..5 per delivered task (or per project milestone) on a project whose `kind = client`, with its
  `client_id`. Internal projects (`kind = internal`) have no rating: **not applicable**. A client task without a rating
  yet is **missing**.

## Method
1. CF = (r − 1) × 25, which gives 0, 25, 50, 75 or 100 (the Notion policy's customer-acceptance scale).
2. Workspace model: CF_ij = μ + c_client(j) + p_person(i) + e_ij. It is fitted by alternating empirical-Bayes moment
   estimates:
   - τ² = var(raw group means) − mean(σ²/n), floored at a small positive value.
   - Each group effect = Σ residual / (n + σ²/τ²).
   - 30 iterations.
3. Adjusted person feedback CF_adj = μ + p_person (shrunk toward the mean).
4. Weight w = W × (person's units on rated client tasks / person's total units), with W = 15%.
5. score = base + w × (CF_adj − μ), clipped to [0, 100]. Equivalently, (1 − w)·base + w·clip(base + CF_adj − μ, 0, 100).

## Properties (tested)
- With identical work and average feedback, an internal-only person and a client-only person score the same (gap 0.00).
  Using CF itself as a 0-100 component breaks this by w × |base − μ|.
- Missing and not-applicable never count as 0 or 5. They give weight 0, and the base score is shown unchanged.
- Strict and lenient clients are corrected: recovery of the true synthetic person effect rises from r = 0.80 to 0.93.
- Sensitivity: each +5 points of W moves the largest individual change by about 1.6 points. At W = 15% the largest
  change is 4.9 points.

## How it can mislead
- A client who rates only one person cannot be separated from that person. The client effect is then shrunk toward 0.
- Few ratings mean heavy shrinkage. That is intentional: one angry rating cannot sink a score.
- Ratings reflect the whole team's delivery. They are attributed by units delivered, the same way as everything else.
