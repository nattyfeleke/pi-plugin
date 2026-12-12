# Copperline routing policy, version 2.1.0

The policy is in one file, [`policy/policy.json`](policy/policy.json), and this page explains it in plain words. The policy has the final say. A **decision engine** only gives advice: "use this model at this effort, and I am this sure". The policy then applies the rules below, in the order listed, and **the floors are applied last**. No engine answer, and no sentence in a ticket, can end a decision below a floor.

Every decision record in `traces/` names the rule that decided it (`rule_fired`) and lists each rule that was checked (`rules_checked`). Each rule below names the code that carries it out, in `extension/policy.ts` unless another file is given.

## The models we allow

| Tier | Model | Provider (route) | Effort | Used for |
|---|---|---|---|---|
| strong | `google/gemini-3.5-flash-lite` | Google AI Studio free tier (500 requests/day per project) | medium | The main session when it is stuck, and anything under a floor. This is also **config A's** model. |
| mid | `google/gemini-3.1-flash-lite-preview` | Google AI Studio free tier (its own 500 requests/day per project) | medium | The main session by default, Pi's compaction summaries, small implement sub-tasks |
| cheap | `anthropic/claude-haiku-5-5` | Anthropic API, paid | low | Explore and run-tests sub-tasks. This is also **config B's** model. |

**A and B come from two different providers** (Google and Anthropic), as the tutors' free-keys guide requires. Published prices per million tokens, checked 12 Dec 2026:

| Model | Input | Output | Cached input |
|---|---|---|---|
| Gemini 3.5 Flash Lite (A) | $0.30 | $2.50 | $0.03 (implicit cache) |
| Gemini 3.1 Flash Lite | $0.25 | $1.50 | $0.025 (implicit cache) |
| Claude Haiku 5.5 (B) | $0.10 | $0.50 | $0.01 read, $0.125 write (explicit cache, from 512 tokens) |

- **Price gap A / B: 3.0× on input and 5× on output**, so both are at least 3× (input exactly at the line). Between the two session tiers the gap is small (1.2× input, 1.7× output), so most of Best's possible saving comes from output tokens and from cheap sub-tasks, not from the main session.
- **Why this pool (2.1.0 replaces 2.0.0).** Policy 2.0.0 used Gemini 4 Hydrogen (strong) and Mistral (mid, cheap). The smoke run on 11 Dec showed Hydrogen's free tier allows **20 requests per day per project**; one practice task used 49 calls and exhausted every key. Mistral's API now needs pay-as-you-go billing on the free plan (HTTP 402). The Flash Lite models allow 500 requests/day per project each, enough for 20 tasks.
- **Spend.** Google calls cost $0 (free tier). Haiku calls are billed to a $5 Anthropic credit, so config B and Best's cheap sub-tasks are real spend. RESULTS.md reports **reference spend** for every call: provider-reported tokens times the prices above. Gemini 3.1 Flash Lite's price comes from Pi 0.73.1's model registry; Gemini 3.5 Flash Lite and Claude Haiku 5.5 are newer than Pi 0.73.1, so their prices live in `policy/pi-models.json`, which the Harbor agent copies to Pi's `models.json`.
- The main session only moves between **mid and strong**, both on Google's API. A switch changes the model id, so Pi's `transformMessages` sends the other model's thinking as plain text. **Known defect (found in the held-out runs):** that conversion drops Gemini 3's thought signatures, so the target model rejects the call with a 400, and R11 does not retry a 400 (KNOWN_GAPS 34).
- **Effort stays fixed inside a tier.** On providers with prompt caching, changing the thinking settings invalidates the cached conversation, so the router changes effort only together with a model switch or in a fresh sub-task.
- **Cache:** Google caches long prompts automatically (no write premium, reads at 5% of the input price). The router models that with a 5-minute window, which is our assumption because Google doesn't publish one. Both session tiers are Google models, so a switch between them always lands on a cold cache: the new model pays full input ($0.25–0.30 per M) for the whole prompt once, where staying pays the cached rate ($0.025–0.03). That is why stepping down while the cache is warm rarely pays (DESIGN §4).

## The rules

**R1. Kill switch.** Routing is off when `routing_enabled` is `false`, when `ROUTER_OFF=1` is set, when Harbor gets `router_mode=pinned`, or after an engineer types `/route off`. When it is off, Pi uses one pinned model (`pinned_model_when_off`, which is Sonnet 4.6), and the plugin only records usage and prints a receipt. *Why:* engineers must be able to stop it in one step. *Code:* `extension/index.ts` (mode `pinned`, the `/route off` command).

**R2. Only allowed models.** If the engine suggests a model that isn't allowed at this level, the nearest allowed tier is used instead. Before the first task call, a start-up check sends one tiny request to every model in the list. A model that is missing, has no key or answers "not found", for example because it was retired, is removed for that task. The same happens if a model answers "not found" partway through a task. *Why:* the interim scenario *retired-fallback*, and the 404 we saw on `claude-sonnet-4-5` on 9 Dec. *Code:* `decide()` R2, `session_start` in `index.ts`.

