#!/bin/bash
# Round 2 tail: wait for the search/CV process, then AutoGluon, the single fresh pass, learning curve, graphs.
set -e
cd "$(dirname "$0")/../.."
while pgrep -f "10_f1_search_cv.py (all|cv)" > /dev/null; do sleep 30; done
python ml/r2/10_f1_search_cv.py all AutoGluon > ml/out/r2/ag.log 2>&1
python ml/r2/11_f1_fresh.py > ml/out/r2/fresh.log 2>&1
python ml/r2/13_learning_curve.py > ml/out/r2/lc.log 2>&1
python ml/r2/14_graphs.py > ml/out/r2/graphs.log 2>&1
echo DONE > ml/out/r2/rest.done
