// Stay-vs-switch cost model (requirement 3). Pure functions; prices come from Pi's
// model registry (USD per million tokens), so the estimate uses the same price sheet
// Pi uses to compute the cost of every call.
// Written for this project (not forked).

export interface Price { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface ModelCacheState {
  lastRequestStartMs: number | null; // Anthropic: TTL counts from the start of the last request that read/wrote the cache
  cachedPrefixTokens: number;        // tokens the provider reported as cache read + cache write on that call
}
export interface CostInputs {
  nowMs: number;
  promptTokensNext: number;        // estimated input-side tokens of the next call
  outputTokensEst: number;
  growthPerCallEst: number;        // new tokens added per later call (tool results + output)
  horizonCalls: number;
  compactedSinceLastCall: boolean; // a compaction rewrites the history = cache reset
}
export interface ProviderCacheRules { ttlSeconds: number; explicitWrite: boolean; minCacheable: number }

// Provider facts used by the model (sources in DESIGN.md):
// Anthropic prompt caching: 5-minute TTL refreshed on every hit, write = 1.25x input,
// read = 0.1x input, minimum cacheable prompt 1,024 tokens (Sonnet 4.6), 4,096 (Haiku 4.5).
export function minCacheableTokens(modelId: string): number {
  if (/haiku-5-5/.test(modelId)) return 512;   // Haiku 5.5: 512-token minimum
  if (/haiku-4-5/.test(modelId)) return 4096;
  if (/gemini-4|hydrogen/.test(modelId)) return 4096; // Google: implicit cache applies from 4,096 tokens
  if (/^claude/.test(modelId)) return 1024;
  return 1024; // OpenAI: caching starts at 1,024 tokens
}

export function isWarm(st: ModelCacheState | undefined, rules: ProviderCacheRules, nowMs: number, compacted: boolean): boolean {
  if (!st || st.lastRequestStartMs === null || compacted) return false;
  if (st.cachedPrefixTokens <= 0) return false;
  return nowMs - st.lastRequestStartMs < rules.ttlSeconds * 1000;
}

/** Cost in USD of ONE call with `prompt` input tokens, given what the provider has cached. */
export function callCost(p: Price, rules: ProviderCacheRules, prompt: number, cachedTokens: number, output: number): { usd: number; read: number; write: number; uncached: number } {
  const per = 1e-6;
  const cacheable = prompt >= rules.minCacheable;
  const read = cacheable ? Math.min(cachedTokens, prompt) : 0;
  const rest = prompt - read;
  if (rules.explicitWrite && cacheable) {
    // Anthropic-style: everything after the cached prefix is written to the cache at the write premium.
    return { usd: (read * p.cacheRead + rest * p.cacheWrite + output * p.output) * per, read, write: rest, uncached: 0 };
  }
  return { usd: (read * p.cacheRead + rest * p.input + output * p.output) * per, read, write: 0, uncached: rest };
}

export interface Estimate {
  prompt_tokens_est: number;
  output_tokens_est: number;
  current_cache_warm: boolean;
  target_cache_warm: boolean;
  idle_seconds: number | null;
  stay_next_usd: number;
  switch_next_usd: number;
  stay_horizon_usd: number;
  switch_horizon_usd: number;
  horizon_calls: number;
  switch_penalty_next_usd: number;   // switch_next - stay_next (>0 means switching makes the next call dearer)
  break_even_calls: number | null;   // calls until the switch pays back; null = never within reason
}

function horizon(p: Price, rules: ProviderCacheRules, first: { prompt: number; cached: number }, inp: CostInputs): number {
  let total = callCost(p, rules, first.prompt, first.cached, inp.outputTokensEst).usd;
  let prompt = first.prompt;
  for (let k = 1; k < inp.horizonCalls; k++) {
    const cachedNow = prompt; // after a call the whole prompt is cached (if cacheable)
    prompt = prompt + inp.growthPerCallEst;
    total += callCost(p, rules, prompt, cachedNow, inp.outputTokensEst).usd;
  }
  return total;
}

export function estimate(
  cur: { price: Price; rules: ProviderCacheRules; state: ModelCacheState | undefined },
  tgt: { price: Price; rules: ProviderCacheRules; state: ModelCacheState | undefined },
  inp: CostInputs,
): Estimate {
  const curWarm = isWarm(cur.state, cur.rules, inp.nowMs, inp.compactedSinceLastCall);
  const tgtWarm = isWarm(tgt.state, tgt.rules, inp.nowMs, inp.compactedSinceLastCall);
  const curCached = curWarm ? (cur.state as ModelCacheState).cachedPrefixTokens : 0;
  const tgtCached = tgtWarm ? (tgt.state as ModelCacheState).cachedPrefixTokens : 0;
  const stayNext = callCost(cur.price, cur.rules, inp.promptTokensNext, curCached, inp.outputTokensEst).usd;
  const switchNext = callCost(tgt.price, tgt.rules, inp.promptTokensNext, tgtCached, inp.outputTokensEst).usd;
  const stayH = horizon(cur.price, cur.rules, { prompt: inp.promptTokensNext, cached: curCached }, inp);
  const switchH = horizon(tgt.price, tgt.rules, { prompt: inp.promptTokensNext, cached: tgtCached }, inp);
  // steady-state per-call saving once both caches are warm
  const steadyPrompt = inp.promptTokensNext + inp.growthPerCallEst;
  const steadyCur = callCost(cur.price, cur.rules, steadyPrompt, inp.promptTokensNext, inp.outputTokensEst).usd;
  const steadyTgt = callCost(tgt.price, tgt.rules, steadyPrompt, inp.promptTokensNext, inp.outputTokensEst).usd;
  const penalty = switchNext - stayNext;
  const saving = steadyCur - steadyTgt;
  let breakEven: number | null;
  if (penalty <= 0) breakEven = 0;
  else if (saving <= 0) breakEven = null;
  else breakEven = Math.ceil(penalty / saving);
  const lastStart = cur.state?.lastRequestStartMs ?? null;
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  return {
    prompt_tokens_est: Math.round(inp.promptTokensNext),
    output_tokens_est: Math.round(inp.outputTokensEst),
    current_cache_warm: curWarm,
    target_cache_warm: tgtWarm,
    idle_seconds: lastStart === null ? null : Math.round((inp.nowMs - lastStart) / 1000),
    stay_next_usd: r(stayNext),
    switch_next_usd: r(switchNext),
    stay_horizon_usd: r(stayH),
    switch_horizon_usd: r(switchH),
    horizon_calls: inp.horizonCalls,
    switch_penalty_next_usd: r(penalty),
    break_even_calls: breakEven,
  };
}
