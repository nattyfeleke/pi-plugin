#!/usr/bin/env python3
"""Score PREDICTIONS.md (as committed at the interim) against the held-out runs.

    python scripts/check_predictions.py      # prints outcomes, Brier score, writes failures/outcomes.json

Outcomes are computed from runs/ and traces/ wherever the prediction is measurable.
Predictions whose condition never arose (e.g. "IF I add a timeout retry ...") are marked
not-applicable and left out of the score; FAILURES.md says so. Note on names: the interim
was written when "config A" meant the cheap model; in the Final brief A = strongest,
B = cheapest. Predictions about the cheap-only config are scored on B.
Brier = mean((p - outcome)^2); always guessing 0.5 scores 0.25 (Brier 1950).
"""
import json, re, statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ID_RE = re.compile(r"[A-Za-z0-9_.\-]+__[A-Za-z0-9_.\-]+?-\d+(?:_[A-Za-z]+)?(?![A-Za-z0-9_.\-])")  # e.g. owner__repo-123 or owner__repo-123_interface


def ids():
    found = [m for l in (ROOT / "HELDOUT.md").read_text(encoding="utf-8").splitlines() if not l.strip().startswith("#") for m in ID_RE.findall(l)]
    return list(dict.fromkeys(found))  # a line may hold the id twice ("id: https://.../id")


def latest(label, keep):
    f = ROOT / "runs" / label / "summary.jsonl"
    by = {}
    if f.exists():
        for l in f.read_text(encoding="utf-8").splitlines():
            if l.strip():
                r = json.loads(l)
                if r["task"] in keep:
                    by.setdefault(r["task"], []).append(r)
    infra_f = ROOT / "runs" / "infra_failures.json"
    infra = json.loads(infra_f.read_text(encoding="utf-8"))["trials"] if infra_f.exists() else {}
    out = {}
    for t, v in by.items():
        v = sorted(v, key=lambda r: r.get("started_at") or "")
        fair = [r for r in v if r["trial"] not in infra]
        if fair:  # a task with only machine/network failures has no outcome to score
            out[t] = fair[-1]
    return out


def run_dir(r):
    return ROOT / "runs" / r["label"] / r["task"] / r["trial"]


def calls_of(r):
    f = run_dir(r) / "calls.jsonl"
    return [json.loads(l) for l in f.read_text(encoding="utf-8").splitlines() if l.strip()] if f.exists() else []


def edits_in_session(r):
    f = run_dir(r) / "pi-session.jsonl"
    if not f.exists():
        return None
    n = 0
    for l in f.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            e = json.loads(l)
        except json.JSONDecodeError:
            continue
        m = e.get("message") or {}
        if m.get("role") == "assistant":
            n += sum(1 for b in m.get("content") or [] if b.get("type") == "toolCall" and b.get("name") in ("edit", "write"))
    return n


def decisions(r):
    f = ROOT / "traces" / f"{r['trial']}.jsonl"
    out = []
    if f.exists():
        for l in f.read_text(encoding="utf-8").splitlines():
            try:
                out.append(json.loads(l))
            except json.JSONDecodeError:
                pass
    return out


