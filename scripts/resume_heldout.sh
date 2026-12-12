#!/usr/bin/env bash
# Finishes the held-out evaluation after the 12 Dec overnight run was stopped because Docker
# Desktop's engine crashed (HTTP 500 on every call; most likely the Docker VM ran out of
# memory with three 8 GB task containers at once on a 16 GB laptop).
#
#   bash scripts/resume_heldout.sh
#
# Runs ONE trial at a time (N=1, configs one after another):
#   1. A re-run of the trials that failed for infrastructure reasons: hermes-webui (Docker 500
#      at environment build) and ytmusicapi (cut off when Docker went down).
#      A's copier trial is NOT re-run: it timed out after the agent's 50-minute limit, which is
#      a real result for A.
#   2. B's two trials that never finished: hermes-webui, ytmusicapi.
#   3. Best on all five held-out tasks.
# Then the same steps as overnight.sh: collect, RESULTS.md, predictions, zip, commit, push.
#
# STEPS picks what to run (default "A B best"). After the second Docker crash (04:16 EAT, during
# Best's first trial), A and B were complete, so the run was finished with:
#   STEPS=best BEST_JOB=heldout-best-2 bash scripts/resume_heldout.sh
# results.py counts the latest trial of each task and lists re-runs.
set -u
cd "$(dirname "$0")/.."
LOG=overnight.log
say() { echo "[$(date '+%H:%M')] $*" | tee -a "$LOG"; }
PY=""; for c in python3 python py; do if command -v "$c" >/dev/null 2>&1 && "$c" -c "import sys" >/dev/null 2>&1; then PY="$c"; break; fi; done

say "Resume started (scripts/resume_heldout.sh). Waiting for Docker to answer."
# `docker info` can still answer when the engine is down; `docker ps` cannot, so test with it.
STEPS="${STEPS:-A B best}"; BEST_JOB="${BEST_JOB:-heldout-best}"
until docker ps -q >/dev/null 2>&1; do sleep 15; done
# Docker answering once is not enough after a crash: wait until it answers 4 times in a row.
ok=0; while [ $ok -lt 4 ]; do if docker ps -q >/dev/null 2>&1; then ok=$((ok+1)); else ok=0; fi; sleep 15; done
say "Docker is up."

mkdir -p jobs
printf '%s\n' nesquena__hermes-webui-330_interface sigma67__ytmusicapi-909_interface > jobs/resume-ids.txt

case " $STEPS " in *" A "*)
  say "A re-run (infrastructure failures only): hermes-webui, ytmusicapi"
  N=1 bash scripts/run_config.sh A jobs/resume-ids.txt heldout-A-rerun >> overnight-A.log 2>&1
  say "A re-run finished (exit $?)" ;; esac

case " $STEPS " in *" B "*)
  say "B: hermes-webui, ytmusicapi"
  N=1 bash scripts/run_config.sh B jobs/resume-ids.txt heldout-B-rerun >> overnight-B.log 2>&1
  say "B finished (exit $?)" ;; esac

case " $STEPS " in *" best "*)
  say "Best: all five held-out tasks -> jobs/$BEST_JOB"
  N=1 bash scripts/run_config.sh best HELDOUT.md "$BEST_JOB" >> overnight-best.log 2>&1
  say "Best finished (exit $?)" ;; esac

say "Building results"
JOBS=$(ls -d jobs/heldout-A* jobs/heldout-B* jobs/heldout-best* 2>/dev/null | tr '\n' ' ')
$PY scripts/collect.py $JOBS >> "$LOG" 2>&1 || say "collect.py failed"
$PY scripts/results.py >> "$LOG" 2>&1 || say "results.py failed"
$PY scripts/check_predictions.py >> "$LOG" 2>&1 || say "check_predictions.py failed"
head -12 RESULTS.md 2>/dev/null | tee -a "$LOG"

say "Making results-for-claude.zip"
if command -v zip >/dev/null 2>&1; then
  zip -qr results-for-claude.zip RESULTS.md runs traces failures overnight*.log
else
  powershell.exe -NoProfile -Command "Compress-Archive -Force -Path RESULTS.md,runs,traces,failures,overnight.log,overnight-A.log,overnight-B.log,overnight-best.log -DestinationPath results-for-claude.zip" >> "$LOG" 2>&1
fi
[ -f results-for-claude.zip ] && say "results-for-claude.zip is ready" || say "could not make the zip"

say "Committing and pushing the results"
git add RESULTS.md runs traces failures >> "$LOG" 2>&1
git commit -m "Held-out runs: A, B and Best results (resumed after a Docker Desktop crash)" >> "$LOG" 2>&1 || say "nothing to commit"
git push >> "$LOG" 2>&1 && say "Pushed." || say "git push failed (results are still saved locally)"
say "All done."
