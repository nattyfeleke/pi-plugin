// The policy: takes the engine's advice and decides. Every rule here has an id
// (R1..R10) that matches POLICY.md and is written into each decision record.
// Floors (R3) are applied LAST, after the engine and every other rule, so nothing an
// engine says (and nothing in the task text) can end below a floor.
// Written for this project (not forked).

import type { Features } from "./features.ts";
import type { EngineOutput, Candidate } from "./engines.ts";
import type { Estimate } from "./switchcost.ts";

export interface Policy {
  policy_version: string;
  routing_enabled: boolean;
  engine: string;
  models: Record<string, { model: string; effort: string; rank: number }>;
  session_tiers: string[];
  subtask_tiers: string[];
  utility_tier: string;
  pinned_model_when_off: string;
  baseline_model_A: string;
  cost_ceiling_usd_per_task: number;
  cost_soft_limit_fraction: number;
  latency_target_ms: number;
  floors: { sensitive_path_patterns: string[]; min_tier: string };
  step_up: { min_signals: number; failed_commands_in_last_6_tool_results: number; failing_tests_after_turn: number; same_file_edits: number; turns_without_edit: number };
  step_down: { requires_tests_passing: boolean; quiet_calls: number; payback_horizon_calls: number };
  no_switch: { max_switches_per_task: number; cooldown_calls: number };
  providers: Record<string, { cache_ttl_seconds: number; explicit_cache_write: boolean }>;
  subtasks: { enabled: boolean; timeout_seconds: number; kind_to_tier: Record<string, string> };
  startup_check: { ping_models: boolean };
}

export interface PolicyState {
  level: "call" | "subtask" | "utility";
  features: Features;
  signals: string[];
  currentTier: string | null;      // null = first call of the session
  switchesSoFar: number;
  callsSinceSwitch: number;
  quietCalls: number;              // consecutive calls with no active signal
  spentUsd: number;
  medianLatencyMs: number | null;  // last 5 calls
  unavailableModels: string[];     // failed the start-up check (R2)
  estimateFor: (tier: string) => Estimate | null;
}

export interface PolicyDecision {
  tier: string;
  model: string;
  effort: string;
  rule_fired: string;              // the rule that decided the final tier
  rules_checked: string[];         // every rule that was evaluated, with its verdict
  switched: boolean;
}

export function candidatesFor(p: Policy, level: "call" | "subtask", unavailable: string[] = []): Candidate[] {
  const tiers = level === "subtask" ? p.subtask_tiers : p.session_tiers;
  return tiers
    .filter((t) => p.models[t] && !unavailable.includes(p.models[t].model))
    .map((t) => ({ tier: t, model: p.models[t].model, effort: p.models[t].effort, rank: p.models[t].rank }))
    .sort((a, b) => a.rank - b.rank);
}

const rank = (p: Policy, t: string | null) => (t && p.models[t] ? p.models[t].rank : 0);

