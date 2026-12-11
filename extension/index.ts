// Routed Harness: a model router for Pi 0.73.1 (@mariozechner/pi-coding-agent).
//
// How routing reaches every LLM call: in Pi 0.73.1 the agent loop copies the model
// once per prompt (pi-agent-core Agent.createLoopConfig), so pi.setModel() during a
// run only applies from the NEXT prompt. A Harbor task is a single prompt. So this
// extension registers its own provider, "routed/auto", whose streamSimple() decides
// on every call and forwards the unchanged context to the chosen real model through
// pi-ai's streamSimple(). Pi builds the request; we never edit messages, system
// prompt or tools outside a sub-task spec.
//
// Written for this project. The sub-task runner adapts Pi's subagent example (MIT).

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { streamSimple, completeSimple, createAssistantMessageEventStream, getModel } from "@mariozechner/pi-ai";
import { Type } from "typebox";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { extractFeatures, activeSignals, type Features } from "./features.ts";
import { makeEngine, type Engine } from "./engines.ts";
import { decide, candidatesFor, type Policy } from "./policy.ts";
import { estimate, type ModelCacheState, type Estimate } from "./switchcost.ts";
import { TraceWriter, buildReceipt, receiptText, rulesFor, type CallUsage } from "./trace.ts";
import { runSubtask, specText, type SubtaskSpec } from "./subtask.ts";
import { DEFAULT_TRANSPORT, classify, keysFor, nextAction, sleep, redact, type AttemptLog, type TransportPolicy } from "./transport.ts";

const ROUTED_PROVIDER = "routed";
const ROUTED_MODEL = "auto";
const ROUTED_API = "routed-harness";
const CHARS_PER_TOKEN = 4;

function here(): string {
  try { if (typeof __dirname !== "undefined") return __dirname; } catch { /* ESM */ }
  try { return path.dirname(new URL(import.meta.url).pathname); } catch { return process.cwd(); }
}
function readJson(p: string): any { return JSON.parse(fs.readFileSync(p, "utf8")); }
function splitId(full: string): [string, string] { const i = full.indexOf("/"); return [full.slice(0, i), full.slice(i + 1)]; }
function textLen(content: any): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((a: number, b: any) => a + (b?.text?.length || b?.thinking?.length || (b?.arguments ? JSON.stringify(b.arguments).length : 0)), 0);
}
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

