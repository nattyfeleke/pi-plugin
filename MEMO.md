# MEMO: Should Copperline route its Pi sessions?

**To:** VP of Engineering, Copperline · **From:** Tooling team (Nati) · **Date:** 12 Dec 2026

## Recommendation

**Do not turn routing on yet. Run Pi pinned to one model, with the router installed in its off mode.** In our held-out test, routing passed 0 of 5 tasks against 2 of 5 for the pinned strong model. Every routed task that switched model (3 of 3) failed because of one defect: when the router moves a session between the two Gemini models, Google rejects the next call, and the task ends. The defect is understood and fixable (below). Routing should be tested again after the fix, on at least 20 tasks, before anyone relies on it.

## What routing saved and what it cost, on 5 held-out SWE-rebench tasks

| | Pinned to Gemini 3.5 Flash Lite (A) | Pinned to Claude Haiku 5.5 (B) | Routed (Best) |
|---|---|---|---|
| Tasks solved | 2 of 5 | 2 of 5 | 0 of 5 (3 run fairly, all ended by the defect; 2 could not be run because of network failures at setup) |
| Money actually billed | $0 (free tier) | $0.11 | $0 (free tier) |
| Cost at published prices, all tasks | $0.86 (plus one task with no record) | $0.11 | $0.05 (3 tasks) |
| Cost at published prices per solved task | $0.43 | $0.05 | none solved |
| Median time per task | 9.0 min | 3.9 min | 0.4 min (it stopped at the first switch) |

Routing's apparent cheapness is not a saving: its tasks were cheap because they ended at the first switch. Where it did worse, task by task: A solved pyinfra and fusesoc, and Best solved none. Five tasks are too few for any pass-rate difference to be statistically significant: one task is 20 points, so even a 5-to-0 split would not pass the usual test. The routing defect is not a sampling question, though. It happened on every switch.

**A side finding:** the cheap pinned model (B, Claude Haiku 5.5) solved as many tasks as the "strong" one, at about one-eighth of A's cost at published prices. On 5 tasks that is a hint, not a result. If Copperline pins today, B is the model to test first on its own tasks.

## Why routing failed, and the fix

Gemini 3 models require a "thought signature" from each earlier tool call to be sent back with the conversation. When the router changes model mid-task, the library we build on drops those signatures. The new model then rejects the call (HTTP 400), and the router's error handling treats a 400 as final. Two changes fix it: keep the signatures when both models are Gemini, and, on any rejected call right after a switch, retry once on the model that was serving. The plugin was frozen (tag `v1.0-frozen`, 12 Dec 01:26 EAT) before the held-out tasks were revealed, and changing it afterwards would invalidate the test, so the results above are for the frozen version. Details: [FAILURES.md](FAILURES.md), [KNOWN_GAPS.md](KNOWN_GAPS.md) item 34.

## What an engineer will see

- Pi's footer shows the real model on every call.
- `/route` lists the last decisions in plain words, for example: *"#8 switched gemini-3.1-flash-lite-preview → gemini-3.5-flash-lite [R5 step_up]: 8 turns without an edit; staying est $0.0011, switching est $0.0093."*
- Every task ends with a receipt: model mix, cost, cache hit rate, and an estimate of what the same work would have cost pinned to config A. Google calls are free tier ($0) and Claude Haiku 5.5 calls are billed. All costs shown are spend at published prices.
- Sensitive code (`payments/`, `auth/`, ...) always runs on the strong model, whatever the router thinks.

## How to turn it off

Type `/route off` in Pi. Routing stops and Pi stays on Gemini 3.5 Flash Lite. To turn it off for everyone, set `"routing_enabled": false` in `policy/policy.json`, or set `ROUTER_OFF=1`. The policy is one versioned file that a non-engineer can read ([POLICY.md](POLICY.md)).
