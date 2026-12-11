// Decision records (JSONL), per-call usage log and the end-of-task receipt.
// Written for this project (not forked).

import * as fs from "node:fs";
import * as path from "node:path";
import { callCost, isWarm, minCacheableTokens, type Price, type ProviderCacheRules, type ModelCacheState } from "./switchcost.ts";

export class TraceWriter {
  dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  write(file: string, record: unknown) {
    try { fs.mkdirSync(this.dir, { recursive: true }); fs.appendFileSync(path.join(this.dir, file), JSON.stringify(record) + "\n"); }
    catch (e) { console.error(`[routed-harness] could not write ${file}: ${e}`); }
  }
  writeText(file: string, text: string) {
    try { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(path.join(this.dir, file), text); } catch { /* ignore */ }
  }
}

export interface CallUsage {
  call_index: number;
  level: string;
  model: string;          // provider/id
  start_ms: number;
  end_ms: number;
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  cost_usd: number;
  cost_split: { input: number; cache_read: number; cache_write: number; output: number };
  error: string | null;
  response_id?: string | null;
}

export interface ReceiptInputs {
  label: string;
  mode: string;
  policyVersion: string;
  engine: string;
  calls: CallUsage[];
  switches: number;
  baseline: { model: string; price: Price | null; rules: ProviderCacheRules };
  decisionMsTotal: number;
}

/** Estimated cost of the same token sequence if every call had stayed on config A's model.
 * Calls that A's model actually served count at their billed cost. Every other call is
 * repriced with A's prices and A's cache rules (same timing), so cache writes caused by our
 * switches become reads. It is an ESTIMATE: A's model would have produced different turns,
 * and the replay assumes the whole previous prompt is cached while warm, which is optimistic
 * for Google's implicit cache (smoke run: 29% below the billed cost). */
export function estimatePinnedCost(calls: CallUsage[], price: Price, rules: ProviderCacheRules, baselineModel?: string): number {
  const st: ModelCacheState = { lastRequestStartMs: null, cachedPrefixTokens: 0 };
  let total = 0;
  for (const c of calls) {
    const prompt = c.input + c.cache_read + c.cache_write;
    if (baselineModel && c.model === baselineModel) {
      total += c.cost_usd;
    } else {
      const warm = isWarm(st, rules, c.start_ms, false);
      total += callCost(price, rules, prompt, warm ? st.cachedPrefixTokens : 0, c.output).usd;
    }
    if (prompt >= rules.minCacheable) { st.lastRequestStartMs = c.start_ms; st.cachedPrefixTokens = prompt; }
  }
  return total;
}

export function buildReceipt(r: ReceiptInputs) {
  const byModel: Record<string, { calls: number; input: number; cache_read: number; cache_write: number; output: number; cost_usd: number }> = {};
  let input = 0, read = 0, write = 0, output = 0, cost = 0;
  const split = { input: 0, cache_read: 0, cache_write: 0, output: 0 };
  for (const c of r.calls) {
    const m = (byModel[c.model] ||= { calls: 0, input: 0, cache_read: 0, cache_write: 0, output: 0, cost_usd: 0 });
    m.calls++; m.input += c.input; m.cache_read += c.cache_read; m.cache_write += c.cache_write; m.output += c.output; m.cost_usd += c.cost_usd;
    input += c.input; read += c.cache_read; write += c.cache_write; output += c.output; cost += c.cost_usd;
    split.input += c.cost_split.input; split.cache_read += c.cost_split.cache_read; split.cache_write += c.cost_split.cache_write; split.output += c.cost_split.output;
  }
  const promptTotal = input + read + write;
  const pinned = r.baseline.price ? estimatePinnedCost(r.calls, r.baseline.price, r.baseline.rules, r.baseline.model) : null;
  const lat = r.calls.map((c) => c.end_ms - c.start_ms).sort((a, b) => a - b);
  const median = lat.length ? lat[Math.floor((lat.length - 1) / 2)] : null;
  return {
    schema: "routed-harness.receipt.v1",
    label: r.label,
    mode: r.mode,
    policy_version: r.policyVersion,
    engine: r.engine,
    calls: r.calls.length,
    switches: r.switches,
    model_mix: byModel,
    tokens: { input_uncached: input, cache_read: read, cache_write: write, output },
    cost_usd: round(cost),
    cost_split_usd: { input_uncached: round(split.input), cache_read: round(split.cache_read), cache_write: round(split.cache_write), output: round(split.output) },
    cache_hit_rate: promptTotal ? round(read / promptTotal) : null,
    median_call_latency_ms: median,
    router_decision_ms_total: r.decisionMsTotal,
    estimated_cost_if_pinned_to_A_usd: pinned === null ? null : round(pinned),
    estimated_cost_if_pinned_to_A_model: r.baseline.model,
    estimate_note: "ESTIMATE: same tokens and timing repriced at config A's model with A's cache rules; A would not have produced identical turns.",
  };
}

export function receiptText(rc: ReturnType<typeof buildReceipt>): string {
  const lines = [
    `── Routed Harness receipt (${rc.label}, ${rc.mode}, policy ${rc.policy_version}, engine ${rc.engine}) ──`,
    `Calls: ${rc.calls}   Switches: ${rc.switches}   Cost: $${rc.cost_usd.toFixed(4)}   Cache hit rate: ${rc.cache_hit_rate === null ? "n/a" : (rc.cache_hit_rate * 100).toFixed(1) + "%"}`,
    `Cost split: uncached input $${rc.cost_split_usd.input_uncached.toFixed(4)} | cache read $${rc.cost_split_usd.cache_read.toFixed(4)} | cache write $${rc.cost_split_usd.cache_write.toFixed(4)} | output $${rc.cost_split_usd.output.toFixed(4)}`,
    "Model mix:",
    ...Object.entries(rc.model_mix).map(([m, v]) => `  ${m}: ${v.calls} calls, $${v.cost_usd.toFixed(4)}`),
    `Median call latency: ${rc.median_call_latency_ms ?? "n/a"} ms   Router decision time total: ${rc.router_decision_ms_total} ms`,
    `ESTIMATE, staying pinned to ${rc.estimated_cost_if_pinned_to_A_model}: ${rc.estimated_cost_if_pinned_to_A_usd === null ? "n/a" : "$" + rc.estimated_cost_if_pinned_to_A_usd.toFixed(4)} (same tokens repriced; not a measured run)`,
  ];
  return lines.join("\n");
}

export function rulesFor(providerRules: Record<string, { cache_ttl_seconds: number; explicit_cache_write: boolean }>, provider: string, modelId: string): ProviderCacheRules {
  const pr = providerRules[provider] || { cache_ttl_seconds: 300, explicit_cache_write: false };
  return { ttlSeconds: pr.cache_ttl_seconds, explicitWrite: pr.explicit_cache_write, minCacheable: minCacheableTokens(modelId) };
}

function round(x: number) { return Math.round(x * 1e6) / 1e6; }