export default function routedHarness(pi: ExtensionAPI) {
  // ---------- configuration ----------
  const dir = here();
  const runCfgPath = process.env.ROUTER_RUN_CONFIG || path.join(dir, "..", "run.json");
  const runCfg = fs.existsSync(runCfgPath) ? readJson(runCfgPath) : {};
  const policyPath = process.env.ROUTER_POLICY || runCfg.policy_path || path.join(dir, "..", "policy", "policy.json");
  const policy: Policy = readJson(policyPath);
  const weightsPath = path.join(path.dirname(policyPath), "engine2-weights.json");
  const weights = fs.existsSync(weightsPath) ? readJson(weightsPath) : { bias: 0, threshold: 0.5, w: {} };
  const engineName = process.env.ROUTER_ENGINE || runCfg.engine || policy.engine;
  const engine: Engine = makeEngine(engineName, weights);
  const isChild = process.env.ROUTER_CHILD === "1";
  // R1 kill switch: routing_enabled=false, ROUTER_OFF=1 or mode "pinned" -> no routing, observe only.
  let mode: "routed" | "pinned" =
    isChild || process.env.ROUTER_OFF === "1" || !policy.routing_enabled || (process.env.ROUTER_MODE || runCfg.mode) === "pinned" ? "pinned" : "routed";
  const label = process.env.ROUTER_LABEL || runCfg.label || (mode === "routed" ? "best" : "pinned");
  const logRoot = process.env.ROUTER_LOG_DIR || runCfg.log_dir || path.join(os.homedir(), ".pi", "routed-harness", "logs");

  // ---------- state ----------
  let registry: any = null;
  let sessionId = `s${Date.now()}`;
  let trace = new TraceWriter(path.join(logRoot, sessionId));
  let currentTier: string | null = null;
  let switches = 0, callsSinceSwitch = 0, quietCalls = 0, callIndex = 0, decisionMsTotal = 0;
  let compactedSinceLastCall = false;
  const cache = new Map<string, ModelCacheState>();
  const calls: CallUsage[] = [];
  const decisions: any[] = [];
  const unavailable: string[] = [];
  const latencies: number[] = [];
  let lastPromptTokens = 0, lastOutputTokens = 0;
  let pendingObserve: { start: number } | null = null;
  // Pinned runs (configs A and B) also go through routed/auto so they get the same key
  // rotation and backoff (R11), but with one fixed model and no routing at all.
  let fixedModel: string | null = null;
  const transport: TransportPolicy = { ...DEFAULT_TRANSPORT, ...((policy as any).transport || {}), key_env: { ...DEFAULT_TRANSPORT.key_env, ...((policy as any).transport?.key_env || {}) } };
  const keyCursor = new Map<string, number>();   // provider -> index of the key that last worked

  const spent = () => calls.reduce((a, c) => a + c.cost_usd, 0);
  const modelObj = (full: string) => { const [p, id] = splitId(full); return registry?.find(p, id) || getModel(p as any, id as any); };
  const priceOf = (full: string) => modelObj(full)?.cost || null;

  function recordCall(level: string, model: string, start: number, msg: any): CallUsage {
    const u = msg?.usage || {};
    const c: CallUsage = {
      call_index: callIndex, level, model, start_ms: start, end_ms: Date.now(),
      input: u.input || 0, cache_read: u.cacheRead || 0, cache_write: u.cacheWrite || 0, output: u.output || 0,
      cost_usd: u.cost?.total || 0,
      cost_split: { input: u.cost?.input || 0, cache_read: u.cost?.cacheRead || 0, cache_write: u.cost?.cacheWrite || 0, output: u.cost?.output || 0 },
      error: msg?.stopReason === "error" ? (msg.errorMessage || "error") : null,
      response_id: msg?.responseId || null,
    };
    calls.push(c);
    trace.write("calls.jsonl", c);
    return c;
  }

  function plain(d: any): string {
    const from = d.policy.from_model ? d.policy.from_model.split("/")[1] : "start";
    const to = d.policy.decision.model.split("/")[1];
    const act = d.level === "subtask" ? `sub-task (${d.subtask_kind}) ran on ${to}` : d.level === "utility" ? `utility call (summary) on ${to}` : d.policy.switched ? `switched ${from} -> ${to}` : `stayed on ${to}`;
    const est = d.estimate ? ` Estimate for next call: stay $${d.estimate.stay_next_usd.toFixed(4)}, switch $${d.estimate.switch_next_usd.toFixed(4)}; break-even ${d.estimate.break_even_calls ?? "never"} calls.` : "";
    const act2 = d.actual_usage ? ` Actual: $${d.actual_usage.cost_usd.toFixed(4)} (read ${d.actual_usage.cache_read}, write ${d.actual_usage.cache_write}, uncached ${d.actual_usage.input}).` : "";
    return `#${d.call_index} ${act} [${d.policy.rule_fired}]. Engine ${d.engine.output.engine} advised ${d.engine.output.tier} (conf ${d.engine.output.confidence}): ${d.engine.output.reasons.join("; ")}.${est}${act2}`;
  }

  function writeReceipt(ctx?: any) {
    const [bp, bid] = splitId(policy.baseline_model_A);
    const rc = buildReceipt({
      label, mode, policyVersion: policy.policy_version, engine: engine.name, calls, switches,
      baseline: { model: policy.baseline_model_A, price: priceOf(policy.baseline_model_A), rules: rulesFor(policy.providers, bp, bid) },
      decisionMsTotal,
    });
    trace.writeText("receipt.json", JSON.stringify(rc, null, 2));
    const txt = receiptText(rc);
    trace.writeText("receipt.txt", txt + "\n");
    if (ctx?.hasUI) ctx.ui.notify(txt, "info"); else console.error(txt);
  }

  // ---------- the routed provider (level 1: between calls) ----------
  function routedStream(_model: any, context: any, options: any) {
    const out = createAssistantMessageEventStream();
    (async () => {
      const t0 = Date.now();
      const isUtility = !context.tools || context.tools.length === 0;
      const level = isUtility ? "utility" : "call";
      const curFull = currentTier ? (policy.models[currentTier]?.model ?? fixedModel) : null;
      const curObj = curFull ? modelObj(curFull) : null;
      const features: Features = extractFeatures(context.messages || [], policy.floors.sensitive_path_patterns, curObj ? { provider: curObj.provider, id: curObj.id } : undefined);
      const signals = activeSignals(features, policy.step_up);
      quietCalls = level === "call" ? (signals.length === 0 ? quietCalls + 1 : 0) : quietCalls;
      const candidates = candidatesFor(policy, "call", unavailable);
      const engineInput = { level: "call" as const, features, candidates, currentTier };
      const fixedTier = fixedModel ? (Object.keys(policy.models).find((t) => policy.models[t].model === fixedModel) || "pinned") : null;
      const engineOut = fixedModel
        ? { engine: "none", tier: fixedTier!, model: fixedModel, effort: options?.reasoning || "medium", confidence: 1, reasons: ["pinned run (config A/B): routing off, one model for every call"] }
        : engine.decide(engineInput);

      // Prompt size of the next call: last call's prompt + its output + new text since.
      const sysTools = (context.systemPrompt?.length || 0) + JSON.stringify(context.tools || []).length;
      const promptNext = lastPromptTokens > 0 && level === "call"
        ? lastPromptTokens + lastOutputTokens + features.new_chars_since_last_assistant / CHARS_PER_TOKEN
        : (sysTools + (context.messages || []).reduce((a: number, m: any) => a + textLen(m.content), 0)) / CHARS_PER_TOKEN;
      const outs = calls.filter((c) => c.level === "call").slice(-5).map((c) => c.output);
      const outEst = outs.length ? outs.reduce((a, b) => a + b, 0) / outs.length : 800;
      const growth = Math.max(500, features.new_chars_since_last_assistant / CHARS_PER_TOKEN + outEst);
      const estimateFor = (tier: string): Estimate | null => {
        const tgtFull = policy.models[tier]?.model;
        const fromFull = curFull || tgtFull;
        if (!tgtFull || !fromFull) return null;
        const [cp, cid] = splitId(fromFull), [tp, tid] = splitId(tgtFull);
        const cPrice = priceOf(fromFull), tPrice = priceOf(tgtFull);
        if (!cPrice || !tPrice) return null;
        return estimate(
          { price: cPrice, rules: rulesFor(policy.providers, cp, cid), state: cache.get(fromFull) },
          { price: tPrice, rules: rulesFor(policy.providers, tp, tid), state: cache.get(tgtFull) },
          { nowMs: t0, promptTokensNext: promptNext, outputTokensEst: outEst, growthPerCallEst: growth, horizonCalls: policy.step_down.payback_horizon_calls, compactedSinceLastCall },
        );
      };
      const d: any = fixedModel
        ? { tier: fixedTier, model: fixedModel, effort: options?.reasoning || "medium", switched: false, rule_fired: "R1 kill_switch (pinned run)", rules_checked: [`R1 kill_switch: pinned to ${fixedModel} for configs A/B; only R11 transport guardrails apply`] }
        : decide(policy, engineOut as any, {
            level, features, signals, currentTier, switchesSoFar: switches, callsSinceSwitch, quietCalls,
            spentUsd: spent(), medianLatencyMs: median(latencies.slice(-5)), unavailableModels: unavailable, estimateFor,
          });
      // Log the estimate for the switch that was actually on the table: the chosen tier if
      // we switched, otherwise the engine's suggestion (so a blocked switch is priced too).
      const consideredTier = d.switched || !currentTier ? d.tier : (engineOut.tier !== currentTier ? engineOut.tier : d.tier);
      const est = fixedModel ? null : estimateFor(consideredTier);
      let targetObj = modelObj(d.model);
      const decisionMs = Date.now() - t0;
      decisionMsTotal += decisionMs;

      // What this switch loses (requirement 5): another model's thinking blocks are turned
      // into plain text or dropped by pi-ai's transformMessages; the target's cache is cold.
      const lossFeatures = d.switched && targetObj ? extractFeatures(context.messages || [], [], { provider: targetObj.provider, id: targetObj.id }) : null;
      const contextLoss = d.switched ? {
        thinking_blocks_from_other_models: lossFeatures?.other_model_thinking_blocks ?? null,
        what_happens: "pi-ai transformMessages: signed thinking from another model becomes plain text, redacted/empty thinking is dropped, tool-call ids are normalised; the new model has no cached prefix unless it served this session within its TTL",
        target_cache_warm: est?.target_cache_warm ?? false,
        compaction_since_last_call: compactedSinceLastCall,
      } : null;

      const record: any = {
        schema: "routed-harness.decision.v1",
        ts: new Date(t0).toISOString(), session_id: sessionId, label, call_index: callIndex, level,
        policy_version: policy.policy_version,
        engine: { input: { features, signals, current_tier: currentTier, candidates: candidates.map((c) => c.tier) }, output: engineOut },
        policy: { rule_fired: d.rule_fired, rules_checked: d.rules_checked, decision: { tier: d.tier, model: d.model, effort: d.effort }, switched: d.switched, from_model: curFull },
        estimate: est ? { ...est, from_tier: currentTier, considered_tier: consideredTier } : null, context_loss: contextLoss, decision_ms: decisionMs,
        actual_usage: null, latency_ms: null, error: null, outcome: null,
      };

      if (!targetObj) {
        record.error = `model ${d.model} not found in Pi's model registry`;
        trace.write("decisions.jsonl", record);
        throw new Error(record.error);
      }
      // ---- send, with R11 transport guardrails (413 / 429 / 503, key rotation, provider fallback) ----
      const attempts: AttemptLog[] = [];
      let servedModel: string = d.model;
      let servedTier: string = d.tier;
      let final: any = null;
      let buffered: any[] = [];
      let callStart = Date.now();
      const triedProviders = new Set<string>();
      for (let hop = 0; hop < 3; hop++) {
        const prov = targetObj.provider;
        triedProviders.add(prov);
        const keys = keysFor(prov, transport);
        let keyIdx = Math.min(keyCursor.get(prov) ?? 0, Math.max(0, keys.length - 1));
        let sameKeyRetries = 0;
        let keysTried = 1;
        let moveOn: "fallback" | "give_up" | null = null;
        for (let guard = 0; guard < 12; guard++) {
          const auth = registry ? await registry.getApiKeyAndHeaders(targetObj) : null;
          const key = keys.length ? keys[keyIdx] : null;
          const reasoning = d.effort === "off" ? undefined : d.effort;
          callStart = Date.now();
          const inner = streamSimple(targetObj, context, {
            ...options,
            apiKey: key?.value || auth?.apiKey || undefined,
            headers: auth?.headers || undefined,
            reasoning,
          });
          buffered = []; final = null;
          let sawContent = false;
          for await (const ev of inner as any) {
            if (ev.type === "done") final = ev.message;
            else if (ev.type === "error") final = ev.error;
            else if (ev.type !== "start") sawContent = true;
            buffered.push(ev);
          }
          const errMsg = final?.stopReason === "error" ? (final.errorMessage || "error") : null;
          if (!errMsg || sawContent) {
            attempts.push({ attempt: attempts.length + 1, model: servedModel, key: key?.name || null, ok: !errMsg, error_class: errMsg ? classify(errMsg) : null, error: redact(errMsg, keys), waited_ms: 0, action: errMsg ? "error after content: passed to Pi" : "served" });
            if (keys.length) keyCursor.set(prov, keyIdx);
            break;
          }
          const cls = classify(errMsg);
          const act = nextAction(cls, sameKeyRetries, transport, keyIdx, keys.length, keysTried);
          const logA: AttemptLog = { attempt: attempts.length + 1, model: servedModel, key: key?.name || null, ok: false, error_class: cls, error: redact(errMsg, keys), waited_ms: 0, action: act.kind };
          attempts.push(logA);
          if (act.kind === "retry_same") { logA.waited_ms = act.wait; sameKeyRetries++; await sleep(act.wait, options?.signal); continue; }
          if (act.kind === "next_key") { keyIdx = (keyIdx + 1) % Math.max(1, keys.length); keysTried++; sameKeyRetries = 0; keyCursor.set(prov, keyIdx); continue; }
          moveOn = act.kind;
          break;
        }
        if (moveOn !== "fallback" || fixedModel) break;
        if (!transport.fallback_on.includes(attempts[attempts.length - 1].error_class as any)) break;
        // R11 provider fallback (routed mode only): nearest session tier on a provider not tried yet.
        const alt = candidatesFor(policy, "call", unavailable)
          .filter((c) => !triedProviders.has(splitId(c.model)[0]))
          .sort((a, b) => Math.abs(a.rank - (policy.models[servedTier]?.rank ?? 0)) - Math.abs(b.rank - (policy.models[servedTier]?.rank ?? 0)))[0];
        const altObj = alt ? modelObj(alt.model) : null;
        if (!alt || !altObj) break;
        record.policy.rules_checked.push(`R11 transport: ${servedModel} failed (${attempts[attempts.length - 1].error_class}) on every key; falling back to ${alt.model}`);
        record.policy.rule_fired = `${record.policy.rule_fired} + R11 provider_fallback`;
        servedModel = alt.model; servedTier = alt.tier; targetObj = altObj;
      }
      for (const ev of buffered) out.push(ev);
      out.end();
      record.transport = { attempts, served_model: servedModel, fell_back: servedModel !== d.model };
      if (servedModel !== d.model) { record.policy.decision = { ...record.policy.decision, tier: servedTier, model: servedModel, requested_model: d.model }; }

      const usage = recordCall(level, servedModel, callStart, final);
      const latency = usage.end_ms - callStart;
      record.actual_usage = { input: usage.input, cache_read: usage.cache_read, cache_write: usage.cache_write, output: usage.output, cost_usd: usage.cost_usd, cost_split: usage.cost_split };
      record.latency_ms = latency;
      record.error = usage.error;
      if (est) {
        const predicted = d.switched || !currentTier ? est.switch_next_usd : est.stay_next_usd;
        // Input side = the part the cache model controls (output length is a separate guess).
        const outPrice = (targetObj.cost?.output || 0) / 1e6;
        const predIn = predicted - est.output_tokens_est * outPrice;
        const actIn = usage.cost_split.input + usage.cost_split.cache_read + usage.cost_split.cache_write;
        const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
        record.estimate_check = {
          predicted_next_usd: predicted, actual_usd: usage.cost_usd, error_usd: r6(usage.cost_usd - predicted),
          predicted_input_side_usd: r6(predIn), actual_input_side_usd: r6(actIn), input_side_error_usd: r6(actIn - predIn),
          predicted_prompt_tokens: est.prompt_tokens_est, actual_prompt_tokens: usage.input + usage.cache_read + usage.cache_write,
          predicted_output_tokens: est.output_tokens_est, actual_output_tokens: usage.output,
        };
      }
      // R2 at run time: a model that answers "not found" (e.g. retired) is removed for the rest of the task.
      if (usage.error && classify(usage.error) === "not_found" && !unavailable.includes(servedModel) && !fixedModel) {
        unavailable.push(servedModel);
        record.policy.rules_checked.push(`R2 allowed_models: ${servedModel} answered not-found, removed for the rest of this task`);
      }
      // update cache state for the model that served the call
      const [rp] = splitId(servedModel);
      const rules = rulesFor(policy.providers, rp, targetObj.id);
      const promptTok = usage.input + usage.cache_read + usage.cache_write;
      if (!usage.error) {
        const cached = rules.explicitWrite ? usage.cache_read + usage.cache_write : (promptTok >= rules.minCacheable ? promptTok : 0);
        if (cached > 0) cache.set(servedModel, { lastRequestStartMs: callStart, cachedPrefixTokens: cached });
      }
      if (level === "call") {
        latencies.push(latency);
        lastPromptTokens = promptTok; lastOutputTokens = usage.output;
        const switchedNow = d.switched || (currentTier !== null && servedTier !== currentTier);
        if (switchedNow) { switches++; callsSinceSwitch = 0; } else callsSinceSwitch++;
        currentTier = servedTier;
        compactedSinceLastCall = false;
      }
      decisions.push(record);
      trace.write("decisions.jsonl", record);
      callIndex++;
    })().catch((e) => {
      const msg: any = {
        role: "assistant", content: [], api: ROUTED_API, provider: ROUTED_PROVIDER, model: ROUTED_MODEL,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "error", errorMessage: `routed-harness: ${e?.message || e}`, timestamp: Date.now(),
      };
      out.push({ type: "error", reason: "error", error: msg } as any);
      out.end();
    });
    return out;
  }

  // The routed model mirrors the smallest context window among session tiers.
  const sessionModels = policy.session_tiers.map((t) => policy.models[t].model).map((m) => { const [p, id] = splitId(m); return getModel(p as any, id as any) as any; }).filter(Boolean);
  pi.registerProvider(ROUTED_PROVIDER, {
    name: "Routed Harness",
    baseUrl: "http://routed-harness.local",
    apiKey: "routed-harness-uses-each-provider-key",
    api: ROUTED_API as any,
    models: [{
      id: ROUTED_MODEL, name: "Routed Harness (auto)", reasoning: true, input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: Math.min(...sessionModels.map((m: any) => m.contextWindow || 200000), 200000),
      maxTokens: Math.min(...sessionModels.map((m: any) => m.maxTokens || 32000), 32000),
    }],
    streamSimple: routedStream as any,
  });

  // ---------- level 2: sub-tasks ----------
  if (mode === "routed" && policy.subtasks.enabled) {
    pi.registerTool({
      name: "delegate_subtask",
      label: "Delegate sub-task",
      description: "Hand one narrow, self-contained sub-task to a fresh sub-agent that runs on a cheaper model chosen by the router. The sub-agent sees ONLY what you write in goal/context, not this conversation. Good for: exploring the repository to locate code (kind=explore), running the test suite and summarising failures (kind=run_tests), a small well-specified edit (kind=implement_small), a second-opinion review of a diff (kind=review). Returns the sub-agent's report.",
      promptSnippet: "Delegate narrow sub-tasks (explore, run_tests, implement_small, review) to a cheaper fresh sub-agent with a written spec",
      parameters: Type.Object({
        kind: Type.Union([Type.Literal("explore"), Type.Literal("run_tests"), Type.Literal("implement_small"), Type.Literal("review")]),
        goal: Type.String({ description: "One or two sentences: what the sub-agent must find out or do." }),
        context: Type.String({ description: "Everything the sub-agent needs that you already know: relevant files, commands, findings so far." }),
        deliverable: Type.String({ description: "Exactly what the report must contain." }),
      }),
      async execute(_id: string, params: SubtaskSpec, signal: AbortSignal) {
        const t0 = Date.now();
        const spec = specText(params);
        const fake = extractFeatures([{ role: "user", content: spec }], policy.floors.sensitive_path_patterns);
        const lowSpec = spec.toLowerCase();
        fake.sensitive_paths = policy.floors.sensitive_path_patterns.filter((p) => lowSpec.includes(p.toLowerCase()));
        const candidates = candidatesFor(policy, "subtask", unavailable);
        const engineOut = engine.decide({ level: "subtask", features: fake, candidates, currentTier: null, subtaskKind: params.kind, kindToTier: policy.subtasks.kind_to_tier });
        const d = decide(policy, engineOut, {
          level: "subtask", features: fake, signals: [], currentTier: null, switchesSoFar: switches, callsSinceSwitch, quietCalls,
          spentUsd: spent(), medianLatencyMs: null, unavailableModels: unavailable, estimateFor: () => null,
        });
        const decisionMs = Date.now() - t0;
        decisionMsTotal += decisionMs;
        const res = await runSubtask(d.model, d.effort, params, process.cwd(), policy.subtasks.timeout_seconds, signal);
        for (const c of res.calls) {
          const cu: CallUsage = { call_index: callIndex, level: "subtask", model: d.model, start_ms: c.start_ms, end_ms: c.end_ms, input: c.input, cache_read: c.cache_read, cache_write: c.cache_write, output: c.output, cost_usd: c.cost_usd, cost_split: c.cost_split, error: null };
          calls.push(cu); trace.write("calls.jsonl", cu);
        }
        const sum = (k: "input" | "cache_read" | "cache_write" | "output" | "cost_usd") => res.calls.reduce((a, c) => a + (c as any)[k], 0);
        const record: any = {
          schema: "routed-harness.decision.v1", ts: new Date(t0).toISOString(), session_id: sessionId, label, call_index: callIndex, level: "subtask",
          subtask_kind: params.kind, policy_version: policy.policy_version,
          engine: { input: { features: fake, signals: [], current_tier: null, candidates: candidates.map((c) => c.tier) }, output: engineOut },
          policy: { rule_fired: d.rule_fired, rules_checked: d.rules_checked, decision: { tier: d.tier, model: d.model, effort: d.effort }, switched: false, from_model: currentTier ? policy.models[currentTier].model : null },
          estimate: null,
          context_loss: { what_happens: "fresh context: the child gets only the written spec below plus Pi's default system prompt and tools; none of the parent's history, thinking or cache", spec_chars: spec.length, spec },
          decision_ms: decisionMs,
          actual_usage: { calls: res.calls.length, input: sum("input"), cache_read: sum("cache_read"), cache_write: sum("cache_write"), output: sum("output"), cost_usd: sum("cost_usd") },
          latency_ms: res.wall_ms, error: res.error, outcome: null,
        };
        decisions.push(record); trace.write("decisions.jsonl", record); callIndex++;
        const header = `[sub-task on ${d.model} (${d.effort}), ${res.calls.length} calls, $${sum("cost_usd").toFixed(4)}${res.ok ? "" : ", FAILED: " + res.error}]`;
        return { content: [{ type: "text", text: `${header}\n${res.text}` }], details: { model: d.model, cost_usd: sum("cost_usd") } };
      },
    } as any);
  }

  // ---------- lifecycle ----------
  pi.on("session_start", async (_e: any, ctx: any) => {
    registry = ctx.modelRegistry;
    try { sessionId = ctx.sessionManager.getSessionId?.() || sessionId; } catch { /* keep */ }
    trace = new TraceWriter(path.join(logRoot, sessionId));
    trace.write("decisions.jsonl", {
      schema: "routed-harness.startup.v1", ts: new Date().toISOString(), session_id: sessionId, label, mode,
      policy_version: policy.policy_version, policy_path: policyPath, engine: engine.name,
      pi_version: process.env.npm_package_version || null, extension_dir: dir, cwd: process.cwd(),
      note: "proves the plugin was loaded in this run",
    });
    if (mode !== "routed") {
      // Configs A and B: keep the launch model for every call, but send it through routed/auto
      // so the R11 transport guardrails (backoff, key rotation) apply to A and B as well.
      const m = ctx.model;
      if (!isChild && m && m.provider !== ROUTED_PROVIDER && process.env.ROUTER_PINNED_DIRECT !== "1" && (policy as any).transport?.pinned_through_router !== false) {
        const routed = registry.find(ROUTED_PROVIDER, ROUTED_MODEL);
        if (routed) {
          fixedModel = `${m.provider}/${m.id}`;
          await pi.setModel(routed);
          trace.write("decisions.jsonl", { schema: "routed-harness.event.v1", ts: new Date().toISOString(), session_id: sessionId, event: "pinned_through_router", model: fixedModel, note: "routing off; one model for every call; only R11 transport guardrails apply" });
        }
      }
      return;
    }
    // Start-up check (prediction P1.3): every configured model must exist, have a key and answer.
    const all = [...new Set([...policy.session_tiers, ...policy.subtask_tiers, policy.utility_tier].map((t) => policy.models[t].model))];
    const results: any[] = [];
    for (const full of all) {
      const m = modelObj(full);
      if (!m) { unavailable.push(full); results.push({ model: full, ok: false, error: "not in Pi's model registry" }); continue; }
      if (!policy.startup_check.ping_models) { results.push({ model: full, ok: true, pinged: false }); continue; }
      try {
        const auth = await registry.getApiKeyAndHeaders(m);
        const r: any = await completeSimple(m, { messages: [{ role: "user", content: "Reply with the word ok.", timestamp: Date.now() }] } as any, { apiKey: auth?.apiKey || undefined, headers: auth?.headers || undefined, maxTokens: 64 } as any);
        // A busy or rate-limited answer still proves the model exists and the key works;
        // only "not found", a bad key or an unknown error removes the model.
        const cls = r.stopReason === "error" ? classify(r.errorMessage) : null;
        const ok = r.stopReason !== "error" || cls === "rate_limit" || cls === "overloaded" || cls === "daily_quota";
        if (!ok) unavailable.push(full);
        results.push({ model: full, ok, error_class: cls, error: r.stopReason === "error" ? redact(r.errorMessage, keysFor(m.provider, transport)) : null, cost_usd: r.usage?.cost?.total || 0 });
        if (r.usage) calls.push({ call_index: -1, level: "startup_check", model: full, start_ms: Date.now(), end_ms: Date.now(), input: r.usage.input || 0, cache_read: r.usage.cacheRead || 0, cache_write: r.usage.cacheWrite || 0, output: r.usage.output || 0, cost_usd: r.usage.cost?.total || 0, cost_split: { input: r.usage.cost?.input || 0, cache_read: r.usage.cost?.cacheRead || 0, cache_write: r.usage.cost?.cacheWrite || 0, output: r.usage.cost?.output || 0 }, error: ok ? null : r.errorMessage });
      } catch (e: any) { unavailable.push(full); results.push({ model: full, ok: false, error: String(e?.message || e) }); }
    }
    trace.write("decisions.jsonl", { schema: "routed-harness.startup_check.v1", ts: new Date().toISOString(), session_id: sessionId, results, unavailable: [...unavailable] });
    if (candidatesFor(policy, "call", unavailable).length === 0) {
      mode = "pinned";
      console.error("[routed-harness] no session model passed the start-up check; routing OFF, staying on the launch model");
      return;
    }
    const routed = registry.find(ROUTED_PROVIDER, ROUTED_MODEL);
    if (routed) await pi.setModel(routed);
  });

  // Compaction rewrites the history the cache was keyed on: treat it as a cache reset.
  pi.on("session_compact", async () => {
    compactedSinceLastCall = true;
    for (const k of cache.keys()) cache.delete(k);
    trace.write("decisions.jsonl", { schema: "routed-harness.event.v1", ts: new Date().toISOString(), session_id: sessionId, event: "compaction", effect: "all model caches marked cold" });
  });

  // Observe-only accounting for pinned runs (configs A and B): latency + usage per call.
  pi.on("before_provider_request", () => { if (mode === "pinned" && !fixedModel) pendingObserve = { start: Date.now() }; return undefined; });
  pi.on("message_end", async (e: any) => {
    if (mode !== "pinned" || fixedModel || e.message?.role !== "assistant") return;
    const m = e.message;
    recordCall("call", `${m.provider}/${m.model}`, pendingObserve?.start || m.timestamp || Date.now(), m);
    if (pendingObserve) latencies.push(Date.now() - pendingObserve.start);
    pendingObserve = null;
    callIndex++;
  });

  pi.on("agent_end", async (_e: any, ctx: any) => writeReceipt(ctx));

  // ---------- /route: explain, receipt, kill switch ----------
  pi.registerCommand("route", {
    description: "Routed Harness: /route (last decisions) | /route why N | /route receipt | /route off [provider/model] | /route on",
    handler: async (args: string, ctx: any) => {
      const [cmd, arg] = (args || "").trim().split(/\s+/);
      const say = (t: string) => (ctx.hasUI ? ctx.ui.notify(t, "info") : console.log(t));
      if (cmd === "off") {
        const target = arg || policy.pinned_model_when_off;
        const [p, id] = splitId(target);
        const m = ctx.modelRegistry.find(p, id);
        if (!m) return say(`Unknown model ${target}`);
        await pi.setModel(m);
        mode = "pinned";
        trace.write("decisions.jsonl", { schema: "routed-harness.event.v1", ts: new Date().toISOString(), session_id: sessionId, event: "kill_switch", pinned: target });
        return say(`Routing OFF (R1 kill switch). Pi is pinned to ${target}. Use /route on to resume.`);
      }
      if (cmd === "on") {
        const m = ctx.modelRegistry.find(ROUTED_PROVIDER, ROUTED_MODEL);
        await pi.setModel(m);
        mode = "routed";
        fixedModel = null;
        return say("Routing ON. Every call is now decided by the router (policy " + policy.policy_version + ").");
      }
      if (cmd === "receipt") return writeReceipt(ctx);
      if (cmd === "why") {
        const d = decisions.find((x) => x.call_index === Number(arg));
        return say(d ? JSON.stringify(d, null, 2) : `No decision #${arg}`);
      }
      const last = decisions.slice(-5);
      say(last.length ? `Routing is ${mode.toUpperCase()} (policy ${policy.policy_version}, engine ${engine.name}). Latest decisions:\n` + last.map(plain).join("\n") : `Routing is ${mode.toUpperCase()}. No decisions yet.`);
    },
  });
}
