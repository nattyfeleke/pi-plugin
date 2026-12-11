#!/usr/bin/env bash
# Runs the whole held-out evaluation unattended, then builds the results and pushes them.
#
#   bash scripts/overnight.sh            (uses HELDOUT.md)
#
# 1. A (Google) and B (Anthropic) run at the same time: different providers, different limits.
# 2. Best runs after both have finished.
# 3. collect.py, results.py and check_predictions.py build RESULTS.md, runs/, traces/, failures/.
# 4. Makes results-for-claude.zip, then commits and pushes runs/, traces/, failures/ and RESULTS.md.
# Everything is logged to overnight.log. A failed step is logged and the script carries on.
set -u
cd "$(dirname "$0")/.."
LOG=overnight.log
IDS="${1:-HELDOUT.md}"
say() { echo "[$(date '+%H:%M')] $*" | tee -a "$LOG"; }
PY=""; for c in python3 python py; do if command -v "$c" >/dev/null 2>&1 && "$c" -c "import sys" >/dev/null 2>&1; then PY="$c"; break; fi; done

say "Overnight run started. Held-out list: $IDS"
say "Starting A (Google) and B (Anthropic) in parallel"
bash scripts/run_config.sh A "$IDS" heldout-A >> overnight-A.log 2>&1 &
PA=$!
N=1 bash scripts/run_config.sh B "$IDS" heldout-B >> overnight-B.log 2>&1 &
PB=$!
wait $PA; say "A finished (exit $?)"
wait $PB; say "B finished (exit $?)"

# Gemini free-tier daily quotas reset at midnight Pacific (08:00 UTC). A uses most of a day's
# Gemini 3.5 Flash Lite quota (smoke run: ~70 calls per task, 500/day per project), so Best
# waits for the next reset if it is less than 10 hours away. BEST_WAIT_FOR_RESET=0 skips this.
if [ "${BEST_WAIT_FOR_RESET:-1}" = "1" ]; then
  now=$(date -u +%s); reset=$(date -u -d "today 08:05" +%s)
  [ "$reset" -le "$now" ] && reset=$(date -u -d "tomorrow 08:05" +%s)
  wait_s=$(( reset - now ))
  if [ "$wait_s" -le 36000 ]; then
    say "Waiting $(( wait_s / 60 )) min for the Gemini daily quota reset (08:05 UTC) before Best"
    sleep "$wait_s"
  fi
fi
say "Starting Best"
bash scripts/run_config.sh best "$IDS" heldout-best >> overnight-best.log 2>&1
say "Best finished (exit $?)"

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
  powershell.exe -NoProfile -Command "Compress-Archive -Force -Path RESULTS.md,runs,traces,failures,overnight.log -DestinationPath results-for-claude.zip" >> "$LOG" 2>&1
fi
[ -f results-for-claude.zip ] && say "results-for-claude.zip is ready" || say "could not make the zip"

say "Committing and pushing the results"
git add RESULTS.md runs traces failures >> "$LOG" 2>&1
git commit -m "Held-out runs: A, B and Best results (unattended overnight run)" >> "$LOG" 2>&1 || say "nothing to commit"
git push >> "$LOG" 2>&1 && say "Pushed." || say "git push failed (results are still saved locally)"
say "All done."
