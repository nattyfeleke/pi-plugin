#!/usr/bin/env python3
"""Build RESULTS.md from runs/*/summary.jsonl and HELDOUT.md. No number is typed by hand.

    python scripts/results.py            # writes RESULTS.md
    python scripts/results.py --check    # only prints what is missing

Only ids listed in HELDOUT.md are reported, for configs A, B and best. If a task was run more
than once for a config, the LATEST trial counts, except that trials listed in runs/infra_failures.json
(hand-checked machine or network failures) are skipped when a fair trial exists; all are listed under "Re-runs".
Text you want kept goes in RESULTS.notes.md; it is appended unchanged.
"""
import json, random, re, statistics, sys
from math import comb
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIGS = ["A", "B", "best"]
ID_RE = re.compile(r"[A-Za-z0-9_.\-]+__[A-Za-z0-9_.\-]+?-\d+(?:_[A-Za-z]+)?(?![A-Za-z0-9_.\-])")  # e.g. owner__repo-123 or owner__repo-123_interface


def heldout_ids():
    f = ROOT / "HELDOUT.md"
    if not f.exists():
        sys.exit("HELDOUT.md not found")
    ids = []
    for line in f.read_text(encoding="utf-8").splitlines():
        if line.strip().startswith("#"):
            continue
        for m in ID_RE.findall(line):
            if m not in ids:
                ids.append(m)
    return ids


INFRA = json.loads((ROOT / "runs/infra_failures.json").read_text(encoding="utf-8"))["trials"] if (ROOT / "runs/infra_failures.json").exists() else {}


def pick(trials):
    fair = [r for r in trials if r["trial"] not in INFRA]
    return (fair or trials)[-1]


def load(label):
    f = ROOT / "runs" / label / "summary.jsonl"
    rows = [json.loads(l) for l in f.read_text(encoding="utf-8").splitlines() if l.strip()] if f.exists() else []
    by = {}
    for r in sorted(rows, key=lambda r: r.get("started_at") or ""):
        by.setdefault(r["task"], []).append(r)
    return by


def money(x):
    return "n/a" if x is None else f"${x:,.4f}"


def mcnemar_exact(b, c):
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    p = sum(comb(n, i) for i in range(0, k + 1)) / 2 ** n
    return min(1.0, 2 * p)


def boot_ci(pairs, seed=0, n=10000):
    rnd = random.Random(seed)
    diffs = []
    for _ in range(n):
        s = [pairs[rnd.randrange(len(pairs))] for _ in pairs]
        diffs.append(sum(b - a for a, b in s) / len(s))
    diffs.sort()
    return diffs[int(0.025 * n)], diffs[int(0.975 * n) - 1]


