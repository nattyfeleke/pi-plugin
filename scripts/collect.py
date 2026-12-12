#!/usr/bin/env python3
"""Copy Harbor job output into runs/ and traces/ (the files RESULTS.md is computed from).

    python scripts/collect.py jobs/<job-name> [jobs/<another-job> ...]

For every trial it writes runs/<label>/<task>/<trial>/:
  result.json         Harbor's trial result (test reward, timings), API keys scrubbed
  decisions.jsonl     every routing / pinned decision record, incl. R11 transport attempts (keys named, never shown)
  calls.jsonl         one line per LLM call: provider-reported tokens and cost, latency
  receipt.json/.txt   the router's end-of-task receipt
  pi-session.jsonl    Pi's own session log (raw provider usage per message)
and appends one summary line to runs/<label>/summary.jsonl.
For config "best" it also writes traces/<trial>.jsonl: every decision record with
the task outcome (Harbor reward) filled in.
Standard library only. Re-running is safe: a trial already collected is replaced.
"""
import json, re, shutil, statistics, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KEY_RE = re.compile(r"(sk-[A-Za-z0-9_\-]{12,}|sk-ant-[A-Za-z0-9_\-]{12,}|AIza[0-9A-Za-z_\-]{20,})")


KV_RE = re.compile(r'("?[A-Z_]*API_KEY"?\s*[:=]\s*"?)([^"\s,}]{8,})')


def _secret_values():
    """Exact key values from the environment and .env, so keys without a known prefix (e.g. Mistral) are removed too."""
    import os
    vals = set()
    env_file = ROOT / ".env"
    pairs = list(os.environ.items())
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8", errors="replace").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                pairs.append((k.strip().removeprefix("export ").strip(), v.strip().strip('"').strip("'")))
    for k, v in pairs:
        if (k.endswith("_API_KEY") or k.endswith("_TOKEN")) and len(v) >= 8:
            vals.add(v)
    return sorted(vals, key=len, reverse=True)


SECRETS = _secret_values()


def scrub(text: str) -> str:
    for v in SECRETS:
        text = text.replace(v, "[REDACTED-KEY]")
    text = KV_RE.sub(lambda m: m.group(1) + "[REDACTED-KEY]", text)
    return KEY_RE.sub("[REDACTED-KEY]", text)


def copy_scrubbed(src: Path, dst: Path):
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(scrub(src.read_text(encoding="utf-8", errors="replace")), encoding="utf-8")


def jsonl(path: Path):
    out = []
    if not path.exists():
        return out
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return out


def reward_of(res: dict):
    vr = res.get("verifier_result") or {}
    rw = vr.get("rewards") or {}
    if not rw:
        return None
    return float(rw.get("reward", next(iter(rw.values()))))


def seconds(t: dict | None):
    from datetime import datetime
    if not t or not t.get("started_at") or not t.get("finished_at"):
        return None
    f = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (f(t["finished_at"]) - f(t["started_at"])).total_seconds()


def session_calls(session_files):
    """Fallback usage from Pi's session log when the router's calls.jsonl is missing."""
    calls = []
    for sf in session_files:
        for e in jsonl(sf):
            m = e.get("message") if e.get("type") == "message" else None
            if m and m.get("role") == "assistant" and m.get("usage"):
                u = m["usage"]; c = u.get("cost") or {}
                calls.append({"level": "call", "model": f"{m.get('provider')}/{m.get('model')}", "input": u.get("input", 0),
                              "cache_read": u.get("cacheRead", 0), "cache_write": u.get("cacheWrite", 0), "output": u.get("output", 0),
                              "cost_usd": c.get("total", 0), "cost_split": {"input": c.get("input", 0), "cache_read": c.get("cacheRead", 0),
                              "cache_write": c.get("cacheWrite", 0), "output": c.get("output", 0)}, "start_ms": None, "end_ms": None})
    return calls


