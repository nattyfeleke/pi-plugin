# CLAIMS

Each claim has a confidence and the file that backs it. **High** means we checked it directly and would be surprised if it were wrong. **Medium** means the evidence supports it, but only under the conditions stated. **Low** means the claim is plausible but our evidence is thin. Claims about the held-out runs hold **only for these 20 tasks, one trial each**. Nothing here generalises beyond them.

## Claims about the plugin (checked by tests and source)

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C1 | In Pi 0.73.1, `pi.setModel()` during an agent run does not change the model of the next LLM call in that run. It applies from the next prompt. | High for 0.73.1 (source + probe); not checked on other versions | `probes/results/setmodel-probe-fake-provider.jsonl`; pi-agent-core 0.73.1 `dist/agent.js` `createLoopConfig()`; DESIGN §1 |
| C2 | The router's model choice takes effect at the very next LLM call. | High | Consecutive records in `traces/*.jsonl` where `policy.decision.model` changes and `actual_usage` shows the new model's cache write on that call |
| C3 | No engine answer and no task text can end a decision below a floor (R3). | High for the listed path words; see KNOWN_GAPS 10 for paths without them | `tests/unit.test.ts` "R3 floor"; `extension/policy.ts` (R3 runs last) |
| C4 | The two engines swap with no change to policy code. | High | `policy.json` `engine`; `tests/unit.test.ts` "engines share one interface" |
| C5 | Every rule in POLICY.md (R1–R10) has code behind it, and the code applies no rule that POLICY.md leaves out. | High | `extension/policy.ts` (rule ids in `rules_checked`); `extension/index.ts` for R1 and R2 at start-up |
| C6 | The plugin does not rewrite Pi's requests outside sub-task specs. | High | `extension/index.ts` forwards Pi's `context` object to pi-ai unchanged; `before_provider_request` returns `undefined` |
| C7 | The switch-cost model reproduces the brief's worked example (staying 3,000 vs switching 15,000 token-equivalents, 5× dearer). | High | `tests/unit.test.ts` "brief's worked example" |
| C8 | Compaction is treated as a cache reset. | High (code); medium (behaviour), because compaction may not happen on short SWE-rebench tasks | `session_compact` handler in `index.ts`; `tests/unit.test.ts` "compaction makes the cache cold" |
| C9 | The plugin was loaded in every Best Harbor run. | Fill in from collect.py's output | `routed-harness.startup.v1` record at the top of each `traces/*.jsonl` |

## Claims about the held-out results (filled in from RESULTS.md after the runs)

<!-- Each row: the claim, a confidence the 20-task run supports, the file/row in RESULTS.md. -->
| # | Claim | Confidence | Evidence |
|---|---|---|---|
| R1 | *(pass rate of Best vs A, with the McNemar p and the CI from RESULTS.md)* | | RESULTS.md "Paired comparison" |
| R2 | *(cost per passed task, Best vs A)* | | RESULTS.md main table |
| R3 | *(cache hit rate and switches)* | | RESULTS.md main table; traces |
| R4 | *(how far the estimates drifted from reported usage: median absolute error of `estimate_check`)* | | `traces/*.jsonl` |

## Our weakest claim

*(Filled in after the runs. Most likely the pass-rate claim: with 20 tasks and one trial each, "no detectable drop" does not mean "no drop".)*
