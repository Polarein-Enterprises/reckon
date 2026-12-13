"""Monte Carlo review (physicist's checklist, research/motion.md): PRNG sanity, MCSE per percentile, convergence.

Writes nothing; prints the numbers quoted in MATH_SPEC.md section 7.9. Deterministic (fixed seeds).
Usage: python3 -I math-ref/mc_review.py

The replicate runs use a NumPy version of sfc32 vectorised across seeds and a cumulative-sum form of the
simulation loop; the script first checks that this reproduces forecast.simulate() exactly.
"""
from __future__ import annotations

import os
import sys
from fractions import Fraction as F

import numpy as np
from scipy import stats

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from forecast import QUANTILES, simulate  # noqa: E402
from make_golden import CASES  # noqa: E402
from metrics import Project, ceil_frac, history  # noqa: E402
from rng import Sfc32, cyrb128  # noqa: E402

M32 = np.uint32(0xFFFFFFFF)


def sfc32_streams(seeds: list[str], length: int) -> np.ndarray:
    """u32 outputs [len(seeds), length] after the 12-output warm-up, bit-identical with rng.Sfc32."""
    st = np.array([cyrb128(s) for s in seeds], dtype=np.uint32).T.copy()
    a, b, c, d = st[0], st[1], st[2], st[3]
    out = np.empty((len(seeds), length), dtype=np.uint32)
    with np.errstate(over="ignore"):
        for i in range(12 + length):
            t = a + b + d
            d = d + np.uint32(1)
            a = b ^ (b >> np.uint32(9))
            b = c + (c << np.uint32(3))
            c = ((c << np.uint32(21)) | (c >> np.uint32(11))) + t
            if i >= 12:
                out[:, i - 12] = t
    return out


def runs_from_stream(u: np.ndarray, done_c: np.ndarray, remaining: int, runs: int, horizon: int) -> np.ndarray:
    """Raw durations from one u32 stream (no scope sampling); -1 = beyond horizon. Same draw order as simulate()."""
    w = len(done_c)
    dec = done_c[((u.astype(np.uint64) * np.uint64(w)) >> np.uint64(32)).astype(np.int64)]
    pre = np.concatenate([[0], np.cumsum(dec, dtype=np.int64)])
    out = np.empty(runs, dtype=np.int64)
    s = 0
    for k in range(runs):
        e = int(np.searchsorted(pre, pre[s] + remaining, side="left"))
        if e > len(u):
            raise ValueError("stream too short")
        if e - s > horizon:
            out[k] = -1
            s += horizon
        else:
            out[k] = e - s
            s = e
    return out


