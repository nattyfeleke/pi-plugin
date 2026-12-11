# DESIGN

## 1. Where the router sits, and the test that decided it

The router is one Pi extension (`extension/index.ts`) for **Pi 0.73.1**. Before writing it, we checked whether a model change made *during* an agent run reaches the next LLM call. **It does not.** In pi-agent-core 0.73.1, `Agent.createLoopConfig()` copies `state.model` and the thinking level once, when a prompt starts. `pi.setModel()` updates the session's model, but the loop that is already running keeps the old one until the next prompt.

**How we tested it:** `probes/setmodel-probe.ts` calls `pi.setModel()` after turn 1 and logs which model served each assistant message. In a one-prompt run of 12 calls (`probes/results/setmodel-probe-fake-provider.jsonl`), the session reported the new model from turn 1 on, but every call was served by the old one. Only the *second* prompt used the new model. A Harbor task is a single prompt. So a router built on `setModel` cannot switch inside a task at all.

**Our design:** the extension registers a provider, `routed/auto`, and selects it at `session_start`. Pi then sends every LLM call through our `streamSimple()`. It extracts features, asks the engine, applies the policy, prices the switch, and then forwards **Pi's unchanged context** (system prompt, tools, messages) to the chosen real model through pi-ai's own `streamSimple()`. The reply carries the real provider and model id, so Pi's logs, cost accounting and Harbor's trajectory all show the real model. We never rewrite the request. The decision records prove that a change takes effect at the very next call: in `traces/`, `policy.decision.model` changes from one record to the next, and `actual_usage` shows the new model's cache write on that same call.

## 2. Engines and their shared interface

`Engine.decide(EngineInput) → EngineOutput` (`extension/engines.ts`).
- **Input:** the routing level, the session `Features` (from `features.ts`), the allowed candidate tiers (cheapest first) and the current tier.
- **Output:** `{engine, tier, model, effort, confidence 0.5–1, reasons[]}`.

An engine never sees floors, ceilings or switch counts, so it cannot bypass them.

- **Engine 1, `rules` (no LLM):** a score over run signals: +2 for ≥2 failed commands, +2 for failing tests after turn 3, +2 for the same file edited ≥3 times, +2 for ≥8 turns without an edit, −3 if the latest tests passed. On the first call it also counts task-text features (length, stack trace, hard-fix keywords). A score of 2 or more means the strongest allowed tier.
- **Engine 2, `logistic` (no LLM, a small model):** p(strong) = σ(b + w·x) over 10 of the same features. The weights are in `policy/engine2-weights.json` and were set by hand to mirror engine 1. They have not been fitted (see KNOWN_GAPS).

Swapping engines changes one word in `policy.json` and touches no policy code. `tests/unit.test.ts` runs both engines through the same interface.

## 3. Two levels of routing, and what each one gets

**Model pool (policy 2.1.0).** Strong = Gemini 3.5 Flash Lite (Google AI Studio free tier, config A), mid = Gemini 3.1 Flash Lite (free tier, separate quota), cheap = Claude Haiku 5.5 (Anthropic, paid from a $5 credit, config B). A/B price gap: 3.0× input, 5× output. Policy 2.0.0's pool (Gemini 4 Hydrogen + Mistral) failed the smoke run: Hydrogen's free tier is 20 requests/day per project, and Mistral's API now needs billing (POLICY.md). Every call goes through `routed/auto`, also in A and B (routing off there), so one transport layer handles free-tier errors: **429** → back off 2 s, 6 s, then the next key; a daily-quota or per-minute-quota 429 goes straight to the next key (per-minute: every key once, cyclic, then 15 s / 30 s waits); **503** → same backoff, then the next key; **413** → another provider. When a routed call has used up every key, it falls back to a session tier on another provider if one exists; in 2.1.0 both session tiers are on Google, so the error goes back to Pi instead. Each attempt is logged with the key's name, never its value.

| Level | Decided | Context the work receives | What it costs |
|---|---|---|---|
| **1. Between calls** (`routed/auto`) | Before every LLM call | Pi's full context, unchanged | Staying: a cache read of the prefix plus a write of the new part. Switching: the whole prompt is written to the new model's cache (Anthropic 1.25×), unless that model served this session within its TTL. |
| **2. Sub-task** (`delegate_subtask` tool) | When the main model delegates | **Only the written spec:** goal, what the parent already knows, the deliverable. A fresh `pi -p --no-session --no-extensions` process with Pi's default prompt and tools (read-only unless `implement_small`). | A cold prefix on the child's model. That is a cheap moment to switch, because there is no warm cache to lose. The child's calls are logged and added to the task cost. |
| Utility (compaction summary) | When Pi compacts | Pi's summarisation prompt, with no tools | Mid tier (R10) |

