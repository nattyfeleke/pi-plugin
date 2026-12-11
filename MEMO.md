# MEMO: Should Copperline route its Pi sessions?

**To:** VP of Engineering, Copperline · **From:** Tooling team (Nati) · **Date:** 12 Dec 2026

> Status: *draft. The recommendation and every number are filled in from RESULTS.md on Saturday. Nothing below is final until then.*

## Recommendation

*(One sentence the results support. One of: "Turn routing on for X, keep it off for Y"; "Do not route yet: on these 20 tasks it saved $N but cost M tasks"; or "Route only sub-tasks".)*

## What routing saved and what it cost, on 20 held-out SWE-rebench tasks

| | Pinned to Gemini 3.5 Flash Lite (config A) | Routed (Best) |
|---|---|---|
| Tasks solved | | |
| Cost per solved task | | |
| Total cost | | |
| Median time per task | | |

*(Two sentences: where routing did worse, named task by task, and what 20 tasks can and cannot show. For example: "a drop smaller than 30 points would not show up in a test this size".)*

## What an engineer will see

- Pi's footer shows the real model on every call.
- `/route` lists the last decisions in plain words, for example: *"#14 switched gemini-3.1-flash-lite-preview → gemini-3.5-flash-lite [R5 step_up]: 2 failed commands in the last 6 tool results; staying est $0.002, switching est $0.006."*
- Every task ends with a receipt: model mix, cost, cache hit rate, and an estimate of what the same work would have cost pinned to Gemini 3.5 Flash Lite (config A). Google calls are free-tier ($0); Claude Haiku 5.5 calls are billed. All costs shown are reference spend at published prices.
- Sensitive code (`payments/`, `auth/`, ...) always runs on the strong model, whatever the router thinks.

## How to turn it off

Type `/route off` in Pi. Routing stops and Pi stays on Gemini 3.5 Flash Lite. To turn it off for everyone, set `"routing_enabled": false` in `policy/policy.json`, or set `ROUTER_OFF=1`. The policy is one versioned file a non-engineer can read ([POLICY.md](POLICY.md)).
