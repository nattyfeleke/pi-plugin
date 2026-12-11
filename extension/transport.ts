// Transport guardrails for free-tier keys (R11): what the router does when a provider
// answers 413, 429 or 503 before sending any content.
//
//   429 rate limit  -> wait (backoff), retry; then the next key for that provider;
//                      a daily-quota 429 skips the waiting and goes straight to the next key;
//                      a per-minute-quota 429 (e.g. Google's input tokens per minute) also goes
//                      straight to the next key, cycling through every key once per call (each
//                      key is a separate project with its own minute budget); only when all keys
//                      are over their minute budget does it wait (minute_backoff_ms) and retry.
//   503 overloaded  -> wait (backoff), retry the same key; then the next key.
//   413 too large   -> no retry on the same provider (it can't help).
//   keys used up    -> routed mode: another session tier on a DIFFERENT provider (logged);
//                      pinned mode (configs A and B): give up and let Pi's own retry handle it,
//                      so A and B stay on one model.
//
// Keys come from the environment only (never from the repo): NAME, NAME_2 ... NAME_5,
// where NAME is policy.transport.key_env[provider], e.g. GEMINI_API_KEY, GEMINI_API_KEY_2.

export type ErrClass = "rate_limit" | "daily_quota" | "minute_quota" | "overloaded" | "too_large" | "not_found" | "auth" | "other";

export interface TransportPolicy {
  key_env: Record<string, string>;
  max_keys: number;
  backoff_ms: number[];          // waits before each same-key retry, e.g. [2000, 6000]
  minute_backoff_ms?: number[];  // waits once every key is over its per-minute quota, e.g. [15000, 30000]
  fallback_on: ErrClass[];       // which errors may move a routed call to another provider
}

export const DEFAULT_TRANSPORT: TransportPolicy = {
  key_env: { google: "GEMINI_API_KEY", mistral: "MISTRAL_API_KEY", openrouter: "OPENROUTER_API_KEY", anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" },
  max_keys: 5,
  backoff_ms: [2000, 6000],
  minute_backoff_ms: [15000, 30000],
  fallback_on: ["rate_limit", "daily_quota", "minute_quota", "overloaded", "too_large"],
};

export function classify(message: string | null | undefined): ErrClass {
  const m = (message || "").toLowerCase();
  if (/\b413\b|too large|request entity|payload too large|exceeds the (maximum|context)|context length|too many tokens|maximum context/.test(m)) return "too_large";
  if (/(per[ _-]?day|perday|daily|requests per day|quota exceeded.*day|resource has been exhausted.*day)/.test(m) && /429|quota|exhausted|rate/.test(m)) return "daily_quota";
  if (/(per[ _-]?minute|perminute)/.test(m) && /429|quota|exhausted|rate/.test(m)) return "minute_quota";
  if (/\b429\b|rate.?limit|too many requests|resource.?exhausted|quota/.test(m)) return "rate_limit";
  if (/\b50[234]\b|overloaded|unavailable|server.?error|internal.?error|timed? ?out|fetch failed|socket hang up|econnreset/.test(m)) return "overloaded";
  if (/\b404\b|not[_ ]found|retired|deprecated/.test(m)) return "not_found";
  if (/\b401\b|\b403\b|api key not valid|invalid api key|unauthori[sz]ed|permission/.test(m)) return "auth";
  return "other";
}

export interface KeyRef { name: string; value: string }

/** All keys for a provider, in order: NAME, NAME_2 .. NAME_<max>. Values never leave this process except to the provider. */
export function keysFor(provider: string, t: TransportPolicy, env: Record<string, string | undefined> = process.env): KeyRef[] {
  const base = t.key_env[provider];
  if (!base) return [];
  const out: KeyRef[] = [];
  for (let i = 1; i <= t.max_keys; i++) {
    const name = i === 1 ? base : `${base}_${i}`;
    const v = env[name];
    if (v && v.trim()) out.push({ name, value: v.trim() });
  }
  return out;
}

export interface AttemptLog {
  attempt: number; model: string; key: string | null; ok: boolean;
  error_class: ErrClass | null; error: string | null; waited_ms: number; action: string;
}

/** Decide what to do after a failed attempt. Pure, so it can be unit-tested. */
export function nextAction(cls: ErrClass, sameKeyRetries: number, t: TransportPolicy, keyIndex: number, keyCount: number, keysTried: number = keyIndex + 1):
  { kind: "retry_same"; wait: number } | { kind: "next_key" } | { kind: "fallback" } | { kind: "give_up" } {
  const moreKeys = keyIndex + 1 < keyCount;
  if (cls === "minute_quota") {
    // Keys are separate projects, each with its own minute budget: try every key once (cyclic), then wait.
    if (keysTried < keyCount) return { kind: "next_key" };
    const waits = t.minute_backoff_ms || [15000, 30000];
    if (sameKeyRetries < waits.length) return { kind: "retry_same", wait: waits[sameKeyRetries] };
    return { kind: "fallback" };
  }
  if (cls === "too_large") return { kind: "fallback" };
  if (cls === "daily_quota") return moreKeys ? { kind: "next_key" } : { kind: "fallback" };
  if (cls === "rate_limit" || cls === "overloaded") {
    if (sameKeyRetries < t.backoff_ms.length) return { kind: "retry_same", wait: t.backoff_ms[sameKeyRetries] };
    return moreKeys ? { kind: "next_key" } : { kind: "fallback" };
  }
  return { kind: "give_up" };
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

/** Strip anything that looks like a key from an error message before it is logged. */
export function redact(s: string | null | undefined, keys: KeyRef[]): string | null {
  if (!s) return s ?? null;
  let o = s;
  for (const k of keys) if (k.value.length >= 8) o = o.split(k.value).join("[REDACTED-KEY]");
  return o.replace(/AIza[0-9A-Za-z_\-]{20,}/g, "[REDACTED-KEY]").replace(/sk-[A-Za-z0-9_\-]{12,}/g, "[REDACTED-KEY]").slice(0, 600);
}
