# Admission

Status of the Copperline world and its four scenarios on Sim Hours (9 Dec 2026). The engine's
Check is the verdict that counts. The skill's `check.py` was only used as a first pass offline.

World: `software/copperline` v1.0.0, a world v2 in the `software` domain. Sim Hours stores it with
my handle added to the id. It has 15 components: 5 composed `software/*` components (task runner,
model router, LLM provider, usage meter, feature flags) and 10 built-in units (harness adapter,
two queues, two router workers, two model endpoints, a trace log, runbooks, a change log).

## Scenarios

| Scenario (title) | Failure it teaches | Sim Hours Admission | Date passed | Fixes needed before it passed |
|---|---|---|---|---|
| `retired-fallback` (The hard tasks all score zero) | Router config names a retired model; every escalated turn gets a 404 and dies | **Admitted** | 9 Dec 2026 | Keyword `404` had to be quoted as text (`schema.string_type`) |
| `never-escalated` (Cheap, fast and wrong) | Harness renamed the difficulty field; the router reads the default and never escalates | **Admitted** | 9 Dec 2026 | Fault started before the field rename, so the fix check passed at page time (`symptom_not_observed`). Moved the fault to start after the rename |
| `billed-twice` (Patch does not apply) | Timeout retry without idempotency; turns are billed and applied twice | **Admitted** | 9 Dec 2026 | None |
| `switch-storm` (The bill that tripled) | Per-replica rate limiter after scale-out; 429s, failover and cache rewrites | **Admitted** (on the 6th check) | 9 Dec 2026 | `404`/`429` quoting; `oracle_did_not_repair` twice (the provider limit was below one replica's rate); `oracle_not_submitted` (the wait ran past the scenario's end); `symptom_not_in_evidence` twice (the worker had no limiter for the fault to break, and the traffic burst ended before the page). Fixed by giving each replica a 50/min limiter, a 60/min provider limit and a second batch just before the page |

## Submissions and grades

| Attempt | Submitted (EAT) | Scenarios admitted | Grade | Realism (58%) | Sealed half (42%) |
|---|---|---|---|---|---|
| 1 | 9 Dec, 18:11 | 3 of 4 | **60 / 100** | 60 | 60 |
| 2 | 9 Dec, 19:26 | 4 of 4 | **48 / 100** | 40 | 60 |

Per-scenario scores in attempt 2: `retired-fallback` 60/60, `never-escalated` 60/60,
`billed-twice` 20/60, `switch-storm` 20/60 (realism / sealed half). Both grades are final, and the
newest one counts.

## What the grader said, and what I take from it

1. **Realism was not backed by agent-platform sources.** The research the grader found was about
   data warehouses and benchmark quality, not coding-agent platforms. `switch-storm` had "no evidence
   from kb, web". → `SOURCES.md` now maps every scenario to primary sources: Anthropic's
   deprecation, rate-limit, error and prompt-caching docs, the Pi and Harbor repos, the SWE-rebench
   paper and router research (RouteLLM, FrugalGPT, LiteLLM's router).
2. **The trails were linear.** Each scenario has one or two fix steps, and the evidence points fairly
   straight at the faulty component. → Next version: two plausible root causes that need different
   evidence to tell apart, and a decoy that has to be cleared with a reading, not just ignored.
3. **The unsafe moves and decoys were weak.** Purging a queue is too obviously wrong. → Next version:
   a tempting shortcut that looks like a fix (for example, raising the provider rate limit, or
   switching every turn to the strong model), honestly tagged.
4. **No play signals.** Only the oracle has played the scenarios so far. That will change once
   players run them.
5. **Lesson for the grade:** adding the fourth scenario (`switch-storm`) without sources lowered the
   realism average. One well-sourced scenario is worth more than an extra unsourced one.

## How the offline check was run

The skill's `check.py` reads v1 worlds only, so each scenario was checked against a v1 copy of the
same units (same ids, kinds and params). The uploaded `world.yaml` is the world v2 version of those
units, written as `use: builtin/<kind>@1` with their params under `props`, plus the composed
components.

`interim/world/` holds exactly the files loaded with Import & check: `world.yaml` and, per incident, `scenario.yaml` (public half), `sealed.yaml` and `rubric.yaml` (sealed half).
