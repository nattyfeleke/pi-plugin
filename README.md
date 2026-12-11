# Routed Harness

A model router for the **Pi coding agent**. For every LLM call, and for every sub-task handed to a fresh context, it picks a model and a reasoning effort. It prices each switch against the warm prompt cache before making it, and it writes down every decision. It was evaluated on SWE-rebench through Harbor against two pinned baselines.

Built for Copperline's VP of Engineering, who wants a router that can be read, switched off and checked. The verdict is in [MEMO.md](MEMO.md) and the numbers are in [RESULTS.md](RESULTS.md).

## Pinned platform

| Piece | Version | Notes |
|---|---|---|
| Pi | **0.73.1**, npm package `@mariozechner/pi-coding-agent` | The package was renamed to `@earendil-works/pi-coding-agent` from 0.74.0. 0.73.1 exists only under the old name. |
| Harbor | **0.28.0** | `uv tool install harbor==0.28.0` |
| Agent adapter | Harbor's built-in Pi adapter `harbor.agents.installed.pi.Pi`, subclassed as [`harbor_agent/routed_pi.py`](harbor_agent/routed_pi.py) `RoutedPi` | It adds `--extension`, uploads `extension/` + `policy/` and passes `version=0.73.1`. |
| Dataset | `swe-rebench/swe-rebench-leaderboard` (Harbor registry) | Held-out ids are in [HELDOUT.md](HELDOUT.md). |
| Node | 22 (installed by Harbor's adapter inside the container) | |

## Install (one command)

```bash
bash scripts/install.sh
```

This installs Pi 0.73.1 globally and registers this repo as a Pi package (`pi install <repo>`). You don't need it for Harbor runs, because the adapter installs Pi 0.73.1 and the extension inside each task container. Pi has no permission prompts, so run it only inside a container, never next to your own keys.

## Run a configuration on a list of task ids (one command)

```bash
bash scripts/run_config.sh <A|B|best> HELDOUT.md [job-name]
```

The whole held-out evaluation, unattended (A and B in parallel, then Best, then `collect.py`, `results.py`, `check_predictions.py`, a results zip and a git push): `bash scripts/overnight.sh`.

- **A**: Pi pinned to `google/gemini-3.5-flash-lite` (the strongest model in the pool, Google AI Studio free tier) at Pi's default effort (medium).
- **B**: Pi pinned to the cheapest model in the pool (`anthropic/claude-haiku-5-5`, paid). A and B are from two different providers, with a 3.0× input and 5× output price gap (POLICY.md).
- **best**: Pi with the router, using the engine named in `policy/policy.json` (`rules`). To use the other engine, run `ROUTER_ENGINE=logistic bash scripts/run_config.sh best ...`.

Keys come from a `.env` file in the repo root: `GEMINI_API_KEY=...` and `ANTHROPIC_API_KEY=...`, plus optional `GEMINI_API_KEY_2` … `_5` from other Google projects. Git ignores that file, and `scripts/collect.py` scrubs key values from everything it copies. `N=1` or `N=2` (default) sets how many trials run in parallel.

**Money:** Google calls (all of A, and Best's main session) use the free tier and cost $0. Claude Haiku 5.5 calls (all of B, and Best's cheap sub-tasks) are billed to a $5 Anthropic credit. RESULTS.md shows **reference spend** for every call: the provider-reported tokens times published prices (checked 12 Dec 2026). A and B also go through the router's transport layer (backoff and key rotation on 429/503), but with routing off and one model for every call.

A and B also load the extension, but in **observe-only mode** (`router_mode=pinned`, which is the kill switch). It never changes the model. It only records per-call usage, latency and a receipt, so all three configs are measured the same way.

Then:

```bash
python scripts/collect.py jobs/<job-name>   # Harbor output -> runs/<config>/..., traces/ (Best)
python scripts/results.py                   # runs/ + HELDOUT.md -> RESULTS.md
python scripts/check_predictions.py         # PREDICTIONS.md vs runs -> Brier score for FAILURES.md
python scripts/explain_decision.py 5        # draw 5 decision records and explain them in plain words
```

## What the engineer sees and how to turn it off

- **`/route`** shows the latest decisions in plain words: which model, which rule, the engine's reasons, and the stay vs switch estimate next to what the provider billed.
- **`/route why <n>`** shows the full record of decision n.
- **`/route receipt`** shows the receipt. A receipt is also printed at the end of every task and saved as `receipt.json` / `receipt.txt`. It has the model mix, cost split, cache hit rate, median latency, router decision time and the **estimated** cost of staying pinned to config A's model.
- **Kill switch:** `/route off [provider/model]` pins Pi to one model (default `google/gemini-3.5-flash-lite`) and routing stops. `/route on` turns it back on. For a whole run, set `ROUTER_OFF=1`, or `"routing_enabled": false` in `policy/policy.json`, or `--ak router_mode=pinned` in Harbor.

## Repository layout

| Path | What |
|---|---|
| `extension/index.ts` | Wiring: the `routed/auto` provider (level 1), the `delegate_subtask` tool (level 2), `/route`, receipts, start-up check, compaction handling |
| `extension/policy.ts` | The policy, rules R1–R10 (see [POLICY.md](POLICY.md)); floors are applied last |
| `extension/engines.ts` | Engine interface, plus engine 1 `rules` and engine 2 `logistic`. Neither uses an LLM. |
| `extension/features.ts` | Session features and run signals, read from the messages Pi is about to send |
| `extension/switchcost.ts` | Stay-vs-switch cost model |
| `extension/subtask.ts` | Runs a sub-task in a fresh `pi` process with a written spec |
| `extension/trace.ts` | JSONL decision records, per-call usage log, receipt |
| `policy/policy.json` | The policy file (version 2.1.0). `policy/pi-models.json` adds Gemini 3.5 Flash Lite and Claude Haiku 5.5 to Pi 0.73.1's model list. `policy/engine2-weights.json` holds engine 2's weights. |
| `harbor_agent/routed_pi.py` | Harbor agent: Pi adapter + this extension |
| `scripts/` | install, run, collect, results, prediction scoring, interview drill |
| `tests/unit.test.ts` | Policy, floor and cost-model tests (`npm test`) |
| `tests/fake-provider.ts` | Scripted fake provider for key-free end-to-end runs |
| `probes/setmodel-probe.ts` | Test of whether a mid-run `pi.setModel` reaches the next LLM call. Results are in `probes/results/`. |
| `runs/`, `traces/` | Held-out run outputs (A, B, Best) and Best's decision records |
| `interim/`, `PREDICTIONS.md` | Interim submission (Sim Hours world, scenarios), unchanged |

## Tests

```bash
npm test     # node --experimental-strip-types --test tests/unit.test.ts  (9 tests)
```

End to end with no API key (a scripted fake provider):

```bash
pi -p --no-session -ne -e tests/fake-provider.ts -e extension/index.ts --provider fake --model fake-strong "Fix it" "/route" </dev/null
```

Set `ROUTER_POLICY=tests/policy.test.json` for this run.

## Credits and what is ours

- **Ours:** everything in `extension/`, `policy/`, `harbor_agent/`, `scripts/`, `tests/` and `probes/`, except the two items below.
- **Adapted:** the sub-task runner in `extension/subtask.ts` follows the pattern of Pi's `examples/extensions/subagent` (MIT, Mario Zechner): spawn `pi --mode json -p --no-session` and read `message_end` events. The spec format, model choice and accounting are ours.
- **Subclassed, not copied:** Harbor's Pi adapter (`harbor.agents.installed.pi.Pi`, Apache-2.0). `RoutedPi` only overrides `configure()` and `build_cli_flags()`.
- **Not used:** pi-jev-router. Jev was not used, and both engines run without an LLM, as the brief allows.
- The worked switch-cost example in the tests comes from the brief.

## Things we found that nobody asked about

These are the Ownership findings. Evidence and details are in [DESIGN.md](DESIGN.md) and [KNOWN_GAPS.md](KNOWN_GAPS.md).

1. **In Pi 0.73.1, `pi.setModel()` during a run does not reach the next LLM call. It only applies from the next prompt.** The docs say it "sets the current model". The agent loop copies the model once per prompt (`Agent.createLoopConfig` in pi-agent-core 0.73.1), and `probes/results/` shows it happening. A Harbor task is one prompt, so a router built on `setModel` would never switch inside a task.
2. **Harbor 0.28.0's Pi adapter installs `@latest` unless you pass `--ak version=...`.** So the interim run of config A used whatever Pi was newest, not 0.73.1. It also picks the package name by version: below 0.74.0 it uses `@mariozechner/...`.
3. **Claude Haiku 4.5 does not cache prompts under 4,096 tokens.** For Sonnet 4.6 the minimum is 1,024. This is the likely reason the 9 Dec Haiku run showed 2,750 input and 0 cached tokens: the prompt was below Haiku's minimum, so nothing could be cached. It was probably not a caching bug. The cost model includes this threshold.
