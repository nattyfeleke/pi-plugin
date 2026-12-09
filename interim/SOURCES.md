# Sources

Every scenario in `interim/world/` comes from something I observed in my own runs, backed by primary
documentation for the agent platform it models. Copperline, its people and the numbers not listed
under "Observed" are made up for training. Sources are cited by alias (O = observed in my runs,
A = Anthropic docs, H = harness and benchmark, R = routing practice); full references are at the end.

## By mechanism

| Incident | Mechanism | Caused by | Cited by |
|---|---|---|---|
| `retired-fallback` | Router config names a retired model id; every escalated call returns 404 | Plugin (policy/config) | O2 (observed), A1, A2 |
| `never-escalated` | Escalation signal (task difficulty) renamed upstream; router reads the default and never steps up | Plugin (step-up rule) | O1 (observed), R1, R2, H3 |
| `switch-storm` | Per-replica rate limiter after scale-out; 429s force failover, and each switch rewrites the prompt cache | Plugin limiter + provider cache behaviour | O3 (observed), A3, A4, R3 |
| `billed-twice` | Timeout retry without an idempotency key; the turn is billed and its edit applied twice | Plugin (retry rule) | A2, R3, R4 (designed, not observed) |

## Observed by me on 9 Dec 2026 (Windows, Git Bash, Pi 0.73.1, Harbor 0.28.0)

| # | What | Used in |
|---|---|---|
| O1 | Harbor run, config A: agent Pi + `claude-haiku-4-5`, dataset `swe-rebench/swe-rebench-leaderboard`, task `BerriAI__litellm-14715`. Reward 0; 2,750 input tokens; 0 cached; $0.007; no code edited. | `never-escalated`; PREDICTIONS P2 |
| O2 | A mid-session model switch to `claude-sonnet-4-5` returned HTTP 404, model "retired 2026-11-30". `claude-sonnet-4-6` works. | `retired-fallback`; PREDICTIONS P1 |
| O3 | A Pi session's usage: cache read 315k tokens, cache write 148k, input 9.7k, cost $0.59. | `switch-storm`; PREDICTIONS P3 |

## Model provider (Anthropic)

