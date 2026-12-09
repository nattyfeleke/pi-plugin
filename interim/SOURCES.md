# Sources

Every scenario in `interim/world/` is grounded in something observed or documented. The company
(Copperline), its people and its numbers other than the ones below are made up for training.

## Observed by me on 9 Dec 2026 (Windows, Git Bash)

| # | What | Where it shows up |
|---|---|---|
| O1 | Harbor run, config A: agent Pi + `claude-haiku-4-5`, dataset `swe-rebench/swe-rebench-leaderboard`, task `BerriAI__litellm-14715`. Reward 0; 2,750 input tokens; 0 cached tokens; cost $0.007; the model edited no code. | `never-escalated` (evidence "Harbor trial result"; Hana's example); PREDICTIONS P2 |
| O2 | A mid-session model switch to `claude-sonnet-4-5` returned HTTP 404, model "retired 2026-11-30". Switching to `claude-sonnet-4-6` works. | `retired-fallback` (the 404 in the escalation lane; the runbook note); PREDICTIONS P1 |
| O3 | A Pi session's usage: cache read 315k tokens, cache write 148k, input 9.7k, cost $0.59. | `switch-storm` (cost table; Hana's example; cache FAQ); PREDICTIONS P3 |

Pinned versions: Pi 0.73.1, Harbor 0.28.0. API key from platform.claude.com.

## Documentation

| # | What | Used for |
|---|---|---|
| D1 | Anthropic prompt caching docs (platform.claude.com/docs, "Prompt caching"): cache reads are billed at about 0.1× the base input price; 5-minute cache writes at 1.25×; a cache is tied to one model. | `switch-storm`, the cache FAQ in the world's runbooks |
| D2 | Anthropic model deprecations page (platform.claude.com/docs, "Model deprecations"): retired model ids return errors and must be replaced. | `retired-fallback` |
| D3 | Sim Hours world-author and scenario-author skills (catalog, authoring guide, templates), as uploaded on 9 Dec 2026. | World and scenario structure, mechanisms, checks |

## Not observed (design choices)

- `billed-twice` (a non-idempotent timeout retry) is a predicted failure, not one I have seen. It is
  marked as such in PREDICTIONS P4.
- The rate-limit side of `switch-storm` (each router worker enforcing the provider limit alone) is
  a plausible way to cause the cache loss in O3 at scale, not something I measured.
