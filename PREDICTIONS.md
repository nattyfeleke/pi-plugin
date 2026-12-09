# Predictions: where routing fails

Status: all four incidents were admitted on Sim Hours on 9 Dec (see `interim/ADMISSION.md`).
Committed before Wednesday 9 Dec 2026, 20:00 UTC; not to be edited after. Scored on Saturday against
`FAILURES.md` with a Brier score (B1 in `interim/SOURCES.md`).

## The headline: probability that my own plugin causes each incident this week

| Incident | P(my plugin causes it in tuning or held-out runs) | Why, from what I know about my plugin today |
|---|---|---|
| `never-escalated` | **0.55** | My step-up rule is the least tested part. In config A I already saw Haiku give up on a hard task (litellm-14715, $0.007, no edit) with nothing escalating. Any escalation signal that depends on a field or heuristic I have not checked end to end can silently fall back to the cheap model. |
| `switch-storm` (cache-loss part) | **0.30** | Every mid-task switch rebuilds the prompt cache on the new model (my Pi session read 315k tokens from cache). Unless I cap switches per session, the Best config will pay this. The per-replica limiter part is unlikely because I run one Pi process at a time. |
| `retired-fallback` | **0.15** | I hit the 404 on `claude-sonnet-4-5` myself and moved to `claude-sonnet-4-6`, so the main config is fixed. The risk left is a second config file or an old default in the policy that still names the retired id. |
| `billed-twice` | **0.05** | My plugin has no timeout retry; Pi and the provider SDK handle retries. It only happens if I add a re-send without an idempotency key this week. |

The detailed, measurable predictions below feed `FAILURES.md`.

Written on 9 Dec 2026, before the Final runs. Each prediction has a probability so it can be scored
with a Brier score in `FAILURES.md` after the held-out runs. Each one ties to a Sim Hours scenario in
`interim/world/scenarios/` and to something seen in a real run on 9 Dec (see `interim/SOURCES.md`).

How to score: for each prediction, outcome = 1 if it happened, 0 if not. Brier = mean of
(probability − outcome)². Lower is better; always guessing 0.5 gives 0.25.

## P1. A retired model id in the router config fails silently (scenario `retired-fallback`)

**Observed:** a mid-session switch to `claude-sonnet-4-5` returned 404 "retired 2026-11-30". The
replacement is `claude-sonnet-4-6`. Sources: O2, A1, A2 in `interim/SOURCES.md`.

| # | Prediction | Probability |
|---|---|---|
| P1.1 | If any router config in A, B or Best names a retired model id, every task that escalates to it scores reward 0, while non-escalated tasks are unaffected. | 0.90 |
| P1.2 | Without a start-up check that calls each configured model once, at least one of my configs will hit a 404 from a stale or mistyped model id during the Final runs. | 0.25 |
| P1.3 | With a start-up check (one cheap call per configured model before the batch), zero 404s on model ids appear in `traces/`. | 0.95 |

**Measure:** count `404` / `not_found_error` lines in `traces/*.jsonl`, grouped by config.

## P2. A cheap model gives up on hard tasks and nothing escalates (scenario `never-escalated`)

**Observed:** Harbor config A (Pi + `claude-haiku-4-5`) on `BerriAI__litellm-14715`: reward 0, 2,750
input tokens, 0 cached, $0.007, no code edited. The cheap model stopped early and nothing moved the
task to a stronger model. Sources: O1, R1, R2, H3.

| # | Prediction | Probability |
|---|---|---|
| P2.1 | On the held-out list, config A (cheap model only) solves fewer than half as many tasks as the strong-model config. | 0.80 |
| P2.2 | On config A, at least 30% of failed tasks end with no file edited (the "gave up" signature: very few tokens and no diff). | 0.65 |
| P2.3 | A router that escalates when a session ends with no diff, or after N turns without a passing test, recovers at least 1 task that config A failed. | 0.70 |
| P2.4 | If the escalation signal reads a field that the harness renamed or dropped, the router silently falls back to the cheap model for every task (the Sim Hours scenario), and its cost per task drops below $0.02. | 0.85 |

**Measure:** per task in `runs/`: reward, input tokens, files edited, models used. Escalation events in `traces/`.

## P3. Switching models mid-task throws away the warm cache (scenario `switch-storm`)

**Observed:** one Pi session: cache read 315k tokens, cache write 148k, input 9.7k, $0.59. Most of
the input was read from cache. A prompt cache belongs to one model, so a switch makes the next call
write the whole prefix again. Sources: O3, A3, A4, R3.

| # | Prediction | Probability |
|---|---|---|
| P3.1 | In sessions with one or more mid-task model switches, cache-write tokens per task are at least 1.5× those of sessions with no switch. | 0.75 |
| P3.2 | A router that switches more than once per session costs more per solved task than the best single-model config. | 0.60 |
| P3.3 | Limiting the Best config to at most one switch per session (escalate once, never back) keeps its cost per task within 1.3× of the strong-model-only config. | 0.55 |
| P3.4 | If router workers each enforce the provider rate limit on their own, scaling to several workers produces 429s, and failover after a 429 adds cache writes (the Sim Hours scenario). | 0.70 |

**Measure:** `cache_read_input_tokens`, `cache_creation_input_tokens`, `input_tokens` and cost per call in `traces/`, joined to switch events.

## P4. A retry that is not idempotent double-bills and double-applies (scenario `billed-twice`)

Not observed yet; added because a timeout retry is the obvious next feature for a router. Sources: A2, R3, R4.

| # | Prediction | Probability |
|---|---|---|
| P4.1 | If I add a timeout retry without a request id that the plugin de-duplicates, at least one task in the Final runs applies the same edit twice. | 0.30 |
| P4.2 | With no timeout retry at all, zero duplicate request ids appear in `traces/`. | 0.95 |

**Measure:** duplicate `request_id` values in `traces/*.jsonl`; Harbor logs with "patch does not apply".

## Summary of what I expect the Final to show

1. Cheap-only (A) is cheapest per task but solves the fewest hard tasks (P2.1).
2. The Best config wins by escalating once on a clear "stuck" signal, not by switching often (P2.3, P3.3).
3. The biggest silent risks are config ones: a retired model id (P1) and a renamed field (P2.4). Both fail without an error page, so the plugin should check them at start-up.