export function decide(p: Policy, engine: EngineOutput, s: PolicyState): PolicyDecision {
  const checked: string[] = [];
  const level = s.level === "subtask" ? "subtask" : "call";
  const allowed = candidatesFor(p, level, s.unavailableModels);
  let tier = engine.tier;
  let fired = "advice accepted";

  // R2: allowed models only (and only models that passed the start-up check).
  if (!allowed.some((c) => c.tier === tier)) {
    const want = rank(p, tier);
    const nearest = [...allowed].sort((a, b) => Math.abs(a.rank - want) - Math.abs(b.rank - want) || b.rank - a.rank)[0];
    checked.push(`R2 allowed_models: '${tier}' not allowed here -> '${nearest.tier}'`);
    tier = nearest.tier;
    fired = "R2 allowed_models";
  } else checked.push("R2 allowed_models: ok");

  if (s.level === "utility") {
    // R10: utility calls (Pi's compaction summaries) have no tools and a fresh prompt.
    tier = p.utility_tier;
    checked.push(`R10 fresh_context: utility call -> '${tier}'`);
    fired = "R10 fresh_context";
  } else if (s.level === "subtask") {
    checked.push("R10 fresh_context: sub-task starts with a cold cache, no switch cost");
    fired = fired === "advice accepted" ? "R10 fresh_context" : fired;
  } else if (s.currentTier === null) {
    // R8: the first call of a session has no warm cache, so choosing any model is free.
    checked.push(`R8 first_call: accept '${tier}' (cache is cold anyway)`);
    fired = fired === "advice accepted" ? "R8 first_call" : fired;
  } else if (tier === s.currentTier) {
    checked.push("no change: advice matches current tier");
    fired = "no change";
  } else {
    const up = rank(p, tier) > rank(p, s.currentTier);
    const block = (rule: string, why: string) => { checked.push(`${rule}: blocked, ${why}`); tier = s.currentTier as string; fired = `${rule} (blocked)`; };
    // R7: no-switch guards.
    if (s.switchesSoFar >= p.no_switch.max_switches_per_task) {
      block("R7 no_switch", `already ${s.switchesSoFar} switches (max ${p.no_switch.max_switches_per_task})`);
    } else if (s.callsSinceSwitch < p.no_switch.cooldown_calls) {
      block("R7 no_switch", `only ${s.callsSinceSwitch} calls since last switch (cooldown ${p.no_switch.cooldown_calls})`);
    } else if (up) {
      const needed = s.medianLatencyMs !== null && s.medianLatencyMs > p.latency_target_ms ? Math.max(2, p.step_up.min_signals) : p.step_up.min_signals;
      if (needed > p.step_up.min_signals) checked.push(`R9 latency_guard: median call ${s.medianLatencyMs} ms > target ${p.latency_target_ms} ms, step-up needs ${needed} signals`);
      if (s.spentUsd >= p.cost_ceiling_usd_per_task * p.cost_soft_limit_fraction) {
        block("R4 cost_ceiling", `spent $${s.spentUsd.toFixed(3)} >= soft limit, no step-ups`);
      } else if (s.signals.length < needed) {
        block(needed > p.step_up.min_signals ? "R9 latency_guard" : "R5 step_up", `${s.signals.length} run signal(s) active, ${needed} needed`);
      } else {
        checked.push(`R5 step_up: allowed, signals [${s.signals.join(", ")}]`);
        fired = "R5 step_up";
      }
    } else {
      const est = s.estimateFor(tier);
      const cold = est ? !est.current_cache_warm : false;
      const testsOk = !p.step_down.requires_tests_passing || s.features.tests_passed_last;
      const quiet = s.quietCalls >= p.step_down.quiet_calls;
      const pays = est !== null && est.break_even_calls !== null && est.break_even_calls <= p.step_down.payback_horizon_calls;
      if (cold) {
        checked.push("R6 step_down: allowed, current cache is cold (idle past TTL or compaction)");
        fired = "R6 step_down";
      } else if (!(testsOk && quiet)) {
        block("R6 step_down", `needs passing tests and ${p.step_down.quiet_calls} quiet calls (tests_passed=${s.features.tests_passed_last}, quiet=${s.quietCalls})`);
      } else if (!pays) {
        block("R6 step_down", `switch does not pay back within ${p.step_down.payback_horizon_calls} calls (break-even ${est?.break_even_calls ?? "never"})`);
      } else {
        checked.push(`R6 step_down: allowed, pays back in ${est?.break_even_calls} calls`);
        fired = "R6 step_down";
      }
    }
  }

  // R4: hard cost ceiling. Above it, use the cheapest allowed tier (floors still apply below).
  if (s.spentUsd >= p.cost_ceiling_usd_per_task && s.level !== "utility") {
    const cheapest = allowed[0].tier;
    if (rank(p, tier) > rank(p, cheapest)) {
      checked.push(`R4 cost_ceiling: spent $${s.spentUsd.toFixed(3)} >= $${p.cost_ceiling_usd_per_task}, -> '${cheapest}'`);
      tier = cheapest;
      fired = "R4 cost_ceiling";
    }
  }

  // R3: floors for sensitive paths. Applied last; overrides R4-R9 and the engine.
  if (s.features.sensitive_paths.length > 0 && s.level !== "utility") {
    const floorRank = rank(p, p.floors.min_tier);
    if (rank(p, tier) < floorRank) {
      const floorTier = allowed.find((c) => c.rank >= floorRank)?.tier ?? p.floors.min_tier;
      checked.push(`R3 floor: sensitive path ${JSON.stringify(s.features.sensitive_paths[0])} -> at least '${floorTier}'`);
      tier = floorTier;
      fired = "R3 floor";
    } else checked.push("R3 floor: sensitive path seen, tier already at or above floor");
  }

  const m = p.models[tier];
  return {
    tier,
    model: m.model,
    effort: m.effort,
    rule_fired: fired,
    rules_checked: checked,
    switched: s.level === "call" && s.currentTier !== null && tier !== s.currentTier,
  };
}
