# KNOWN GAPS

Every gap we know of, including small ones. If a grader finds something that is not on this list, we missed it.

## Evidence and statistics
1. **One trial per task per config (pass^1).** We did not measure pass^k for k > 1. A single pass or fail per task doesn't show how reliable it is, and agents vary from run to run.
2. **20 held-out tasks is a small sample.** An exact McNemar test needs about 6 one-sided discordant tasks (30 points) before a pass-rate drop counts as significant. Smaller quality drops are **not** ruled out, and RESULTS.md says so next to the numbers.
3. **The graders are SWE-rebench's own repository tests.** We did not validate them against people. A passing test is a check that the builder did not write (verification), but it can miss what the issue author actually needed.
4. **The interim "config A" is now config B.** In PREDICTIONS.md (written 9 Dec), "config A" meant the cheap-only setup. The Final brief uses A = strongest and B = cheapest. `scripts/check_predictions.py` scores those predictions against B and says so.

## Router
5. **Engine 2's weights were set by hand and not fitted.** They mirror engine 1. `scripts/fit_engine2.py` was planned but not written, so engine 2 is "a small model" in form only.
6. **Token counts before a call are estimated as characters ÷ 4.** The provider's real count is logged afterwards (`estimate_check`). Images are not counted.
7. **Some cache facts are hard-coded in `switchcost.ts`:** the 5-minute TTL, the minimum cacheable size (Haiku 4.5 4,096, otherwise 1,024), and OpenAI's caching treated as automatic with no write premium. If a provider changes these, the estimate drifts until we update the code. Anthropic's 1-hour cache option is not modelled.
8. **The output-token estimate** is the average of the last 5 calls, or 800 on the first call. This is the largest source of estimate error in the fake-provider tests.
9. **The model decides whether sub-tasks happen.** Level 2 routing only runs if the main model calls `delegate_subtask`. If it rarely does, the held-out runs say little about level 2. RESULTS.md counts sub-task calls.
10. **Floors match words in paths** (`payment`, `auth/`, ...). A sensitive file with an unrelated name is missed. A harmless path containing one of the words triggers the floor and costs more. Floors from task text apply only to directory names (`payments/`, `auth/`).
11. **The cost ceiling is checked before each call**, so one call can push a task past $0.50. Floors override the ceiling on purpose.
12. **The start-up check costs a little** (one tiny call per model per task). It is reported separately in RESULTS.md and excluded from the per-task totals.
13. **Compaction summaries run on the mid tier** whatever the session tier is. A weaker summary could hurt later turns. We did not measure this.
14. **Failed sub-tasks** (timeout or no answer) return an error text to the parent, with no automatic retry on a stronger tier.
15. **Pi's own auto-retry** sends a retried call through the router again, so a retry appears as a new decision record. It is not merged with the failed attempt.

## Platform
16. **Pinned to Pi 0.73.1.** The extension imports `@mariozechner/pi-ai`. From Pi 0.74.0 the packages are `@earendil-works/...`, so the imports must be renamed. `routed/auto` also depends on `pi.registerProvider({ streamSimple })` and on pi-ai's `transformMessages` behaving as it does in 0.73.1.
17. **Mid-run `setModel` was tested with a fake provider here** (`probes/results/`). The same probe on a real free-tier run (see RUN-STEPS) gives the live confirmation. If that run was not done, this finding rests on the source code and the fake-provider probe.
18. **`/route` output in Harbor runs.** Harbor runs Pi in print mode, so the engineer-facing `/route` was exercised locally (fake provider and an interactive session) and not inside Harbor. Harbor runs show the receipt and the decision records.
19. **Latency includes the container's network path** to the provider, measured from just before the request to the end of the stream.
20. **The receipt's "cost if pinned to A"** re-prices the *same* tokens at A's model. A's model would not have produced the same turns. The real comparison is config A's own run.
21. **The first-call tier comes from task-text features.** A prompt injection in the ticket can move the engine's advice up or down between mid and strong (as in the Jev injection report). Floors cannot be lowered by text, but text *can* push a non-sensitive task to the cheaper tier on its first call.

## Things to keep honest
22. Tuning runs (non-held-out tasks) are in `runs/` only if they were collected, and they are excluded from RESULTS.md.
23. Any re-run of a held-out task (for example after a Docker failure) is listed under "Re-runs" in RESULTS.md, and the latest trial counts.
24. **Only part of the spend is real money.** Google calls (strong and mid tiers, all of config A, Best's main session) used the AI Studio free tier and cost $0; their costs in RESULTS.md are reference spend (provider-reported tokens times published prices, checked 12 Dec 2026), not invoices. Claude Haiku 5.5 calls (all of config B, Best's cheap sub-tasks) were billed to a $5 Anthropic credit. Gemini 3.1 Flash Lite's price comes from Pi 0.73.1's registry. Gemini 3.5 Flash Lite's price ($0.30 / $2.50) was read from Google's pricing page through a summarising fetch tool, not quoted verbatim, and typed into `policy/pi-models.json`; if it is wrong, the A/B input gap (3.0×, exactly at the 3× line) is wrong too.
25. **Two models are newer than Pi 0.73.1.** Gemini 3.5 Flash Lite and Claude Haiku 5.5 are added through Pi's `models.json`. Haiku 5.5 is declared `reasoning: false` on purpose: Pi 0.73.1 would send a fixed thinking budget (`budget_tokens`), which Haiku 5.5 rejects; with no thinking field Haiku uses its default adaptive thinking, so its thinking depth is not set by our policy's `effort`. Haiku 5.5 bills $0.50 / $2.50 for prompts over 100K tokens; Pi's price table has one rate, so reference spend under-counts those calls.
26. **Free-tier limits are per day and may change.** The AI Studio dashboard (12 Dec 2026) shows 500 requests/day and 250K input tokens/minute per project for each Flash Lite model, and 20/day for Gemini 4 Hydrogen, which is why policy 2.1.0 replaced 2.0.0's pool. Rate-limit waits are counted in latency and wall-clock time. If a daily quota or the $5 Anthropic credit runs out mid-run, the remaining tasks of that config fail; RESULTS.md counts those failures as R11 events, and we report them; we don't re-run them as passes.
27. **Google's cache window is assumed, and there is no cross-provider fallback.** Implicit caching has no published TTL or minimum size for the Flash Lite models; we model 5 minutes and 1,024 tokens, so switch-cost estimates on the session tiers are less certain than for Anthropic. Both session tiers are on Google, so R11's provider fallback (keys used up → another provider) has no target in 2.1.0; the error goes back to Pi. A fallback from one Flash Lite model to the other (separate quotas) would help, but R11 only falls back across providers.
28. **The switch-cost model overestimates Google's cache hits.** It assumes the whole previous prompt is cached while the cache is warm. Google's implicit cache covers only part of it: on the 12 Dec smoke run of config A, replaying A's own calls through the model gave $0.237 against $0.334 billed (29% low). The receipt's "ESTIMATE pinned to A" therefore counts calls that A's model actually served at their billed cost and models only the other calls; per-decision `estimate` vs `actual_usage` drift is reported in RESULTS.md.
29. **Key rotation is per process.** Each Harbor trial starts again at key 1. A daily-quota key costs one failed request per trial before the router moves on to key 2.
30. **Sub-task children have no transport layer.** They run Pi without extensions, so a 429 in a sub-task is handled only by Pi's own retry.
