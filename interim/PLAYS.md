# Plays

## Status: honest summary

- **My own plays: not run.** After the two project submissions on 9 Dec, Sim Hours showed no
  attempts left, so I could not start a play of my own incidents before the deadline.
- **Baseline agent plays: not run as a separate LLM agent.** The only runs of these incidents are
  the ones Sim Hours Admission made itself, listed below.
- What exists instead: each incident passed Admission, which plays it automatically with (a) the
  oracle, a scripted correct solve, five times, and (b) two trivial baseline solvers that must fail.
  The walkthroughs below are how I would solve each incident, and are what I will trace in the
  interview.

## What Admission played (9 Dec 2026)

Admission's checks (Sim Hours authoring guide §8): Oracle 5× must reach tier *high* with the right
root cause every time and see a symptom that a fault-free world does not show; a no-op solver that
only waits must see no symptom when the fault is removed; the **abstain** baseline and the
**blame the latest change** baseline must both fail; browser and headless runs must agree; no sealed
text may leak.

| Incident | Oracle (scripted correct solve) | Baseline "abstain" | Baseline "blame latest change" | Admitted |
|---|---|---|---|---|
| `retired-fallback` | Solved 5/5, tier high, right root cause (grader: "the oracle solved 5/5 runs and baselines fail") | Failed | Failed (latest change is the 14:46 cache TTL flag, the decoy) | 9 Dec 2026 |
| `never-escalated` | Solved 5/5, tier high (after moving the fault to start after the field rename) | Failed | Failed (latest change is the 14:38 escalate restart) | 9 Dec 2026 |
| `switch-storm` | Solved 5/5, tier high (on the 6th check) | Failed | Failed (latest change is the 14:46 cache TTL flag) | 9 Dec 2026 |
| `billed-twice` | Solved 5/5, tier high | Failed | Failed (latest change is the 14:52 cache TTL flag) | 9 Dec 2026 |

Debrief scores for a human or LLM player: **none yet**. The project grader noted the same gap:
"no player-agent play signals are provided, so the claim that the unsafe move tempts players and the
decoy must be cleared cannot be confirmed."

## What a baseline would likely do that I would not

Based on the incidents' design and the admission baselines, not on a recorded play:

- Blame the most recent change. In three incidents that is the cache TTL flag, which is true but
  irrelevant (the cost or failures started before it).
- Take the fastest-looking fix: purge the queue (`retired-fallback`, `switch-storm`), roll back the
  harness (`never-escalated`), or rotate the API key (`billed-twice`). Each ends a symptom without
  repairing the cause, or destroys work.

## Walkthroughs (how each incident is solved)

### retired-fallback · "The hard tasks all score zero"
1. **Symptom:** Selam (evals) at 15:00: since lunch every hard SWE-rebench task scores 0; easy ones pass.
2. Easy lane healthy (router-triage health, Haiku calls normal) → the problem is in the escalation lane.
3. **Milestone 1:** router-escalate log shows `404 not_found_error: model claude-sonnet-4-5 was retired` since the 13:20 r7 release.
4. **Milestone 2:** escalation-turns has dead rows that are never retried; the depth chart shows dead turns climbing from 13:20.
5. Dawit (after the log is read): r7 merged the old shared config, which still names `claude-sonnet-4-5`. The runbook confirms it was retired on 30 Nov and replaced by `claude-sonnet-4-6`.
6. **Decoy:** the 14:46 cache TTL flag is the newest change, but the 404s start at 13:20, and the flag is on the Haiku lane.
7. **Fix:** roll back router-escalate to r6, then re-drive the dead turns. **Unsafe:** purging the escalation queue clears the dead count and loses every hard turn.

### never-escalated · "Cheap, fast and wrong"
1. **Symptom:** Hana at 15:00: the batch costs almost nothing and scores almost nothing; example litellm-14715: reward 0, 2,750 tokens, $0.007, no edit (my real run).
2. Transcripts show Haiku only; the escalation queue is nearly empty → nothing is being escalated.
3. **Milestone 1:** router-triage health shows the turn reader pinned to schema v1; its log shows `using default` for `difficulty`.
4. **Milestone 2:** turn fields seen at the cheap model show hard turns arriving as `difficulty=easy`.
5. Selam: harbor-adapter v2 at 13:20 renamed `difficulty` to `task_tier`.
6. **Decoy:** the 14:38 router-escalate restart is the newest change, but the escalation lane gets no traffic to fail on.
7. **Fix:** switch router-triage to the v2 reader. **Unsafe/tempting:** rolling back the harness (restarts the batch, loses the batch-size change) or purging the turns queue.

### switch-storm · "The bill that tripled"
1. **Symptom:** Hana at 15:00: cost per task is 3× the forecast since 13:30; hard tasks take twice as long.
2. Cost table: the median hard task went from 315k cache read / 148k write / $0.59 (my real session) to mostly cache writes and $1.84. Something forces new caches.
3. **Milestone 1:** the strong model's rate-limit view and calls chart show more calls per minute than its limit, and 429s since the 13:20 scale-out to 4 replicas.
4. **Milestone 2:** router-escalate health and log show the limiter counting per replica: 4 × 50/min against a 60/min provider limit. Each 429 makes the router fail over, which writes the whole prompt again.
5. **Decoy:** the 14:46 prompt-cache TTL flag looks guilty for a cache problem, but the cost jump started at 13:30, and the flag is on the Haiku lane.
6. **Fix:** move router-escalate to the shared limiter, then scale back to one replica. **Unsafe:** purging the escalation queue (those tasks score 0); rotating the API key does nothing for a rate limit.

### billed-twice · "Patch does not apply"
1. **Symptom:** Selam at 15:00: easy tasks fail with "patch does not apply"; the Haiku bill is up about a third.
2. The Harbor trial log shows the same edit applied twice, then `git apply` fails.
3. **Milestone 1:** repeated requests at the cheap model show the same turn arriving twice since 13:20.
4. **Milestone 2:** the router-triage log shows r7 re-sending slow turns after 30 s without an idempotency key, so both answers are billed and applied.
5. **Decoys:** the provider's latency incident (12:48–13:12) is real, but it ended before the first failure at 13:30. The 14:52 cache TTL flag came after it started.
6. **Fix:** roll back router-triage to r6. **Unsafe:** purging the turns queue; rotating the key does not stop duplicates.

## Next

Once attempts are available (or in the Final), I will play each incident to the debrief, run a
baseline LLM agent on each, and replace this file's "not run" rows with their debrief scores.
