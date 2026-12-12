# FAILURES

Every failure of the plugin that we saw in the held-out runs, matched to a scenario in [PREDICTIONS.md](PREDICTIONS.md) (as committed at the interim) where one fits. The predictions are scored with a Brier score (Brier 1950): the mean of (probability − outcome)². Lower is better, and always guessing 0.5 scores 0.25.

**How this file is produced:** `python scripts/check_predictions.py` computes every measurable outcome from `runs/` and `traces/` and writes `failures/outcomes.json`. The Brier table below is copied from that file. Trials that never got a fair run (a Docker crash or a network outage before or during setup) are listed in `runs/infra_failures.json`, with the reason for each, and are not scored. They are not plugin failures. Every other trial is scored, including A's copier timeout and every Best task that failed.

## Brier score

<!-- BRIER:START -->
| Prediction | p | Happened? | (p − o)² | Evidence |
|---|---|---|---|---|
| H never-escalated | 0.55 | no | 0.303 | Best tasks failed without any step-up while below strong: [] |
| H switch-storm (cache loss) | 0.30 | no | 0.090 | tasks with >1 switch: 0; mean cache-write tokens with switch 0 vs without None |
| H retired-fallback | 0.15 | no | 0.022 | 404/not-found errors in calls: 0 |
| H billed-twice | 0.05 | no | 0.003 | duplicate provider response ids: 0 |
| P1.1 | 0.90 | not scored | – | conditional on a retired id in a config: did not arise |
| P1.2 | 0.25 | no | 0.062 | 404s in Final runs: 0 |
| P1.3 | 0.95 | yes | 0.003 | zero 404s in Best traces with the start-up check on |
| P2.1 | 0.80 | no | 0.640 | B passed 2, A passed 2 |
| P2.2 | 0.65 | no | 0.423 | B failed 3, of which no edit at all: 0 |
| P2.3 | 0.70 | no | 0.490 | tasks B failed that Best passed after a step-up: [] |
| P2.4 | 0.85 | not scored | – | conditional on a renamed escalation field: did not arise (features are read from Pi's message objects) |
| P3.1 | 0.75 | not scored | – | mean cache-write tokens per task: with switch 0, without None |
| P3.2 | 0.60 | not scored | – | tasks with >1 switch: 0 |
| P3.3 | 0.55 | yes | 0.202 | cost per task Best 0.015824666666666667 vs A 0.1723232 |
| P3.4 | 0.70 | not scored | – | conditional on several router workers; one Pi process per trial. 429s seen: 0 |
| P4.1 | 0.30 | not scored | – | conditional on adding a timeout retry: not added |
| P4.2 | 0.95 | yes | 0.003 | duplicate provider response ids: 0 |

**Brier score: 0.2036** over 11 scored predictions (0.25 = always guessing 0.5). The conditional predictions whose condition never came up (P1.1, P2.4, P3.4, P4.1) and the two cache-write predictions (P3.1, P3.2), which had no data, are not scored: Gemini caches implicitly and reports no cache writes, and no task switched more than once. Every Best task had a fair trial in the end (re-runs after machine or network failures are listed in RESULTS.md).
<!-- BRIER:END -->

## Failures seen, mapped to scenarios

| # | What failed | Where (trace / run file) | Scenario it matches | Predicted? |
|---|---|---|---|---|
| F1 | **Best, copier: a step-up was rejected by the target model and the task ended.** Calls 0–7 ran on mid (Gemini 3.1 Flash Lite). At call 8, R5 stepped up to strong (signal `no_progress`: 8 turns without an edit). Google answered `400 Function call is missing a thought_signature`. R11 classed the 400 as `other` and gave up, so the error went back to Pi, which stopped. Reward 0. | `traces/copier-org__copier-2646__P9T6jsx.jsonl` line 11 (call 8) | None directly (see "no matching scenario"). The shape matches `retired-fallback`: the escalation target errors and nothing falls back. | No |
| F2 | **Best, ytmusicapi: the same failure.** Mid for calls 0–7, R5 step-up at call 8, 400 missing thought signature, task over. Reward 0. | `traces/sigma67__ytmusicapi-909_interfac__PTGXRRu.jsonl` line 11 | As F1 | No |
| F3 | **Best, hermes-webui: the same failure.** Mid for calls 0–7, R5 step-up at call 8, 400, task over. Reward 0. | `traces/nesquena__hermes-webui-330_inter__R5gamCj.jsonl` line 11 | As F1 | No |
| F4 | **Best, fusesoc: the same failure, through a different signal.** Mid for calls 0–9, R5 step-up at call 10 (signal `failed_commands`), 400, task over. Reward 0. A passed this task. | `traces/olofk__fusesoc-776_interface__3oCoiDY.jsonl` (call 10) | As F1 | No |
| F5 | **Best, pyinfra: the same failure, through a third signal.** Mid for calls 0–7, R5 step-up at call 8 (signal `same_file_edited_repeatedly`), 400, task over. Reward 0. A passed this task. | `traces/pyinfra-dev__pyinfra-1679_interf__qTR4gqQ.jsonl` (call 8) | As F1 | No |
| F6 | **R11 has no "retry on the previous model" path.** All five 400s were final after one attempt. The transport layer only falls back to *another provider*, and in policy 2.1.0 both session tiers are on Google, so a routed call has nowhere to go. | `extension/transport.ts` `nextAction()`; `transport.attempts` in each F1–F5 record | `retired-fallback` (no working fallback after a model error) | Partly: P1.1 predicted that "every task that escalates to [a broken target] scores reward 0", conditional on a retired id. The condition did not arise, but the outcome it describes happened through a different error. |
| F7 | **A, copier: Pi hit Harbor's 50-minute agent limit (AgentTimeoutError).** Because the trial was cut off, Harbor copied back no Pi session, no `calls.jsonl` and no receipt. The pass/fail counts (reward 0); the cost is unknown and counted as $0, so A's spend is understated. | `runs/A/copier-org__copier-2646/copier-org__copier-2646__My3HNVc/summary.json` | None (A is pinned; this is a gap in logging, KNOWN_GAPS 31) | No |

## Misses explained

For each prediction that scored badly (|p − o| ≥ 0.5), why it went the other way:

- **H never-escalated (p = 0.55, did not happen).** We expected the step-up signal to go missing quietly. It did the opposite: R5 fired on every Best task (5 of 5), at call 8 or 10, on three different signals (`no_progress` three times, then `failed_commands` and `same_file_edited_repeatedly`). The escalation was decided and sent. What failed was the call to the strong model (F1–F5). The scored outcome is 0, but the user-visible effect was the same as never escalating, only worse: the task ended instead of carrying on with the cheap model.
- **P2.1 (p = 0.80, did not happen): "the cheap-only config solves fewer than half as many tasks as the strong one."** A and B both passed 2 of 5. The prediction was written for a Haiku 4.5 vs Sonnet 4.6 pool. Policy 2.1.0's pool was set by money (a free Google tier plus a $5 Anthropic credit), not by capability. Its "strong" tier (Gemini 3.5 Flash Lite) is ranked by price, and it is not clearly stronger than Claude Haiku 5.5. The plugin's tier names are price ranks, and this pool has no real capability gap to exploit.
- **P2.2 (p = 0.65, did not happen): "at least 30% of cheap-config failures end with no file edited."** B failed 3 tasks and edited files in all 3. The "gave up" signature came from Haiku 4.5 on the interim harness. Haiku 5.5 keeps working until it believes it is done.
- **P2.3 (p = 0.70, did not happen): "escalation recovers at least one task the cheap config failed."** No Best task was recovered, because every step-up ended the task (F1–F5). This miss comes from the defect, not from the escalation idea: we have no fair measurement of escalation at all.

## Failures with no matching scenario

- **A model switch that the target model rejects (F1–F5).** Gemini 3 requires the *thought signature* that comes with each earlier function call to be sent back. When the model id changes, pi-ai's `transformMessages()` turns the other model's thinking into plain text and drops the signatures, so the target model answers 400. The start-up check (one call per model, P1.3) cannot catch this, because its call has no earlier function calls. The smoke run never switched, so this was found only in the held-out runs, after the freeze. **New scenario suggested: "context the target model needs is lost in a switch".** Test it by running one switch with tool history in the start-up check, and by giving R11 a "retry once on the previous model" action for any 4xx on a call that switched.