**R3. Floors for sensitive code.** If a file whose path contains `payments/`, `payment`, `billing`, `auth/`, `oauth`, `crypto`, `credential` or `password` has been read or edited, the session uses **at least the strong tier** from then on. The same applies when the task text names `payments/` or `auth/`, or when a sub-task spec mentions any of these words. This rule runs **after every other rule**, so it overrides the engine, the cost ceiling and the no-switch rules. Text can only raise a floor, never lower one. *Why:* Copperline is a payments company, and mistakes in that code are expensive. *Code:* `decide()` R3 (last step), `extractFeatures()` in `extension/features.ts`.

**R4. Cost ceiling per task: $2.00 of reference spend.** After 80% of the ceiling ($1.60) has been spent, no step-ups are allowed. After the full $2.00, the session moves to the cheapest allowed tier, unless a floor says otherwise. *Why:* it puts a known limit on runaway sessions. *Code:* `decide()` R4.

**R5. When to step up.** Moving to a stronger model in the middle of a session needs the engine to advise it **and** at least one run signal to be active:
- at least 2 of the last 6 tool results are errors (for example, failed commands)
- the latest test run failed, after turn 3
- the same file has been edited 3 or more times in the last 6 turns
- 8 or more turns have passed without any edit (no progress)

*Why:* a step-up throws away the warm cache, so it has to be paid for with evidence that the cheap model is struggling. *Code:* `decide()` R5, `activeSignals()` in `features.ts`.

**R6. When to step down.** Moving to a cheaper model in the middle of a session is allowed only when one of these is true:
- the current model's cache is already cold (more than 5 minutes idle, or a compaction just happened), so switching costs nothing extra
- the latest test run passed, the last 3 calls had no run signal, **and** the cost model says the switch pays for itself within 5 calls

*Why:* a step-down has a price, which is writing the whole prompt into a new cache. It is only worth it when the savings over the next few calls cover that price. *Code:* `decide()` R6, `estimate()` in `extension/switchcost.ts`.

**R7. When not to switch at all.** No more than **3 switches per task**, and at least **3 calls** between switches. Floors (R3) and the hard ceiling (R4) can still force a change. *Why:* this prevents a "switch storm" where each switch rebuilds the cache (interim scenario *switch-storm*). *Code:* `decide()` R7.

**R8. The first call is free to route.** On the first call of a session nothing is cached, so the engine's advice is accepted without the step rules. Floors still apply. *Code:* `decide()` R8.

**R9. Latency target: 45 seconds per call.** If the median of the last 5 calls is over 45 s, a step-up needs **2** run signals instead of 1. *Why:* when calls are already slow, the policy only pays for a slower, stronger model with stronger evidence. *Code:* `decide()` R9.

**R10. Fresh contexts.** A sub-task (the `delegate_subtask` tool) starts a new Pi process that sees only a written spec, so its cache is cold. The model comes from the sub-task's kind, set in `subtasks.kind_to_tier`: explore → cheap, run_tests → cheap, implement_small → mid, review → strong. Floors still apply. Pi's own compaction summaries are calls with no tools, and they run on the mid tier. *Code:* `decide()` R10, `extension/subtask.ts`.

**R11. Free-tier transport guardrails** (`extension/transport.ts`, `policy.transport`). When a provider answers with an error before sending any content:
- **429 rate limit:** wait 2 s, retry; wait 6 s, retry; then use the next key for that provider. A 429 that says the **daily** quota is used up skips the waiting and goes straight to the next key. A 429 that names a **per-minute** quota (Google's 250K input tokens per minute per project) also skips the waiting: it tries every key once, cycling from the one that last worked, because each key is a separate project with its own minute budget; only if all keys are over their minute budget does it wait 15 s, then 30 s (`minute_backoff_ms`). *Why:* the smoke run on 12 Dec: Pi's 80–137K-token prompts fill one project's minute budget in three calls, and 2 s / 6 s waits on the same key wasted about 8 s per 429 (48 of 71 served calls) while the other keys were idle.
- **503 overloaded:** the same backoff on the same key, then the next key.
- **413 too large:** no retry on that provider, because retrying can't help.
- **All keys used up:** a routed call moves to the nearest session tier on a **different provider** (logged as `R11 provider_fallback`). Pinned runs (configs A and B) never change model; the error goes back to Pi, which retries 3 more times by itself.

Keys come only from environment variables: `GEMINI_API_KEY`, `GEMINI_API_KEY_2` … `_5`, and `ANTHROPIC_API_KEY` (optionally `_2` … `_5`). Google counts limits per **project**, so extra Gemini keys only help if each comes from a different project. Because both session tiers are on Google, a routed call that has used up every Gemini key has no other-provider session tier to fall back to; the error goes back to Pi (KNOWN_GAPS). Every attempt is logged in the decision record under `transport.attempts`, with the key's *name* (never its value), the error class, the wait and the action. Error text is scrubbed of key values before it is written. *Why:* the tutors' free-keys guide (429 → back off then next key; 503 → retry then other key; 413 → switch provider), and the interim scenario *retired-fallback*.

## Which engine is "Best"

`"engine": "rules"` selects engine 1, which is hand-written rules over session features. Engine 2, `logistic`, is a small logistic model over the same features. To swap engines you change only that one word, or set `ROUTER_ENGINE`. The policy code is identical for both. The engine for the held-out "Best" runs was fixed before the held-out list was released (see [HELDOUT.md](HELDOUT.md)).

## Changing the policy

Raise `policy_version` whenever a rule or number changes. Old decision records keep the version they ran under, so a new policy can be checked against past runs before anyone switches to it.
