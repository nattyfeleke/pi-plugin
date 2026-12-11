#!/usr/bin/env python3
"""Interview drill: draw decision records from traces/ and explain each in plain words.

    python scripts/explain_decision.py            # 5 random decisions (seeded, repeatable)
    python scripts/explain_decision.py 5 --seed 7
    python scripts/explain_decision.py --file traces/<trial>.jsonl --call 12
For each: which model ran, why (engine advice + the policy rule that fired), and what
staying on the previous model was estimated to cost, next to what the provider billed.
"""
import argparse, json, random
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load():
    recs = []
    for f in sorted((ROOT / "traces").glob("*.jsonl")):
        for line in f.read_text(encoding="utf-8").splitlines():
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            if d.get("schema") == "routed-harness.decision.v1":
                d["_file"] = f.name
                recs.append(d)
    return recs


def explain(d):
    p, e, est, act = d["policy"], d["engine"], d.get("estimate"), d.get("actual_usage") or {}
    model = p["decision"]["model"]
    prev = p.get("from_model") or "(none: first call)"
    out = [f"== {d['_file']} call #{d['call_index']} ({d['level']}) task outcome: {d.get('outcome')}",
           f"Model that ran: {model} at effort {p['decision']['effort']}. Previous model: {prev}. Switched: {p['switched']}.",
           f"Engine '{e['output']['engine']}' advised tier '{e['output']['tier']}' with confidence {e['output']['confidence']}: {'; '.join(e['output']['reasons'])}.",
           f"Run signals active: {e['input'].get('signals')}.",
           f"Policy rule that decided: {p['rule_fired']}. Rules checked: " + " | ".join(p["rules_checked"])]
    if est:
        out.append(f"Estimate before the call (prompt ~{est['prompt_tokens_est']} tokens, current cache warm={est['current_cache_warm']}, idle {est['idle_seconds']} s): "
                   f"stay on {est.get('from_tier')} = ${est['stay_next_usd']:.4f}; switch to {est.get('considered_tier')} = ${est['switch_next_usd']:.4f}; "
                   f"over {est['horizon_calls']} calls stay ${est['stay_horizon_usd']:.4f} vs switch ${est['switch_horizon_usd']:.4f}; break-even {est['break_even_calls']} calls.")
    if act:
        out.append(f"Provider reported: uncached {act.get('input')}, cache read {act.get('cache_read')}, cache write {act.get('cache_write')}, output {act.get('output')} tokens; cost ${act.get('cost_usd', 0):.4f}.")
    if d.get("estimate_check"):
        c = d["estimate_check"]
        out.append(f"Estimate check: predicted ${c['predicted_next_usd']:.4f} vs actual ${c['actual_usd']:.4f} (error ${c['error_usd']:+.4f}); prompt tokens predicted {c['predicted_prompt_tokens']} vs actual {c['actual_prompt_tokens']}.")
    if d.get("context_loss"):
        cl = d["context_loss"]
        out.append(f"What this lost: {cl.get('what_happens')}" + (f" Thinking blocks from other models in context: {cl.get('thinking_blocks_from_other_models')}." if "thinking_blocks_from_other_models" in cl else ""))
    return "\n".join(out)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("n", nargs="?", type=int, default=5)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--file")
    ap.add_argument("--call", type=int)
    a = ap.parse_args()
    recs = load()
    if a.file:
        recs = [r for r in recs if r["_file"] == Path(a.file).name and (a.call is None or r["call_index"] == a.call)]
        pick = recs
    else:
        pick = random.Random(a.seed).sample(recs, min(a.n, len(recs)))
    for d in pick:
        print(explain(d) + "\n")
