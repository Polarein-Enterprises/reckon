"""Run self-checks, then regenerate golden files. `--backtest` also runs the backtest (slow).

Usage: python3 -I math-ref/run_all.py [--backtest]
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)  # -I does not add the script directory to sys.path

import make_golden  # noqa: E402
import selfcheck  # noqa: E402


def main() -> None:
    selfcheck.run()
    paths = make_golden.main()
    print(f"golden: {len(paths)} cases written to {make_golden.OUT}")
    if "--backtest" in sys.argv:
        import backtest
        backtest.main()


if __name__ == "__main__":
    main()