| # | Source | What it supports | Used in |
|---|---|---|---|
| A1 | [Model deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations) | Models are deprecated and then retired on published dates; requests to a retired model fail, and callers must move to the named replacement. | `retired-fallback` (retired id in a config; the runbook note); P1 |
| A2 | [API errors](https://platform.claude.com/docs/en/api/errors) | `404 not_found_error` for a resource that does not exist; `429 rate_limit_error` when over a limit; `529 overloaded_error`; guidance to retry with backoff. | `retired-fallback` (404), `switch-storm` (429), `billed-twice` (timeouts and retries) |
| A3 | [Rate limits](https://platform.claude.com/docs/en/api/rate-limits) | Limits are per organization, in requests and tokens per minute, enforced across every caller with the same key. Several workers each counting their own budget can exceed the shared limit together. | `switch-storm` (per-replica limiter after scale-out); P3.4 |
| A4 | [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) | Cache reads cost about 0.1× the base input price; 5-minute cache writes cost 1.25×; a cache hit needs the same model and the same prompt prefix, so a model switch starts a new cache. Usage reports `cache_read_input_tokens` and `cache_creation_input_tokens`. | `switch-storm` (cost table; cache FAQ in the world's runbooks); P3 |
| A5 | [Models overview](https://platform.claude.com/docs/en/about-claude/models/overview) | Model ids and relative prices for the cheap tier (Haiku) and the strong tier (Sonnet) that the router chooses between. | World components `haiku-api`, `sonnet-api` |

## Agent and evaluation harness

| # | Source | What it supports | Used in |
|---|---|---|---|
| H1 | [Pi coding agent (badlogic/pi-mono)](https://github.com/badlogic/pi-mono) | The coding agent and its extension mechanism that the router plugin hooks into; one session per task, many turns per session; per-session usage and cost reporting. | World `tasks` and `router` components; every scenario's turn flow |
| H2 | [Harbor (harbor-framework/harbor)](https://github.com/harbor-framework/harbor) | Runs agents on benchmark tasks in containers; one trial per task; reward from the task's tests; reports tokens and cost per trial. | World `harbor` adapter; the trial results in `never-escalated` and the trial log in `billed-twice` |
| H3 | [SWE-rebench paper (arXiv 2505.20411)](https://arxiv.org/abs/2505.20411) and [Nebius introduction](https://nebius.com/blog/posts/introducing-swe-rebench) | Real GitHub tasks with hidden tests; an agent's patch must apply and make the tests pass. A patch that does not apply scores 0. | Reward semantics in all scenarios; "patch does not apply" in `billed-twice` |
| H4 | [BerriAI/litellm](https://github.com/BerriAI/litellm) | The repository behind task `BerriAI__litellm-14715` (O1). | `never-escalated` |

## Model routing practice

| # | Source | What it supports | Used in |
|---|---|---|---|
| R1 | [RouteLLM (arXiv 2406.18665)](https://arxiv.org/abs/2406.18665) | Routing between a cheap and a strong model by predicted difficulty; quality depends on the router's difficulty signal. | `never-escalated` (the difficulty signal goes missing); P2 |
| R2 | [FrugalGPT (arXiv 2305.05176)](https://arxiv.org/abs/2305.05176) | A cascade: try the cheap model first, escalate when the answer looks weak. The escalation rule is where cost and quality are traded. | `never-escalated`, P2.3 (escalate on "no diff") |
| R3 | [LiteLLM router: fallbacks, retries, cooldowns](https://docs.litellm.ai/docs/routing) | Real routers retry and fail over to another model after timeouts, 429s and errors, and keep rate-limit state per deployment. | `switch-storm` (429 → failover), `billed-twice` (timeout retry) |
| R4 | [Stripe: idempotent requests](https://docs.stripe.com/api/idempotent_requests) | The standard pattern: a retry carries an idempotency key so the server does the work once. Without it, a retried request after a timeout can run twice. | `billed-twice` (re-send without an idempotency key); P4 |

## What is observed and what is designed

- **Observed:** O1, O2 and O3 (one each in `never-escalated`, `retired-fallback` and `switch-storm`).
- **Designed from documented behaviour:** the per-replica limiter in `switch-storm` (A3, R3) and the
  non-idempotent timeout retry in `billed-twice` (A2, R3, R4). I have not seen these in my own runs.
  They are labelled as predictions in `PREDICTIONS.md`.
- **Tool:** Sim Hours world-author and scenario-author skills (catalog, authoring guide, templates),
  as uploaded on 9 Dec 2026. Used for the file structure, fault mechanisms and grader checks.

## Full references

- **O1–O3** Own runs, 9 Dec 2026: Harbor 0.28.0 config A trial on `BerriAI__litellm-14715`; Pi 0.73.1 session usage; 404 on `claude-sonnet-4-5`.
- **A1** Anthropic. *Model deprecations.* https://platform.claude.com/docs/en/about-claude/model-deprecations
- **A2** Anthropic. *Errors.* https://platform.claude.com/docs/en/api/errors
- **A3** Anthropic. *Rate limits.* https://platform.claude.com/docs/en/api/rate-limits
- **A4** Anthropic. *Prompt caching.* https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- **A5** Anthropic. *Models overview.* https://platform.claude.com/docs/en/about-claude/models/overview
- **H1** Zechner, M. *pi-mono (Pi coding agent).* https://github.com/badlogic/pi-mono
- **H2** Harbor Framework. *harbor.* https://github.com/harbor-framework/harbor
- **H3** Badertdinov, I. et al. (2025). *SWE-rebench: An Automated Pipeline for Task Collection and Decontaminated Evaluation of Software Engineering Agents.* arXiv:2505.20411. https://arxiv.org/abs/2505.20411 ; Nebius blog: https://nebius.com/blog/posts/introducing-swe-rebench
- **H4** BerriAI. *litellm.* https://github.com/BerriAI/litellm
- **R1** Ong, I. et al. (2024). *RouteLLM: Learning to Route LLMs with Preference Data.* arXiv:2406.18665. https://arxiv.org/abs/2406.18665
- **R2** Chen, L., Zaharia, M., Zou, J. (2023). *FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance.* arXiv:2305.05176. https://arxiv.org/abs/2305.05176
- **R3** LiteLLM. *Router: load balancing, fallbacks, retries, cooldowns.* https://docs.litellm.ai/docs/routing
- **R4** Stripe. *Idempotent requests.* https://docs.stripe.com/api/idempotent_requests
- **B1** Brier, G. W. (1950). *Verification of forecasts expressed in terms of probability.* Monthly Weather Review 78(1), 1–3.
