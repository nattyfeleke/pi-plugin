# DESIGN

## 1. Where the router sits, and the test that decided it

The router is one Pi extension (`extension/index.ts`) for **Pi 0.73.1**. First we checked whether a model change made *during* an agent run reaches the next LLM call. **It does not.** In pi-agent-core 0.73.1, `Agent.createLoopConfig()` copies `state.model` once, when a prompt starts, so `pi.setModel()` only takes effect at the next prompt. `probes/setmodel-probe.ts` showed this: in a one-prompt run of 12 calls (`probes/results/setmodel-probe-fake-provider.jsonl`), every call was served by the old model. A Harbor task is a single prompt, so a router built on `setModel` cannot switch inside a task at all.

**Our design:** the extension registers a provider, `routed/auto`, and selects it at `session_start`. Every LLM call then goes through our `streamSimple()`. It extracts features, asks the engine, applies the policy, prices the switch, and forwards **Pi's unchanged context** (system prompt, tools, messages) to the chosen model through pi-ai's own `streamSimple()`. The reply carries the real provider and model id, so Pi's footer, cost accounting and Harbor's trajectory all show the real model. A change takes effect at the very next call: in `traces/`, `policy.decision.model` changes from one record to the next, and `actual_usage` shows the new model on that same call.

## 2. Engines and their shared interface

`Engine.decide(EngineInput) → EngineOutput` (`extension/engines.ts`). The input is the routing level, the session `Features`, the allowed tiers (cheapest first) and the current tier. The output is `{engine, tier, model, effort, confidence, reasons[]}`. An engine never sees floors, ceilings or switch counts, so it cannot bypass them.

- **`rules` (no LLM):** a score over run signals: +2 for ≥2 failed commands, +2 for failing tests after turn 3, +2 for the same file edited ≥3 times, +2 for ≥8 turns without an edit, −3 if the latest tests passed. On the first call it also scores the task text (length, stack trace, hard-fix keywords). A score of 2 or more picks the strongest allowed tier.
- **`logistic` (no LLM):** p(strong) = σ(b + w·x) over 10 of the same features. The weights (`policy/engine2-weights.json`) were set by hand to mirror the rules engine and have not been fitted.

Swapping engines changes one word in `policy.json`. `tests/unit.test.ts` runs both through the same interface.

## 3. Two levels of routing

**Pool (policy 2.1.0):** strong = Gemini 3.5 Flash Lite (free tier; config A), mid = Gemini 3.1 Flash Lite (free tier, separate quota), cheap = Claude Haiku 5.5 (paid; config B). Policy 2.0.0's pool failed the smoke run (POLICY.md). A and B also go through `routed/auto`, with routing off, so one transport layer (R11) handles provider errors for all three configs. On a **429** or **503** it waits 2 s, then 6 s, then tries the next key. A daily-quota or per-minute 429 skips the waits and goes to the next key at once; once every key has failed with a per-minute 429, it waits 15 s, then 30 s. A **413** goes to another provider. Each attempt logs the key's name, never its value.

| Level | Decided | Context the work receives | Cost |
|---|---|---|---|
| **1. Between calls** (`routed/auto`) | Before every LLM call | Pi's full context, unchanged | Staying: a cache read of the prefix. Switching: the whole prompt again on the new model, unless that model served this session within its cache TTL. |
| **2. Sub-task** (`delegate_subtask` tool) | When the main model delegates | **Only the written spec** (goal, what the parent knows, the deliverable), in a fresh `pi -p --no-session --no-extensions` process | A cold prefix on the child's model: a cheap moment to switch. The child's calls are added to the task cost. |
| Utility (compaction summary) | When Pi compacts | Pi's summary prompt, no tools | Mid tier (R10) |

The spec template (`specText()`) is the only place where we assemble context ourselves. It makes the parent pass on what it already found.

## 4. Switch-cost model (`extension/switchcost.ts`)

Prices come from Pi's model registry, the same prices Pi bills with. For each model *m* we track:

- **Warm cache:** the time since the last request on *m* is under its TTL, no compaction has happened since, and the prompt is at least *m*'s minimum cacheable size.
- **Next prompt size** *P*: the last call's input + cache read + cache write + output, plus new text ÷ 4.
- **Call cost:** cached tokens at the cache-read price. The rest is at the cache-write price (Anthropic) or the input price (implicit caching). Expected output tokens are at the output price.

`stay_next` uses the current model's cache and `switch_next` uses the target's. Both are also computed over the next 5 calls, together with a **break-even** count: the penalty for switching divided by the saving per call. Each decision record holds the estimate and the provider's reported usage (`actual_usage`, `estimate_check`).

**When a switch pays on our pool.** At a 60k-token prompt and 800 output tokens, staying on a warm strong model costs **$0.0038 per call**. A step-down to mid lands on a cold cache: **$0.0162** for the first call, then $0.0027 per call. The penalty takes **about 11 calls** to pay back, which is more than the 5-call horizon, so R6 is blocked while strong's cache is warm. With a cold cache (idle past the TTL, or after a compaction), strong's next call costs $0.020, so the step-down pays at once. The `cold` branch of R6 allows exactly that. A step-up never pays on cost, so it needs a run signal (R5). The brief's Anthropic example (an explicit 1.25× cache write) goes through the same code (`tests/unit.test.ts`).

## 5. What each switch loses

- **The warm cache.** Logged as `target_cache_warm`.
- **The old model's reasoning.** pi-ai's `transformMessages()` sends another model's thinking as plain text and drops redacted thinking. **This breaks Gemini 3:** the target model needs the *thought signature* on each earlier function call, and the conversion drops it. The target answers `400 Function call is missing a thought signature`. Every R5 step-up in the held-out runs (Best on copier, ytmusicapi and hermes-webui, each at call 8) failed this way, and R11 treats a 400 as final. We found this after the freeze (KNOWN_GAPS 34). A fix would either keep the signature when both models are Gemini, or retry once on the previous model.
- **Effort.** It stays fixed within a tier, because changing the thinking settings invalidates the provider's cache.
- **A sub-task loses everything not in its spec.** The full spec is stored in the record (`context_loss.spec`). Sub-tasks on Haiku run in their own process, so no conversation passes between Google and Anthropic.

## 6. Compaction is a cache reset

On `session_compact` the router marks every cache as cold. The next estimate then prices a full prompt, and R6 can treat that moment as a free time to step down.

## 7. Platform and proof the plugin loaded

Pi 0.73.1 (`@mariozechner/pi-coding-agent`) and Harbor 0.28.0. The adapter `harbor_agent.routed_pi:RoutedPi` subclasses Harbor's Pi adapter. It installs Pi with `--ak version=0.73.1` (otherwise Harbor installs `@latest`), uploads `extension/` and `policy/`, and adds `--extension`. Each trial's `agent/router/<session>/decisions.jsonl` starts with a `routed-harness.startup.v1` record (policy version, engine, mode). `collect.py` warns if a Best trial lacks one.
