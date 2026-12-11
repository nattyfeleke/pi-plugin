#!/usr/bin/env bash
# One command: run one configuration through Harbor on a list of SWE-rebench task ids.
#
#   bash scripts/run_config.sh <A|B|best> <ids-file> [job-name]
#
#   A    = Pi pinned to the strongest model in policy.json (baseline_model_A), default effort
#   B    = Pi pinned to the cheapest model in policy.json
#   best = Pi + this router (engine from policy.json, or ROUTER_ENGINE=logistic)
#   probe = requirement-9 test: Pi on Gemini 3.1 Flash Lite with probes/setmodel-probe.ts, which calls
#           pi.setModel(Gemini 3.5 Flash Lite) after turn 1 and logs which model served each later call
#
# The ids file has one task id per line (lines starting with # are ignored; "- id" works too,
# so HELDOUT.md can be passed directly). Results land in jobs/<job-name>/.
# Keys: put GEMINI_API_KEY (Google AI Studio free tier; strong + mid) and ANTHROPIC_API_KEY (paid; cheap tier,
# config B) in a .env file in the repo root (never commit it). Optional extra Gemini keys from other Google Cloud
# projects: GEMINI_API_KEY_2 ... GEMINI_API_KEY_5 (Gemini limits are per project, not per key).
# Optional: N=2 (parallel trials, default 2; use N=1 if you see many 429 rate-limit errors), PI_VERSION (default 0.73.1).
set -euo pipefail
cd "$(dirname "$0")/.."

CONFIG="${1:?usage: run_config.sh <A|B|best> <ids-file> [job-name]}"
IDS_FILE="${2:?give a file with task ids, e.g. HELDOUT.md}"
JOB="${3:-${CONFIG}-$(date +%Y%m%d-%H%M)}"
N="${N:-2}"
PI_VERSION="${PI_VERSION:-0.73.1}"
DATASET="${DATASET:-swe-rebench/swe-rebench-leaderboard}"

if [ -f .env ]; then set -a; . ./.env; set +a; fi
PY=""
for c in python3 python py; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c "import json" >/dev/null 2>&1; then PY="$c"; break; fi
done
[ -n "$PY" ] || { echo "No working Python found. Install one with: uv python install 3.12  (then reopen Git Bash)"; exit 1; }

read_policy() { "$PY" -c "import json,sys;p=json.load(open('policy/policy.json'));print(eval(sys.argv[1]))" "$1"; }
STRONG="$(read_policy "p['baseline_model_A']")"
CHEAPEST="$(read_policy "sorted(p['models'].values(), key=lambda m: m['rank'])[0]['model']")"
ENGINE="${ROUTER_ENGINE:-$(read_policy "p['engine']")}"

IDS=()
while IFS= read -r line || [ -n "$line" ]; do
  id="$(echo "$line" | sed -e 's/^[[:space:]]*//' -e 's/^[-*][[:space:]]*//' -e 's/`//g' -e 's/[[:space:]]*$//' -e 's/\r$//' -e 's#^swe-rebench/##' -e 's/[: ].*$//')"
  case "$id" in ""|\#*|"|"*) continue ;; esac
  [[ "$id" =~ ^[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+-[0-9]+(_[A-Za-z]+)?$ ]] || continue   # e.g. owner__repo-123_interface
  case " ${IDS[*]-} " in *" swe-rebench/$id "*) continue ;; esac
  # Harbor's registry names these tasks "swe-rebench/<id>"; accept ids with or without the prefix.
  IDS+=(-i "swe-rebench/$id")
done < "$IDS_FILE"
[ ${#IDS[@]} -gt 0 ] || { echo "No task ids found in $IDS_FILE"; exit 1; }
echo "Running config $CONFIG on $(( ${#IDS[@]} / 2 )) tasks -> jobs/$JOB"

# Agent setup installs nvm + Node 22 + Pi inside the container (default limit 360 s); on a slow
# connection that alone has taken > 6 min, and fresh task images can take > 14 min to build.
SETUP_TIMEOUT_X="${SETUP_TIMEOUT_X:-3}"
BUILD_TIMEOUT_X="${BUILD_TIMEOUT_X:-2}"
COMMON=(-d "$DATASET" "${IDS[@]}" -a harbor_agent.routed_pi:RoutedPi --ak "version=$PI_VERSION" -n "$N" -o jobs --job-name "$JOB"
        --agent-setup-timeout-multiplier "$SETUP_TIMEOUT_X" --environment-build-timeout-multiplier "$BUILD_TIMEOUT_X")
case "$CONFIG" in
  A)    ARGS=(-m "$STRONG"   --ak router_mode=pinned --ak router_label=A) ;;
  B)    ARGS=(-m "$CHEAPEST" --ak router_mode=pinned --ak router_label=B) ;;
  best) ARGS=(-m "$STRONG"   --ak router_mode=routed --ak "router_engine=$ENGINE" --ak router_label=best) ;;
  probe) ARGS=(-m google/gemini-3.1-flash-lite-preview --ak router_mode=probe --ak router_label=probe \
               --ae PROBE_TARGET=google/gemini-3.5-flash-lite --ae PROBE_OUT=/logs/agent/setmodel-probe.jsonl) ;;
  *) echo "config must be A, B, best or probe"; exit 1 ;;
esac
# The router needs every provider's key inside the container (sub-tasks, start-up check).
# Extra keys for the R11 key rotation: GEMINI_API_KEY_2 ... _5 (and ANTHROPIC_API_KEY_2 ... _5 if you have them).
for base in GEMINI_API_KEY ANTHROPIC_API_KEY MISTRAL_API_KEY; do
  for k in "$base" "${base}_2" "${base}_3" "${base}_4" "${base}_5"; do
    if [ -n "${!k:-}" ]; then ARGS+=(--ae "$k=${!k}"); fi
  done
done
[ -n "${GEMINI_API_KEY:-}" ] || echo "WARNING: no GEMINI_API_KEY in .env (needed for config A and the strong + mid tiers)."
[ -n "${ANTHROPIC_API_KEY:-}" ] || echo "WARNING: no ANTHROPIC_API_KEY in .env (needed for config B and the cheap tier)."

# PYTHONUTF8=1: on Windows, Harbor reads Pi's event log with the locale codec (cp1252) and
# crashes on UTF-8 bytes after the agent finishes, before the verifier runs.
PYTHONUTF8=1 PYTHONPATH="$(pwd -W 2>/dev/null || pwd)" harbor run "${COMMON[@]}" "${ARGS[@]}"
echo "Done. Next: python scripts/collect.py jobs/$JOB"