def main():
    ids = heldout_ids()
    data = {c: load(c) for c in CONFIGS}
    missing = [(c, i) for c in CONFIGS for i in ids if i not in data[c]]
    extra = sorted({t for c in CONFIGS for t in data[c] if t not in ids})
    if "--check" in sys.argv:
        print(f"{len(ids)} held-out ids. Missing runs: {missing or 'none'}")
        print(f"Runs on non-held-out tasks (ignored): {extra or 'none'}")
        return
    latest = {c: {i: pick(data[c][i]) for i in ids if i in data[c]} for c in CONFIGS}

    def agg(c):
        allrows = list(latest[c].values())
        rows = [r for r in allrows if r["trial"] not in INFRA]  # figures below cover fair trials only
        passed = sum(r["passed"] for r in rows)
        cost = sum(r["cost_usd"] for r in rows)
        split = {k: sum(r["cost_split_usd"][k] for r in rows) for k in ["cache_read", "cache_write", "input_uncached", "output"]}
        tok = {k: sum(r["tokens"][k] for r in rows) for k in ["input_uncached", "cache_read", "cache_write", "output"]}
        prompt = tok["input_uncached"] + tok["cache_read"] + tok["cache_write"]
        lat = [x for r in rows for x in (r.get("latencies_ms") or [])]
        walls = [r["agent_wall_s"] for r in rows if r.get("agent_wall_s") is not None]
        def actual(r):
            ms = r.get("models") or []
            return r["cost_usd"] if ms and all(m.startswith("anthropic/") for m in ms) else 0.0
        return {
            "actual": sum(actual(r) for r in rows),
            "mixed": sum(1 for r in rows if any(m.startswith("anthropic/") for m in (r.get("models") or [])) and not all(m.startswith("anthropic/") for m in r["models"])),
            "unknown": sum(1 for r in rows if not r.get("calls") and r["trial"] not in INFRA),
            "noinfra": sum(1 for r in allrows if r["trial"] in INFRA),
            "n": len(rows), "passed": passed, "cost": cost, "split": split,
            "cpp": cost / passed if passed else None,
            "cpp_split": {k: (v / passed if passed else None) for k, v in split.items()},
            "hit": tok["cache_read"] / prompt if prompt else None,
            "lat": statistics.median(lat) if lat else None,
            "wall_med": statistics.median(walls) if walls else None,
            "wall_mean": statistics.mean(walls) if walls else None,
            "switches": sum(r.get("switches", 0) for r in rows),
            "decision_ms": sum(r.get("router_decision_ms", 0) or 0 for r in rows),
            "startup": sum(r.get("startup_check_cost_usd", 0) or 0 for r in rows),
            "errors": sum(1 for r in rows if r.get("exception")),
            "est_A": sum(r.get("estimated_cost_if_pinned_to_A_usd") or 0 for r in rows),
            "tr": {k: sum((r.get("transport") or {}).get(k, 0) for r in rows) for k in ["failed_attempts", "rate_limit", "daily_quota", "minute_quota", "overloaded", "too_large", "other", "key_switches", "provider_fallbacks", "backoff_wait_s"]},
        }

    A = {c: agg(c) for c in CONFIGS}
    L = []
    L.append("# RESULTS: A, B and Best on the held-out tasks\n")
    L.append(f"Generated by `python scripts/results.py` from `runs/*/summary.jsonl` (built by `scripts/collect.py` from Harbor job folders). "
             f"Held-out ids: {len(ids)}, from HELDOUT.md. Every figure below is computed from those files; nothing is typed by hand.\n")
    if missing:
        L.append("**MISSING RUNS (must be fixed before submission):** " + ", ".join(f"{c}:{i}" for c, i in missing) + "\n")
    L.append("Configs: **A** = Pi 0.73.1 pinned to the strongest model (" + json.load(open(ROOT / "policy/policy.json"))["baseline_model_A"] + ", default effort). "
             "**B** = Pi pinned to the cheapest model in the pool. **Best** = Pi + Routed Harness (engine named in HELDOUT.md / POLICY.md).\n")
    L.append("## Main table\n")
    L.append("| Figure | A | B | Best |")
    L.append("|---|---|---|---|")
    row = lambda name, f: L.append(f"| {name} | " + " | ".join(f(A[c]) for c in CONFIGS) + " |")
    row("Tasks passed / held-out total", lambda a: f"{a['passed']} / {len(ids)}")
    row("Tasks with no fair trial (machine/network failure only)", lambda a: str(a["noinfra"]))
    row("Actual spend (money billed; Google calls are free tier)", lambda a: money(a["actual"]) + (f" + {a['mixed']} mixed-provider task(s)" if a["mixed"] else ""))
    row("Reference spend (tokens x published prices)", lambda a: money(a["cost"]))
    row("Trials with no usage record (timed out; cost unknown, counted as $0)", lambda a: str(a["unknown"]))
    row("Reference cost per passed task", lambda a: money(a["cpp"]))
    row("  of which cached input (cache reads)", lambda a: money(a["cpp_split"]["cache_read"]))
    row("  of which uncached input (incl. any cache-write premium)", lambda a: money(None if a["cpp"] is None else a["cpp_split"]["input_uncached"] + a["cpp_split"]["cache_write"]))
    row("  of which output", lambda a: money(a["cpp_split"]["output"]))
    row("Total reference spend per task (all fairly run tasks, passed or not)", lambda a: money(a["cost"] / a["n"] if a["n"] else None))
    row("Cache hit rate (cache-read tokens / all input tokens)", lambda a: "n/a" if a["hit"] is None else f"{a['hit']*100:.1f}%")
    row("Median latency per LLM call", lambda a: "n/a" if a["lat"] is None else f"{a['lat']/1000:.1f} s")
    row("Wall-clock per task, median (mean)", lambda a: "n/a" if a["wall_med"] is None else f"{a['wall_med']/60:.1f} min ({a['wall_mean']/60:.1f})")
    row("Router decision time, all tasks", lambda a: f"{a['decision_ms']/1000:.2f} s")
    row("Model switches (all tasks)", lambda a: str(a["switches"]))
    row("Trials ending in a Harbor error", lambda a: str(a["errors"]))
    row("R11: failed provider attempts (429 / daily quota / per-minute quota / 503 / 413 / other, e.g. 400)", lambda a: f"{a['tr']['failed_attempts']} ({a['tr']['rate_limit']} / {a['tr']['daily_quota']} / {a['tr'].get('minute_quota', 0)} / {a['tr']['overloaded']} / {a['tr']['too_large']} / {a['tr']['other']})")
    row("R11: key switches / provider fallbacks", lambda a: f"{a['tr']['key_switches']} / {a['tr']['provider_fallbacks']}")
    row("R11: time spent in backoff", lambda a: f"{a['tr']['backoff_wait_s']:.0f} s")
    L.append("")
    L.append(f"Start-up model check cost (Best only, not in the totals above): {money(A['best']['startup'])}. "
             f"Receipt ESTIMATE of Best's tokens repriced at A's model: {money(A['best']['est_A'])} (an estimate, not a run).\n")
    L.append("Actual spend: Google calls (strong and mid tiers, all of config A) used the AI Studio free tier and cost $0; "
             "Anthropic calls (Claude Haiku 5.5, the cheap tier: all of config B and Best's cheap calls) were billed, so for them reference spend is actual spend "
             "(except that prompts over 100K tokens are billed at the higher long-prompt rate, which Pi's single-rate price table under-counts). "
             "Reference spend = each call's provider-reported tokens x the published per-million-token prices in Pi's model registry and policy/pi-models.json "
             "(prices checked 12 Dec 2026). For Google calls it estimates what the same tokens would have cost on a paid plan; it is not money saved.\n")
    L.append("Definitions: reference cost per passed task = reference spend of the config on all held-out tasks / tasks passed. "
             "Wall-clock is Harbor's agent execution time and includes the router's own decision time. Latency is measured from just before the provider request to the end of the streamed answer.\n")

    # paired comparison with A
    L.append("## Paired comparison with A (same tasks)\n")
    L.append("| vs A | both pass | A only | other only | both fail | exact McNemar p | pass-rate difference, 95% bootstrap CI |")
    L.append("|---|---|---|---|---|---|---|")
    for c in ["B", "best"]:
        common = [i for i in ids if i in latest["A"] and i in latest[c] and latest["A"][i]["trial"] not in INFRA and latest[c][i]["trial"] not in INFRA]
        pa = [int(latest["A"][i]["passed"]) for i in common]
        pc = [int(latest[c][i]["passed"]) for i in common]
        bb = sum(1 for a, b in zip(pa, pc) if a and b); ao = sum(1 for a, b in zip(pa, pc) if a and not b)
        co = sum(1 for a, b in zip(pa, pc) if b and not a); ff = sum(1 for a, b in zip(pa, pc) if not a and not b)
        if common:
            lo, hi = boot_ci(list(zip(pa, pc)))
            diff = (sum(pc) - sum(pa)) / len(common)
            L.append(f"| {c} | {bb} | {ao} | {co} | {ff} | {mcnemar_exact(ao, co):.3f} | {diff*100:+.0f} pts [{lo*100:+.0f}, {hi*100:+.0f}] |")
    L.append("")
    if len(ids) < 6:
        L.append(f"With {len(ids)} tasks and one trial each, **no difference here can be statistically significant**: an exact two-sided McNemar test needs at least 6 discordant tasks, "
                 f"all in one direction, to reach p < 0.05, and there are only {len(ids)} tasks (even {len(ids)} of {len(ids)} gives p = {mcnemar_exact(len(ids), 0):.4f}). "
                 "One task is 20 points. Read the per-task table, not the percentages. Each task was run once (pass^1); pass^k for k > 1 was not measured.\n")
    else:
        L.append(f"With {len(ids)} tasks and one trial each, the smallest pass-rate drop this design can call significant is large: "
                 f"an exact McNemar test needs at least 6 discordant tasks all in one direction (6 of {len(ids)} = {6/len(ids)*100:.0f} points) to reach p < 0.05. "
                 "Smaller drops are not ruled out by these runs. Each task was run once (pass^1); pass^k for k > 1 was not measured.\n")

    # where best did worse
    L.append("## Where Best did worse than A\n")
    L.append("Paired rows use only tasks with a fair trial in both configs (see Re-runs).\n")
    worse = [i for i in ids if i in latest["A"] and i in latest["best"] and latest["A"][i]["passed"] and not latest["best"][i]["passed"]]
    better = [i for i in ids if i in latest["A"] and i in latest["best"] and latest["best"][i]["passed"] and not latest["A"][i]["passed"]]
    dearer = [i for i in ids if i in latest["A"] and i in latest["best"] and latest["A"][i].get("calls") and latest["best"][i]["cost_usd"] > latest["A"][i]["cost_usd"]]
    unknown_A = [i for i in ids if i in latest["A"] and not latest["A"][i].get("calls")]
    L.append(f"- Tasks A passed and Best failed ({len(worse)}): " + (", ".join(f"`{i}`" for i in worse) or "none"))
    L.append(f"- Tasks Best passed and A failed ({len(better)}): " + (", ".join(f"`{i}`" for i in better) or "none"))
    L.append(f"- Tasks where Best cost more than A ({len(dearer)}): " + (", ".join(f"`{i}` ({money(latest['best'][i]['cost_usd'])} vs {money(latest['A'][i]['cost_usd'])})" for i in dearer) or "none"))
    if unknown_A:
        L.append(f"- Cost comparison not possible (A's trial left no usage record): " + ", ".join(f"`{i}`" for i in unknown_A))
    if A["best"]["lat"] and A["A"]["lat"] and A["best"]["lat"] > A["A"]["lat"]:
        L.append(f"- Median call latency was higher for Best ({A['best']['lat']/1000:.1f} s vs {A['A']['lat']/1000:.1f} s).")
    if A["best"]["wall_med"] and A["A"]["wall_med"] and A["best"]["wall_med"] > A["A"]["wall_med"]:
        L.append(f"- Median wall-clock per task was higher for Best ({A['best']['wall_med']/60:.1f} min vs {A['A']['wall_med']/60:.1f} min).")
    L.append("")

    # per task
    L.append("## Per task\n")
    L.append("| Task | A reward | A cost | B reward | B cost | Best reward | Best cost | Best switches | Best models used |")
    L.append("|---|---|---|---|---|---|---|---|---|")
    for i in ids:
        cells = []
        for c in CONFIGS:
            r = latest[c].get(i)
            cells += ["MISSING", "-"] if r is None else (["not run (infra)", "-"] if r["trial"] in INFRA else [(f"error ({r['exception']})" if r["reward"] is None else f"{r['reward']:g}"), (money(r["cost_usd"]) if r.get("calls") else "unknown")])
        b = latest["best"].get(i)
        cells += ["-", "-"] if b is None else [str(b.get("switches", 0)), ", ".join(m.split("/")[-1] for m in b.get("models", []))]
        L.append(f"| `{i}` | " + " | ".join(cells) + " |")
    L.append("")
    # estimate accuracy from Best's decision records (held-out trials only)
    recs = []
    for i in ids:
        r = latest["best"].get(i)
        f = ROOT / "traces" / f"{r['trial']}.jsonl" if r else None
        if f and f.exists():
            for l in f.read_text(encoding="utf-8").splitlines():
                try:
                    d = json.loads(l)
                except json.JSONDecodeError:
                    continue
                if d.get("schema") == "routed-harness.decision.v1" and d.get("estimate_check") and d.get("level") == "call":
                    recs.append(d)
    if recs:
        L.append("## Switch-cost estimates against provider-reported usage (Best, main-session calls)\n")
        L.append("Input side = uncached input + cache read + cache write, the part the switch-cost model prices; the output length is a separate guess (average of the last 5 calls).\n")
        L.append("| Group | Calls | Median predicted | Median actual | Median abs. error | Median abs. error, input side only | Median prompt-token error |")
        L.append("|---|---|---|---|---|---|---|")
        def grp(name, rs):
            if not rs:
                return
            pe = [x["estimate_check"]["predicted_next_usd"] for x in rs]; ac = [x["estimate_check"]["actual_usd"] for x in rs]
            er = [abs(x["estimate_check"]["error_usd"]) for x in rs]
            te = [x["estimate_check"]["actual_prompt_tokens"] - x["estimate_check"]["predicted_prompt_tokens"] for x in rs]
            ie = [abs(x["estimate_check"].get("input_side_error_usd", float("nan"))) for x in rs if "input_side_error_usd" in x["estimate_check"]]
            L.append(f"| {name} | {len(rs)} | {money(statistics.median(pe))} | {money(statistics.median(ac))} | {money(statistics.median(er))} | {money(statistics.median(ie)) if ie else 'n/a'} | {statistics.median(te):+.0f} tokens |")
        grp("All calls", recs)
        grp("Calls that switched model", [x for x in recs if x["policy"]["switched"]])
        grp("Calls that stayed, cache warm", [x for x in recs if not x["policy"]["switched"] and x["estimate"] and x["estimate"]["current_cache_warm"]])
        grp("Calls that stayed, cache cold", [x for x in recs if not x["policy"]["switched"] and x["estimate"] and not x["estimate"]["current_cache_warm"]])
        L.append("")
        tot = [abs(x["estimate_check"]["error_usd"]) for x in recs]
        ins = [abs(x["estimate_check"].get("input_side_error_usd", 0)) for x in recs]
        if sum(tot) > 0:
            share = 1 - min(1.0, sum(ins) / sum(tot))
            under = sum(1 for x in recs if x["estimate_check"]["actual_prompt_tokens"] > x["estimate_check"]["predicted_prompt_tokens"])
            L.append(f"**Drift, explained from the records:** of the total absolute estimate error (${sum(tot):.4f} over {len(recs)} calls), "
                     f"{share*100:.0f}% comes from the output-length guess and {100-share*100:.0f}% from the input side (prompt size and cache state). "
                     f"The prompt-size estimate was too low on {under} of {len(recs)} calls (tool results added after the estimate is made). "
                     "Calls where the provider's implicit cache missed although we expected a hit show up in the \"stayed, cache warm\" row above.\n")
        sw = [x for x in recs if x["policy"]["switched"]]
        if sw:
            L.append("\nEvery switch, estimate vs billed:\n")
            L.append("| Trace | Call | From -> to | Rule | Stay est. | Switch est. | Billed | Break-even (calls) |")
            L.append("|---|---|---|---|---|---|---|---|")
            for x in sw:
                e = x["estimate"]; t = x.get("outcome", {}).get("trial", "")
                L.append(f"| {t} | {x['call_index']} | {(x['policy']['from_model'] or '').split('/')[-1]} -> {x['policy']['decision']['model'].split('/')[-1]} | {x['policy']['rule_fired']} | {money(e['stay_next_usd'])} | {money(e['switch_next_usd'])} | {money(x['actual_usage']['cost_usd'])} | {e['break_even_calls']} |")
        blocked = [x for x in recs if "(blocked)" in x["policy"]["rule_fired"]]
        L.append(f"\nSwitches the engine advised but the policy blocked: {len(blocked)} " + "(" + ", ".join(f"{k}: {sum(1 for x in blocked if x['policy']['rule_fired'].startswith(k))}" for k in ["R5", "R6", "R7", "R9", "R4"]) + ").\n")
        subs = sum(1 for i in ids if latest['best'].get(i) for _ in [0] if latest['best'][i].get('subtask_calls'))
        L.append(f"Held-out Best tasks that used at least one sub-task: {subs} of {len(latest['best'])}.\n")

    reruns = [(c, i, len(data[c][i])) for c in CONFIGS for i in ids if i in data[c] and len(data[c][i]) > 1]
    if reruns:
        L.append("## Re-runs\n")
        L.append("These tasks have more than one trial for a config. The latest trial counts, except that trials in `runs/infra_failures.json` "
                 "(hand-checked machine or network failures: the agent never got a fair run) are skipped when a fair trial exists. "
                 "Every trial stays in runs/. **(counted)** marks the trial used above.\n")
        for c, i, n in reruns:
            used = latest[c][i]["trial"]
            L.append(f"- {c} `{i}`: {n} trials: " + "; ".join(
                f"{r['trial']} reward={r['reward']} exception={r.get('exception')}" + (" **(counted)**" if r["trial"] == used else "") + (f" [infra: {INFRA[r['trial']]}]" if r["trial"] in INFRA else "")
                for r in data[c][i]))
        L.append("")
    if extra:
        L.append(f"Runs on {len(extra)} non-held-out (tuning) tasks exist in runs/ and are excluded from every figure above.\n")
    notes = ROOT / "RESULTS.notes.md"
    if notes.exists():
        L.append(notes.read_text(encoding="utf-8"))
    (ROOT / "RESULTS.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    print("Wrote RESULTS.md." + (f" WARNING: {len(missing)} missing runs." if missing else " All held-out ids present for A, B and best."))


if __name__ == "__main__":
    main()
