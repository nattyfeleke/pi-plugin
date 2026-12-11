// Level 2 routing: a sub-task handed to a FRESH Pi process with a written spec.
// The child sees only the spec (plus Pi's own system prompt and tools), never the
// parent's history. The router chooses the child's model; the cache is cold anyway.
// Pattern adapted from Pi's examples/extensions/subagent (MIT, Mario Zechner): spawn
// `pi --mode json -p --no-session` and read message_end events. The spec format,
// routing and accounting are ours.

import { spawn } from "node:child_process";

export interface SubtaskSpec { kind: string; goal: string; context: string; deliverable: string }
export interface SubtaskResult {
  ok: boolean;
  text: string;
  calls: { start_ms: number; end_ms: number; input: number; cache_read: number; cache_write: number; output: number; cost_usd: number; cost_split: { input: number; cache_read: number; cache_write: number; output: number } }[];
  error: string | null;
  wall_ms: number;
}

export function specText(s: SubtaskSpec): string {
  return [
    "You are a sub-agent working on one narrow task inside a repository. You have no other context.",
    `TASK KIND: ${s.kind}`,
    `GOAL: ${s.goal}`,
    `WHAT THE PARENT AGENT ALREADY KNOWS (trust this, do not rediscover it):\n${s.context}`,
    `DELIVERABLE: ${s.deliverable}`,
    "Rules: stay inside the goal; do not edit files unless the task kind is implement_small; finish with a short plain-text report (under 300 words) that answers the deliverable, listing file paths and line numbers you relied on.",
  ].join("\n\n");
}

export function runSubtask(model: string, effort: string, spec: SubtaskSpec, cwd: string, timeoutSec: number, signal?: AbortSignal): Promise<SubtaskResult> {
  const t0 = Date.now();
  const cli = process.argv[1];
  const args = [cli, "--print", "--mode", "json", "--no-session", "--no-extensions", "--model", model, "--thinking", effort, specText(spec)];
  // test hook only: lets the local fake-provider test load its fake models in the child
  for (const e of (process.env.ROUTER_SUBTASK_TEST_EXTENSIONS || "").split(",").filter(Boolean)) args.splice(args.length - 1, 0, "-e", e);
  if (spec.kind !== "implement_small") args.splice(args.length - 1, 0, "--tools", "read,bash,grep,find,ls");
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ROUTER_CHILD: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const calls: SubtaskResult["calls"] = [];
    let lastText = "";
    let buf = "";
    let err = "";
    let callStart = Date.now();
    const onLine = (line: string) => {
      let ev: any;
      try { ev = JSON.parse(line); } catch { return; }
      if (ev.type === "turn_start") callStart = Date.now();
      if (ev.type === "message_end" && ev.message?.role === "assistant") {
        const u = ev.message.usage || {};
        calls.push({
          start_ms: callStart, end_ms: Date.now(),
          input: u.input || 0, cache_read: u.cacheRead || 0, cache_write: u.cacheWrite || 0, output: u.output || 0,
          cost_usd: u.cost?.total || 0,
          cost_split: { input: u.cost?.input || 0, cache_read: u.cost?.cacheRead || 0, cache_write: u.cost?.cacheWrite || 0, output: u.cost?.output || 0 },
        });
        const t = (ev.message.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
        if (t.trim()) lastText = t;
        if (ev.message.stopReason === "error") err = ev.message.errorMessage || "error";
        callStart = Date.now();
      }
    };
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    child.stderr.on("data", (d) => { err += d.toString().slice(0, 2000); });
    const timer = setTimeout(() => { child.kill("SIGTERM"); err = `timed out after ${timeoutSec}s`; }, timeoutSec * 1000);
    signal?.addEventListener("abort", () => child.kill("SIGTERM"));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (buf.trim()) onLine(buf);
      const ok = code === 0 && !!lastText;
      resolve({ ok, text: lastText || "(sub-agent produced no answer)", calls, error: ok ? null : (err.trim() || `exit code ${code}`), wall_ms: Date.now() - t0 });
    });
  });
}
