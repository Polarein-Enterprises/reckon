"""Change points in daily throughput (MATH_SPEC.md section 19.5): PELT under a quasi-Poisson cost.

Floats are unavoidable (log-likelihoods), so the reference fixes every floating-point step to make both engines
bit-identical: inputs are integers, the dispersion is an exact rational rounded to a multiple of 2^-20, logarithms
come from ln_det (only +, -, *, / on IEEE doubles, in a fixed order), and every sum is a plain left-to-right loop
(Python's built-in sum() of floats is compensated since 3.12, JavaScript's reduce is not: never use it here).
"""
from __future__ import annotations

from fractions import Fraction as F

from metrics import frac

LN2 = 0.6931471805599453
SQRT2 = 1.4142135623730951
PENALTY_FACTOR = 2.0
MIN_SEGMENT = 5
DISPERSION_STEP = 1 << 20


def ln_det(x: float) -> float:
    """Natural log with a fixed sequence of IEEE operations (2.3 of section 19.5): x = m 2^e with m in
    [sqrt(1/2), sqrt(2)), ln m = 2 atanh(s), s = (m - 1)/(m + 1), series to s^29. Error below 2e-16 relative."""
    if not (x > 0) or x == float("inf"):
        raise ValueError("ln_det needs a finite positive number")
    e = 0
    m = x
    while m >= 2.0:
        m = m / 2.0
        e += 1
    while m < 1.0:
        m = m * 2.0
        e -= 1
    if m > SQRT2:
        m = m / 2.0
        e += 1
    s = (m - 1.0) / (m + 1.0)
    s2 = s * s
    term = s
    acc = s
    k = 3
    while k <= 29:
        term = term * s2
        acc = acc + term / k
        k += 2
    return 2.0 * acc + e * LN2


def dispersion(counts: list[int]) -> F:
    """Over-dispersion phi = Var(first differences) / (2 mean), exact, clamped to [1, 10], then rounded half to even
    to a multiple of 2^-20. For i.i.d. Poisson counts Var(x_t - x_{t-1}) = 2 mean, so phi = 1; differencing makes it
    robust to level shifts. Fewer than 3 counts or a zero mean: 1."""
    n = len(counts)
    if n < 3:
        return F(1)
    total = sum(counts)
    if total <= 0:
        return F(1)
    mean = F(total, n)
    diffs = [counts[i] - counts[i - 1] for i in range(1, n)]
    dm = F(sum(diffs), len(diffs))
    v = sum(((x - dm) ** 2 for x in diffs), F(0)) / (len(diffs) - 1)
    phi = min(F(10), max(F(1), v / (2 * mean)))
    return F(round(phi * DISPERSION_STEP), DISPERSION_STEP)


def _seg_cost(s: int, n: int) -> float:
    """-2 x Poisson log-likelihood at the segment MLE, dropping terms that cancel across segmentations."""
    if s <= 0:
        return 0.0
    return 2.0 * (s - s * ln_det(s / n))


def detect(counts: list[int], min_segment: int = MIN_SEGMENT, penalty: float | None = None,
           phi: F | None = None) -> tuple[list[int], F, float]:
    """PELT (Killick, Fearnhead and Eckley 2012), candidates pruned when F[s] + C(s, t) > F[t] (K = 0)."""
    n = len(counts)
    for x in counts:
        if not isinstance(x, int) or isinstance(x, bool) or x < 0:
            raise ValueError("counts must be non-negative integers")
    m = max(1, int(min_segment))
    if phi is None:
        phi = dispersion(counts)
    phif = phi.numerator / phi.denominator
    if penalty is None:
        penalty = PENALTY_FACTOR * ln_det(float(max(2, n)))
    beta = float(penalty)
    if n < 2 * m:
        return [], phi, beta
    prefix = [0] * (n + 1)
    for i in range(n):
        prefix[i + 1] = prefix[i] + counts[i]

    def cost(a: int, b: int) -> float:
        return _seg_cost(prefix[b] - prefix[a], b - a) / phif

    inf = float("inf")
    Fv = [inf] * (n + 1)
    last = [-1] * (n + 1)
    Fv[0] = -beta
    cand = [0]
    for t in range(m, n + 1):
        best, arg = inf, -1
        for s in cand:
            if t - s < m:
                continue
            v = Fv[s] + cost(s, t) + beta
            if v < best:
                best, arg = v, s
        Fv[t] = best
        last[t] = arg
        kept = []
        for s in cand:
            if t - s < m or Fv[s] + cost(s, t) <= Fv[t]:
                kept.append(s)
        if t + 1 - m >= m:
            kept.append(t + 1 - m)
        cand = sorted(set(kept))
    cps = []
    t = n
    while t > 0:
        s = last[t]
        if s <= 0:
            break
        cps.append(s)
        t = s
    return cps[::-1], phi, beta


def change_points(inp: dict) -> dict:
    """`reckon.changepoint.v1` -> change points, segments with exact means, and the latest shift."""
    counts = inp["counts"]
    m = int(inp.get("min_segment", MIN_SEGMENT))
    phi = None if inp.get("dispersion") is None else F(inp["dispersion"])
    cps, phi, beta = detect(counts, m, inp.get("penalty"), phi)
    bounds = [0] + cps + [len(counts)]
    segs = []
    for a, b in zip(bounds, bounds[1:]):
        mean = F(sum(counts[a:b]), b - a) if b > a else F(0)
        segs.append({"start": a, "end": b, "mean": frac(mean)})
    shift = None
    if len(segs) >= 2:
        before, after = segs[-2], segs[-1]
        bm, am = F(before["mean"]), F(after["mean"])
        ratio = am / bm if bm > 0 else None
        shift = {"index": after["start"], "before_mean": before["mean"], "after_mean": after["mean"],
                 "ratio": frac(ratio), "direction": "drop" if am < bm else "rise"}
    return {"schema": "reckon.changepoint_result.v1", "days": len(counts), "min_segment": m,
            "dispersion": frac(phi), "penalty": beta, "change_points": cps, "segments": segs, "last_shift": shift}