def corrected_sorted(raw: np.ndarray, f: F) -> np.ndarray:
    x = np.where(raw < 0, 10 ** 9, -((-raw * f.numerator) // f.denominator))
    return np.sort(x)


def q1(sorted_x: np.ndarray, p: F) -> int:
    n = len(sorted_x)
    return int(sorted_x[min(max(ceil_frac(p * n), 1), n) - 1])


def maritz_jarrett(sorted_x: np.ndarray, p: float) -> float:
    n = len(sorted_x)
    m = int(np.floor(p * n + 0.5))
    i = np.arange(n + 1) / n
    w = np.diff(stats.beta.cdf(i, m - 1, n - m))
    c1 = float(np.sum(w * sorted_x))
    c2 = float(np.sum(w * sorted_x.astype(float) ** 2))
    return float(np.sqrt(max(c2 - c1 * c1, 0.0)))


def prng_checks() -> None:
    g = Sfc32("p1|2026-02-13|mc")
    n = 1_000_000
    u = np.array([g.next_u32() for _ in range(n)], dtype=np.uint64)
    idx = (u * 60) >> 32
    chi = stats.chisquare(np.bincount(idx, minlength=60))
    x = u / 2.0 ** 32
    lag1 = float(np.corrcoef(x[:-1], x[1:])[0, 1])
    pairs = (((u[:-1:2] * 16) >> 32) * 16 + ((u[1::2] * 16) >> 32)).astype(np.int64)
    chi2d = stats.chisquare(np.bincount(pairs, minlength=256))
    nb = sfc32_streams(["p1|2026-02-13|mc", "p1|2026-02-14|mc", "p2|2026-02-13|mc"], 100_000) / 2.0 ** 32
    cross = max(abs(float(np.corrcoef(nb[0], nb[1])[0, 1])), abs(float(np.corrcoef(nb[0], nb[2])[0, 1])))
    print("PRNG (sfc32, seed p1|2026-02-13|mc, 10^6 outputs)")
    print(f"  index(60) uniformity chi2 = {chi.statistic:.1f} on 59 df, p = {chi.pvalue:.3f}")
    print(f"  consecutive pairs index(16) x index(16): chi2 = {chi2d.statistic:.1f} on 255 df, p = {chi2d.pvalue:.3f}")
    print(f"  lag-1 serial correlation = {lag1:+.5f} (|r| < 2/sqrt(n) = {2 / np.sqrt(n):.5f} expected)")
    print(f"  max |correlation| between neighbouring seeds (next day, other project) = {cross:.5f} "
          f"(2/sqrt(n) = {2 / np.sqrt(1e5):.5f})")
    print(f"  multiply-shift bias of index(60): max relative {60 / 2 ** 32:.1e} per outcome")


def review_case(case_id: str, reps: int = 40) -> None:
    inp = next(c["input"] for c in CASES if c["id"] == case_id)
    pr = Project(inp)
    h = history(pr)
    remaining = sum(pr.pts(t) for t in pr.items if t["status"] != "done")
    done_c = np.array(h["done_c"], dtype=np.int64)
    horizon = int(pr.settings["mc"]["horizon"])
    f = F(pr.settings["mc"]["calibration_factor"])
    n = 10_000
    seed = f"{pr.id}|{pr.as_of.isoformat()}|mc"

    # Exactness of the vectorised path against the reference simulate().
    ref = simulate(remaining, h["done_c"], None, 2000, horizon, seed)
    mean_days = remaining / max(done_c.mean(), 1e-9)
    length = int(n * mean_days * 2.5) + 10_000
    vec = runs_from_stream(sfc32_streams([seed], length)[0], done_c, remaining, 2000, horizon)
    assert [(-1 if x is None else x) for x in ref] == vec.tolist(), "vectorised simulation differs"

    print(f"\n{case_id}: window {len(done_c)} days, remaining {remaining} cp, factor {f}, runs {n}")
    raw = runs_from_stream(sfc32_streams([seed], length)[0], done_c, remaining, n, horizon)
    cs = corrected_sorted(raw, f)
    for name, p in QUANTILES.items():
        pf = float(p)
        j = int(np.ceil(n * pf - 1.96 * np.sqrt(n * pf * (1 - pf))))
        k = int(np.ceil(n * pf + 1.96 * np.sqrt(n * pf * (1 - pf))))
        print(f"  {name}: {q1(cs, p)} days; Maritz-Jarrett SE {maritz_jarrett(cs, pf):.2f} days; "
              f"order-statistic 95% CI [{cs[j - 1]}, {cs[k - 1]}]; tail runs n(1-p) = {n * (1 - pf):.0f}")

    # Replicates with independent seeds, and convergence n, 2n, 4n, ...
    print(f"  replicate spread over {reps} independent seeds (SD in working days; share of seeds off the mode):")
    for runs in (2500, 5000, 10_000, 20_000, 40_000):
        seeds = [f"{seed}|review|{runs}|{r}" for r in range(reps)]
        streams = sfc32_streams(seeds, int(runs * mean_days * 2.5) + 10_000)
        qs = {name: [] for name in QUANTILES}
        for r in range(reps):
            c = corrected_sorted(runs_from_stream(streams[r], done_c, remaining, runs, horizon), f)
            for name, p in QUANTILES.items():
                qs[name].append(q1(c, p))
        parts = []
        for name in QUANTILES:
            v = np.array(qs[name])
            mode = np.bincount(v).argmax()
            parts.append(f"{name} SD {v.std(ddof=1):.2f} (x sqrt(n) = {v.std(ddof=1) * np.sqrt(runs):.0f}, "
                         f"off mode {np.mean(v != mode):.0%})")
        print(f"    n = {runs:>6}: " + "; ".join(parts))
    kt = pr.cal.between(pr.as_of, pr.target) if pr.target else None
    if kt:
        p_hat = float(np.mean(cs <= kt))
        print(f"  chance by target {p_hat:.4f}; binomial SE {np.sqrt(p_hat * (1 - p_hat) / n) * 100:.2f} "
              f"percentage points (worst case p = 1/2: {50 / np.sqrt(n):.2f})")


def main() -> None:
    prng_checks()
    for cid in ("mc_default_10000_runs", "mc_window_60_days", "health_off_track_mc"):
        review_case(cid)


if __name__ == "__main__":
    main()