def collect_trial(tdir: Path):
    res = json.loads((tdir / "result.json").read_text(encoding="utf-8"))
    kwargs = ((res.get("config") or {}).get("agent") or {}).get("kwargs") or {}
    label = kwargs.get("router_label") or "unlabelled"
    task = res.get("task_name", tdir.name).split("/")[-1]
    trial = res.get("trial_name", tdir.name)
    out = ROOT / "runs" / label / task / trial
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    copy_scrubbed(tdir / "result.json", out / "result.json")

    agent = tdir / "agent"
    router_dirs = sorted((agent / "router").glob("*/")) if (agent / "router").exists() else []
    calls, decisions, receipt = [], [], None
    for rd in router_dirs:
        calls += jsonl(rd / "calls.jsonl")
        decisions += jsonl(rd / "decisions.jsonl")
        if (rd / "receipt.json").exists():
            receipt = json.loads((rd / "receipt.json").read_text(encoding="utf-8"))
            copy_scrubbed(rd / "receipt.json", out / "receipt.json")
            if (rd / "receipt.txt").exists():
                copy_scrubbed(rd / "receipt.txt", out / "receipt.txt")
    sessions = sorted((agent / "pi" / "sessions").glob("*.jsonl")) if (agent / "pi" / "sessions").exists() else []
    for sf in sessions[-1:]:
        copy_scrubbed(sf, out / "pi-session.jsonl")
    usage_source = "router calls.jsonl"
    if calls:
        (out / "calls.jsonl").write_text("".join(json.dumps(c) + "\n" for c in calls), encoding="utf-8")
    else:
        calls = session_calls(sessions)
        usage_source = "pi session log (router log missing)"
    plugin_loaded = any(d.get("schema") == "routed-harness.startup.v1" for d in decisions)
    if decisions:
        (out / "decisions.jsonl").write_text("".join(scrub(json.dumps(d)) + "\n" for d in decisions), encoding="utf-8")
    # R11 transport events (429 / 503 / 413, key changes, provider fallbacks) from the decision records.
    tstats = {"failed_attempts": 0, "rate_limit": 0, "daily_quota": 0, "minute_quota": 0, "overloaded": 0, "too_large": 0, "other": 0,
              "key_switches": 0, "provider_fallbacks": 0, "backoff_wait_s": 0.0}
    for d in decisions:
        tr = d.get("transport") or {}
        for at in tr.get("attempts", []):
            if not at.get("ok"):
                tstats["failed_attempts"] += 1
                k = at.get("error_class") or "other"
                tstats[k if k in tstats else "other"] += 1
            if at.get("action") == "next_key":
                tstats["key_switches"] += 1
            tstats["backoff_wait_s"] += (at.get("waited_ms") or 0) / 1000
        if tr.get("fell_back"):
            tstats["provider_fallbacks"] += 1

    reward = reward_of(res)
    billable = [c for c in calls if c.get("level") != "startup_check"]
    startup = [c for c in calls if c.get("level") == "startup_check"]
    lat = [c["end_ms"] - c["start_ms"] for c in billable if c.get("start_ms") and c.get("end_ms") and c.get("level") in ("call", "utility")]
    s = lambda k: sum(c.get(k, 0) or 0 for c in billable)
    sp = lambda k: sum((c.get("cost_split") or {}).get(k, 0) or 0 for c in billable)
    row = {
        "label": label, "task": task, "trial": trial, "started_at": res.get("started_at"), "reward": reward, "passed": reward is not None and reward >= 1.0,
        "exception": (res.get("exception_info") or {}).get("exception_type"),
        "calls": len([c for c in billable if c.get("level") in ("call", "utility")]),
        "subtask_calls": len([c for c in billable if c.get("level") == "subtask"]),
        "tokens": {"input_uncached": s("input"), "cache_read": s("cache_read"), "cache_write": s("cache_write"), "output": s("output")},
        "cost_usd": round(s("cost_usd"), 6),
        "cost_split_usd": {"input_uncached": round(sp("input"), 6), "cache_read": round(sp("cache_read"), 6), "cache_write": round(sp("cache_write"), 6), "output": round(sp("output"), 6)},
        "startup_check_cost_usd": round(sum(c.get("cost_usd", 0) for c in startup), 6),
        "latencies_ms": lat,
        "median_call_latency_ms": statistics.median(lat) if lat else None,
        "agent_wall_s": seconds(res.get("agent_execution")),
        "trial_wall_s": seconds({"started_at": res.get("started_at"), "finished_at": res.get("finished_at")}),
        "switches": (receipt or {}).get("switches", 0),
        "router_decision_ms": (receipt or {}).get("router_decision_ms_total", 0),
        "estimated_cost_if_pinned_to_A_usd": (receipt or {}).get("estimated_cost_if_pinned_to_A_usd"),
        "actual_spend_usd": 0.0,
        "transport": tstats,
        "plugin_loaded": plugin_loaded, "usage_source": usage_source,
        "models": sorted({c.get("model") for c in billable}),
        "source_dir": str(tdir),
    }
    (out / "summary.json").write_text(json.dumps(row, indent=2), encoding="utf-8")

    if label == "best":
        tr = ROOT / "traces" / f"{trial}.jsonl"
        tr.parent.mkdir(exist_ok=True)
        with tr.open("w", encoding="utf-8") as fh:
            for d in decisions:
                if d.get("schema") == "routed-harness.decision.v1":
                    d["outcome"] = {"task": task, "trial": trial, "reward": reward, "passed": row["passed"]}
                d.setdefault("task", task)
                fh.write(scrub(json.dumps(d)) + "\n")
    return row


def main(paths):
    if not paths:
        print(__doc__); sys.exit(1)
    rows = []
    for p in paths:
        for rj in sorted(Path(p).rglob("result.json")):
            try:
                data = json.loads(rj.read_text(encoding="utf-8"))
            except Exception:
                continue
            if "task_name" not in data or "trial_name" not in data:
                continue  # job-level result.json
            rows.append(collect_trial(rj.parent))
    for label in sorted({r["label"] for r in rows}):
        f = ROOT / "runs" / label / "summary.jsonl"
        old = [r for r in jsonl(f) if r["trial"] not in {x["trial"] for x in rows}]
        new = old + [r for r in rows if r["label"] == label]
        f.write_text("".join(json.dumps(r) + "\n" for r in new), encoding="utf-8")
        print(f"{label}: {len([r for r in rows if r['label']==label])} trials collected "
              f"({sum(r['passed'] for r in rows if r['label']==label)} passed); runs/{label}/summary.jsonl now has {len(new)} lines")
    missing = [r for r in rows if r["label"] == "best" and not r["plugin_loaded"]]
    if missing:
        print("WARNING: no plugin start-up record in:", ", ".join(r["trial"] for r in missing))


if __name__ == "__main__":
    main(sys.argv[1:])
