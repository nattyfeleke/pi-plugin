# CLAIMS

Each claim has a confidence and the file that backs it. **High** means we checked it directly and would be surprised if it were wrong. **Medium** means the evidence supports it, but only under the conditions stated. **Low** means the claim is plausible but our evidence is thin. Claims about the held-out runs hold **only for these 5 tasks, one fair trial each**. Nothing here generalises beyond them.

## Claims about the plugin (checked by tests and source)

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C1 | In Pi 0.73.1, `pi.setModel()` during an agent run does not change the model of the next LLM call in that run. It applies from the next prompt. | High for 0.73.1 (source + probe); not checked on other versions | `probes/results/setmodel-probe-fake-provider.jsonl`; pi-agent-core 0.73.1 `dist/agent.js` `createLoopConfig()`; DESIGN §1 |
| C2 | The router's model choice takes effect at the very next LLM call. | High | All 5 held-out switches (FAILURES F1–F5): the switching call's request went to `gemini-3.5-flash-lite` (`transport.attempts[0].model`), and the 400 came from that model. The 400 itself proves the request reached the new model. |
| C3 | No engine answer and no task text can end a decision below a floor (R3). | High for the listed path words; see KNOWN_GAPS 10 for paths without them | `tests/unit.test.ts` "R3 floor"; `extension/policy.ts` (R3 runs last) |
| C4 | The two engines swap with no change to policy code. | High | `policy.json` `engine`; `tests/unit.test.ts` "engines share one interface" |
| C5 | Every rule in POLICY.md (R1–R11) has code behind it, and the code applies no rule that POLICY.md leaves out. | High | `extension/policy.ts` (rule ids in `rules_checked`); `extension/index.ts` for R1 and R2 at start-up; `extension/transport.ts` `classify()`/`nextAction()` for R11 |
| C6 | The plugin does not rewrite Pi's requests outside sub-task specs. | High | `extension/index.ts` forwards Pi's `context` object to pi-ai unchanged; `before_provider_request` returns `undefined` |
| C7 | The switch-cost model reproduces the brief's worked example (staying 3,000 vs switching 15,000 token-equivalents, 5× dearer). | High | `tests/unit.test.ts` "brief's worked example" |
| C8 | Compaction is treated as a cache reset. | High (code); medium (behaviour), because compaction may not happen on short SWE-rebench tasks | `session_compact` handler in `index.ts`; `tests/unit.test.ts` "compaction makes the cache cold" |
| C9 | The plugin was loaded in every fairly run Best trial. | High | The `routed-harness.startup.v1` record is line 1 of every fair Best trace. collect.py flags only the trials where agent setup failed before Pi started (`runs/infra_failures.json`). |

## Claims about the held-out results (filled in from RESULTS.md after the runs)

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| R1 | **Best (v1.0-frozen routing) did worse than A:** it passed 0 of 5, against A's 2 of 5. Every Best task switched model once (5 of 5), and every switch ended the task with a 400, because of one defect (FAILURES F1–F5). A passed 2 tasks that Best failed (pyinfra, fusesoc), and Best passed none that A failed. With 5 tasks this is not statistically significant (exact McNemar p = 0.500). The defect is deterministic and reproduced on every switch, so we hold the claim on mechanism, not on the p-value. | High that the defect exists and ends every switching task; low for any pass-rate figure | RESULTS.md "Paired comparison" and "Per task"; FAILURES F1–F5 |
| R2 | **A and B passed the same number of tasks (2 of 5 each), on different tasks.** B (Claude Haiku 5.5) did it for $0.107 billed in total. A (Gemini 3.5 Flash Lite, free tier) did it for $0.86 of reference spend, which was $0 actually paid, and that excludes copier, whose cost is unknown. | Medium for the cost ratio (about 8×); low for "equal quality" (one discordant task each way, p = 1.0) | RESULTS.md main table |
| R3 | **Best's low cost per task is not a saving.** Best's tasks were cheap ($0.016 reference spend per fairly run task) because they ended at call 9–11, not because routing chose well. Best's cache hit rate (61.9%) is lower than A's (91.7%) for the same reason: short sessions never warm the cache. | High | RESULTS.md main table; trace lengths |
| R4 | **The switch-cost estimates track reported usage on calls that stay (median absolute error $0.0005 per call), but say nothing useful about the switches.** All 5 switched calls were rejected and billed $0, against an estimate of $0.004–$0.013. 87% of all estimate error comes from the input side: the prompt-size estimate was low on 34 of 47 calls. | Medium (47 calls, 5 tasks) | RESULTS.md "Switch-cost estimates" |

## Our weakest claim

R2's "A and B are equally good". Each passed 2 tasks, but they passed *different* tasks (A pyinfra and fusesoc, B copier and fusesoc), and on 5 tasks one task is 20 points. A test this size cannot tell a 0-point gap from a 40-point gap in either direction. The cost ratio is solid, because it comes from billed tokens. The quality comparison is not.