The spec is the only place where we assemble context ourselves. The spec template (`specText()`) forces the parent to pass on what it already found, so the child doesn't have to rediscover it.

## 4. Switch-cost model (`extension/switchcost.ts`)

The prices come from Pi's model registry, the same sheet Pi bills with. The model works per model *m*:

- **Is the cache warm?** It is warm if `now − last request start on m < TTL` (Anthropic: 5 minutes from the start of the last request, refreshed on every hit), no compaction has happened since, and the prompt is at least *m*'s minimum cacheable size. That minimum is 1,024 tokens for Sonnet 4.6 and **4,096 for Haiku 4.5**.
- **Prompt size of the next call:** *P* = the last call's input + cache read + cache write + output, plus new text since then ÷ 4.
- **Cost of one call:** cached tokens *C*, read at the cache-read price. The rest is *(P − C)* at the cache-write price for providers with explicit writes (Anthropic), or at the input price for automatic caching (OpenAI). Plus expected output tokens at the output price.
- **stay_next** uses *C* = the current model's cached prefix. **switch_next** uses the target model's cached prefix, which is 0 unless it served this session within its TTL. We also compute both over the next 5 calls, and a **break-even** count: the switch penalty divided by the per-call saving once both caches are warm.

Every decision record holds the estimate (`estimate`) **and** the usage the provider reported for that call (`actual_usage`, `estimate_check`), so you can check how far they drift.

**When a switch pays, on our pool (prices in POLICY.md).** Per call, with prompt *P* and output *O* tokens ($ per M tokens): strong (3.5 Flash Lite) with a warm cache costs 0.03·P + 2.5·O; a step-down to mid (3.1 Flash Lite) lands on a cold cache and costs 0.25·P + 1.5·O for its first call, then 0.025·P + 1.5·O once warm. At a typical 60k prompt and 800 output tokens: **stay $0.0038, switch $0.0162 for the first call**, then $0.0027 per call. The switch penalty ($0.0124) is repaid by the $0.0011 per-call saving after **about 11 calls**, more than the 5-call payback horizon (`step_down.payback_horizon_calls`), so `decide()` blocks R6 while the strong cache is warm. **With a cold cache** (idle past the TTL, or after a compaction), strong's next call costs 60k × $0.30/M + $0.002 = $0.020, against $0.0162 on mid, so the switch pays at once. The `cold` branch of R6 in `decide()` (extension/policy.ts) allows exactly that step-down whenever `estimate.current_cache_warm` is false. `session_compact` and `isWarm()` (extension/switchcost.ts) make the cache cold, and every sub-task starts cold on the cheap tier (R10). A step-up never pays on cost, which is why it needs a run signal (R5). The brief's own Anthropic example, where an explicit 1.25× cache write applies, is covered by the same code and by `tests/unit.test.ts` ("brief's worked example").

## 5. What each switch loses

- **The warm cache.** The target model must write the prefix again unless it served this session within its TTL. Each record logs `target_cache_warm`.
- **The old model's private reasoning.** pi-ai's `transformMessages()` handles this when the target's provider, API or model id differs. Signed thinking from another model is sent as plain text, and redacted or empty thinking is dropped. Tool-call ids are normalised for the target's format. Each switch record logs `context_loss.thinking_blocks_from_other_models`.
- **Effort.** We keep effort fixed inside a tier, because changing the thinking settings invalidates a provider's message cache (Anthropic documents this).
- **Formats.** Both session tiers use Google's API, so tool-call formats don't change; the other model's thinking is sent as plain text because the model id differs. Sub-tasks on the cheap tier (Claude Haiku 5.5) run in a fresh process, so no conversation crosses between Google and Anthropic.
- **A sub-task loses everything not in its spec.** The full spec is stored in the record (`context_loss.spec`).

## 6. Compaction is a cache reset

On `session_compact`, the router marks every model's cache as cold and sets `compaction_since_last_call`. The next call's estimate then prices a full prompt write, and R6 treats that moment as a free time to step down. Pi's compaction itself is left alone. Its summary call (no tools) runs on the mid tier.

## 7. Platform and proof the plugin loaded

The router runs on Pi 0.73.1 (`@mariozechner/pi-coding-agent`; the package is `@earendil-works/...` from 0.74.0) and Harbor 0.28.0. The adapter is `harbor_agent.routed_pi:RoutedPi`, a subclass of Harbor's Pi adapter. It installs Pi with `--ak version=0.73.1`, because without that Harbor installs `@latest`. It uploads `extension/` and `policy/` and adds `--extension`. Each trial's `agent/router/<session>/decisions.jsonl` starts with a `routed-harness.startup.v1` record (policy version, engine, extension path, mode). `collect.py` warns if a Best trial lacks one.
