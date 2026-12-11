// Decision engines. An engine only ADVISES: it returns a tier (model + effort) and a
// confidence. It never sees the policy's floors or ceilings and cannot apply them.
// Both engines use no LLM. Swap them with "engine" in policy.json, or the
// ROUTER_ENGINE env var; the policy code is the same for both.
// Written for this project (not forked).

import type { Features } from "./features.ts";

export interface Candidate { tier: string; model: string; effort: string; rank: number }
export interface EngineInput {
  level: "call" | "subtask";
  features: Features;
  candidates: Candidate[];     // allowed tiers for this level, cheapest first
  currentTier: string | null;  // tier of the previous call in this session
  subtaskKind?: string;
  /** policy.subtasks.kind_to_tier: which tier each sub-task kind should use. */
  kindToTier?: Record<string, string>;
}
export interface EngineOutput {
  engine: string;
  tier: string;
  model: string;
  effort: string;
  confidence: number;          // 0.5 .. 1.0
  reasons: string[];
}
export interface Engine { name: string; decide(input: EngineInput): EngineOutput }

function pick(c: Candidate[], tier: string): Candidate {
  return c.find((x) => x.tier === tier) || c[c.length - 1];
}
function out(engine: string, c: Candidate, confidence: number, reasons: string[]): EngineOutput {
  return { engine, tier: c.tier, model: c.model, effort: c.effort, confidence: Math.round(confidence * 100) / 100, reasons };
}

/** Engine 1: hand-written rules over session features. */
export class RulesEngine implements Engine {
  name = "rules";
  decide(input: EngineInput): EngineOutput {
    const { features: f, candidates: c } = input;
    const cheapest = c[0];
    const strongest = c[c.length - 1];
    if (input.level === "subtask") {
      const kind = input.subtaskKind || "explore";
      const wanted = input.kindToTier?.[kind];
      const hit = wanted ? c.find((x) => x.tier === wanted) : undefined;
      if (hit) return out(this.name, hit, 0.7, [`sub-task kind '${kind}' maps to tier ${hit.tier} (policy kind_to_tier)`]);
      const map: Record<string, number> = { explore: 0, run_tests: 0, implement_small: 1, review: 2 };
      const idx = Math.min(c.length - 1, map[kind] ?? 1);
      return out(this.name, c[idx], 0.7, [`sub-task kind '${kind}' maps to tier ${c[idx].tier}${wanted ? ` (wanted ${wanted}, not available)` : ""}`]);
    }
    let score = 0;
    const reasons: string[] = [];
    if (f.call_index === 0) {
      if (f.task_chars > 4000) { score += 1; reasons.push("long task text"); }
      if (f.task_has_traceback) { score += 1; reasons.push("task contains a stack trace"); }
      if (f.task_hard_keywords >= 2) { score += 1; reasons.push(`${f.task_hard_keywords} hard-fix keywords in task`); }
    }
    if (f.failed_commands_recent >= 2) { score += 2; reasons.push(`${f.failed_commands_recent} failed commands in last 6 tool results`); }
    if (f.failing_tests_recent && f.call_index > 3) { score += 2; reasons.push("tests failing after turn 3"); }
    if (f.max_same_file_edits >= 3) { score += 2; reasons.push(`same file edited ${f.max_same_file_edits} times`); }
    if (f.turns_without_edit >= 8) { score += 2; reasons.push(`${f.turns_without_edit} turns without an edit`); }
    if (f.tests_passed_last) { score -= 3; reasons.push("latest test run passed"); }
    const up = score >= 2;
    const chosen = up ? strongest : cheapest;
    if (reasons.length === 0) reasons.push("no difficulty signals: cheapest allowed tier");
    const confidence = Math.min(0.95, 0.6 + 0.08 * Math.abs(score - 1.5));
    return out(this.name, chosen, confidence, reasons);
  }
}

/** Engine 2: a small logistic model, p(needs strong tier) = sigmoid(w.x + b).
 * Weights live in policy/engine2-weights.json and can be refit from tuning traces
 * with scripts/fit_engine2.py. */
export class LogisticEngine implements Engine {
  name = "logistic";
  weights: { bias: number; threshold: number; w: Record<string, number> };
  constructor(weights: { bias: number; threshold: number; w: Record<string, number> }) { this.weights = weights; }
  vector(f: Features): Record<string, number> {
    return {
      first_call: f.call_index === 0 ? 1 : 0,
      log_task_chars: Math.log10(1 + f.task_chars),
      task_has_traceback: f.task_has_traceback ? 1 : 0,
      task_hard_keywords: f.task_hard_keywords,
      failed_commands_recent: f.failed_commands_recent,
      failing_tests_recent: f.failing_tests_recent ? 1 : 0,
      tests_passed_last: f.tests_passed_last ? 1 : 0,
      max_same_file_edits: f.max_same_file_edits,
      turns_without_edit: Math.min(f.turns_without_edit, 20),
      log_call_index: Math.log10(1 + f.call_index),
    };
  }
  decide(input: EngineInput): EngineOutput {
    const c = input.candidates;
    if (input.level === "subtask") {
      const r = new RulesEngine().decide(input);
      return { ...r, engine: this.name, reasons: [...r.reasons, "(sub-tasks use the same kind table in both engines)"] };
    }
    const x = this.vector(input.features);
    let z = this.weights.bias;
    const contrib: [string, number][] = [];
    for (const [k, v] of Object.entries(x)) {
      const w = this.weights.w[k] ?? 0;
      z += w * v;
      if (w * v !== 0) contrib.push([k, w * v]);
    }
    const p = 1 / (1 + Math.exp(-z));
    const chosen = p >= this.weights.threshold ? c[c.length - 1] : c[0];
    contrib.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    const reasons = [`p(strong)=${p.toFixed(2)}`, ...contrib.slice(0, 3).map(([k, v]) => `${k} ${v >= 0 ? "+" : ""}${v.toFixed(2)}`)];
    return out(this.name, chosen, Math.max(p, 1 - p), reasons);
  }
}

export function makeEngine(name: string, weights: any): Engine {
  if (name === "logistic") return new LogisticEngine(weights);
  return new RulesEngine();
}
