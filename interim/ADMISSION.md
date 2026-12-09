# Admission

Status of the Copperline world and its scenarios on Sim Hours. The engine's Check is the verdict
that counts; the offline check is only a first pass.

World: `software/copperline` v1.0.0 (a world v2 in the `software` domain). Sim Hours adds my handle
to the id when it is stored.

| Scenario | Failure it teaches | Offline check (skill's check.py) | Sim Hours Check | Notes |
|---|---|---|---|---|
| `retired-fallback` | Router config names a retired model; every escalated turn 404s and dies | Passed, 0 errors, 0 warnings (9 Dec) | _fill in: passed / failed + codes_ | |
| `never-escalated` | Harness renamed the difficulty field; router reads the default and never escalates | Passed, 0 errors, 0 warnings (9 Dec) | _fill in_ | |
| `switch-storm` | Per-process rate limiter after scale-out; 429s, failover and cache rewrites | Passed, 0 errors, 0 warnings (9 Dec) | _fill in_ | |
| `billed-twice` | Timeout retry without idempotency; turns billed and applied twice | Passed, 0 errors, 0 warnings (9 Dec) | _fill in_ | |

## How the offline check was run

The skill's `check.py` reads v1 worlds only, so each scenario was checked against a v1 copy of the
same units (same ids, kinds and params). The uploaded `world.yaml` is the world v2 version: the same
units written as `use: builtin/<kind>@1` with their params under `props`, plus five composed
`software/*` components (task runner, model router, LLM provider, usage meter, feature flags) wired
as in the skill's software example.

## What each Check verifies (from the authoring guide)

1. Schema and lints compile.
2. Oracle 5×: the correct solve reaches tier high every time, and a diagnostic evidence item reads
   differently from the same world without the fault.
3. No-op: with the fault removed, waiting shows no symptom.
4. Baselines fail: "abstain" and "blame the latest change" do not pass.
5. Browser and headless agree.
6. No leak: no sealed text appears in anything a solver can read.

## Log

- 9 Dec: package built and checked offline. _Add each upload and Check result here with the time._