def main():
    keep = set(ids())
    A, B, BEST = latest("A", keep), latest("B", keep), latest("best", keep)
    allruns = list(A.values()) + list(B.values()) + list(BEST.values())
    errs = [c for r in allruns for c in calls_of(r) if c.get("error")]
    e404 = [c for c in errs if re.search(r"404|not[_ ]found", c["error"] or "", re.I)]
    e429 = [c for c in errs if re.search(r"429|rate", c["error"] or "", re.I)]
    resp = [c.get("response_id") for r in allruns for c in calls_of(r) if c.get("response_id")]
    dup_resp = len(resp) - len(set(resp))
    passA, passB = sum(r["passed"] for r in A.values()), sum(r["passed"] for r in B.values())
    failedB = [r for r in B.values() if not r["passed"]]
    gave_up = [r for r in failedB if edits_in_session(r) == 0]
    best_dec = {t: [d for d in decisions(r) if d.get("schema") == "routed-harness.decision.v1"] for t, r in BEST.items()}
    stepups = {t: sum(1 for d in ds if d["policy"]["switched"] and "R5" in d["policy"]["rule_fired"]) for t, ds in best_dec.items()}
    best_failed_never_escalated = [t for t, r in BEST.items() if not r["passed"] and stepups.get(t, 0) == 0
                                   and any(d["policy"]["decision"]["tier"] != "strong" for d in best_dec.get(t, []) if d["level"] == "call")]
    recovered = [t for t, r in BEST.items() if r["passed"] and t in B and not B[t]["passed"] and stepups.get(t, 0) > 0]
    sw = [r for r in BEST.values() if r.get("switches", 0) >= 1]
    nosw = [r for r in BEST.values() if r.get("switches", 0) == 0]
    cw = lambda rs: statistics.mean([r["tokens"]["cache_write"] for r in rs]) if rs else None
    cost_per_task = lambda d: (sum(r["cost_usd"] for r in d.values()) / len(d)) if d else None
    cpp = lambda d: (sum(r["cost_usd"] for r in d.values()) / max(1, sum(r["passed"] for r in d.values()))) if d else None
    multi = [r for r in BEST.values() if r.get("switches", 0) > 1]

    def o(cond):
        return None if cond is None else int(bool(cond))

    rows = [
        # headline, per incident: "my plugin causes it in tuning or held-out runs"
        ("H never-escalated", 0.55, o(len(best_failed_never_escalated) > 0), f"Best tasks failed without any step-up while below strong: {best_failed_never_escalated}"),
        ("H switch-storm (cache loss)", 0.30, o(cw(sw) is not None and cw(nosw) not in (None, 0) and cw(sw) >= 1.5 * cw(nosw) and len(multi) > 0), f"tasks with >1 switch: {len(multi)}; mean cache-write tokens with switch {cw(sw)} vs without {cw(nosw)}"),
        ("H retired-fallback", 0.15, o(len(e404) > 0), f"404/not-found errors in calls: {len(e404)}"),
        ("H billed-twice", 0.05, o(dup_resp > 0), f"duplicate provider response ids: {dup_resp}"),
        ("P1.1", 0.90, None, "conditional on a retired id in a config: did not arise" if not e404 else "a retired id arose: check by hand"),
        ("P1.2", 0.25, o(len(e404) > 0), f"404s in Final runs: {len(e404)}"),
        ("P1.3", 0.95, o(len([c for r in BEST.values() for c in calls_of(r) if c.get('error') and re.search('404|not.found', c['error'], re.I)]) == 0), "zero 404s in Best traces with the start-up check on"),
        ("P2.1", 0.80, o(passB < passA / 2) if A and B else None, f"B passed {passB}, A passed {passA}"),
        ("P2.2", 0.65, o(len(failedB) > 0 and len(gave_up) / len(failedB) >= 0.30) if failedB else None, f"B failed {len(failedB)}, of which no edit at all: {len(gave_up)}"),
        ("P2.3", 0.70, o(len(recovered) >= 1) if BEST and B else None, f"tasks B failed that Best passed after a step-up: {recovered}"),
        ("P2.4", 0.85, None, "conditional on a renamed escalation field: did not arise (features are read from Pi's message objects)"),
        ("P3.1", 0.75, o(cw(sw) >= 1.5 * cw(nosw)) if sw and nosw and cw(nosw) else None, f"mean cache-write tokens per task: with switch {cw(sw)}, without {cw(nosw)}"),
        ("P3.2", 0.60, o(cpp({r['task']: r for r in multi}) > min(x for x in [cpp(A), cpp(B)] if x)) if multi and (cpp(A) or cpp(B)) else None, f"tasks with >1 switch: {len(multi)}"),
        ("P3.3", 0.55, o(cost_per_task(BEST) <= 1.3 * cost_per_task(A)) if BEST and A else None, f"cost per task Best {cost_per_task(BEST)} vs A {cost_per_task(A)}"),
        ("P3.4", 0.70, None if not e429 else 1, f"conditional on several router workers; one Pi process per trial. 429s seen: {len(e429)}"),
        ("P4.1", 0.30, None, "conditional on adding a timeout retry: not added"),
        ("P4.2", 0.95, o(dup_resp == 0), f"duplicate provider response ids: {dup_resp}"),
    ]
    scored = [(i, p, y) for i, p, y, _ in rows if y is not None]
    brier = sum((p - y) ** 2 for _, p, y in scored) / len(scored) if scored else None
    print(f"{'id':30} {'p':>5} {'outcome':>8} {'(p-o)^2':>8}  evidence")
    for i, p, y, ev in rows:
        print(f"{i:30} {p:5.2f} {('n/a' if y is None else y):>8} {('' if y is None else f'{(p-y)**2:.3f}'):>8}  {ev}")
    print(f"\nBrier score over {len(scored)} scored predictions: {brier if brier is None else round(brier, 4)} (0.25 = always guessing 0.5)")
    (ROOT / "failures").mkdir(exist_ok=True)
    (ROOT / "failures" / "outcomes.json").write_text(json.dumps({"brier": brier, "rows": [dict(id=i, p=p, outcome=y, evidence=ev) for i, p, y, ev in rows]}, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
