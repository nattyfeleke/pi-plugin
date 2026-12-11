// TEST ONLY. A scripted fake provider so the router can be exercised end to end
// without API keys or cost. It imitates Anthropic-style caching: a 5-minute cache
// per model, cache write premium on the uncached part.
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { createAssistantMessageEventStream, calculateCost } from "@mariozechner/pi-ai";

const caches = new Map<string, { t: number; tokens: number }>();
let reqCount = 0;

function chars(m: any): number {
  if (typeof m.content === "string") return m.content.length;
  return (m.content || []).reduce((a: number, b: any) => a + (b.text?.length || b.thinking?.length || JSON.stringify(b.arguments || "").length), 0);
}

const SUBTASK_STEP = { tool: "delegate_subtask", args: { kind: "explore", goal: "Find where x is defined", context: "Repo has src/a.py", deliverable: "file and line" } };
const SCRIPT: any[] = process.env.FAKE_CHILD === "1" ? [{ text: "x is defined in src/a.py line 1" }] : [
  ...(process.env.FAKE_SUBTASK === "1" ? [SUBTASK_STEP] : []),
  { tool: "bash", args: { command: "python3 -c \"print('1 failed, 2 passed'); raise SystemExit(1)\" # pytest" } },
  { tool: "bash", args: { command: "python3 -c \"print('1 failed, 2 passed'); raise SystemExit(1)\" # pytest -x" } },
  { tool: "write", args: { path: "src/a.py", content: "x = 1\n" } },
  { tool: "write", args: { path: "src/a.py", content: "x = 2\n" } },
  { tool: "write", args: { path: "src/a.py", content: "x = 3\n" } },
  { tool: "bash", args: { command: "python3 -c \"print('3 passed')\" # pytest" } },
  { tool: "read", args: { path: "src/a.py" } },
  { tool: "read", args: { path: "src/a.py" } },
  { tool: "read", args: { path: "src/a.py" } },
  { tool: "read", args: { path: "src/a.py" } },
  { tool: "write", args: { path: "payments/fee.py", content: "FEE = 0\n" } },
  { text: "Done. Fixed src/a.py." },
];

export default function (pi: ExtensionAPI) {
  const mk = (id: string, cost: any) => ({ id, name: id, reasoning: true, input: ["text"] as any, cost, contextWindow: 200000, maxTokens: 8000 });
  const models = () => [
      mk("fake-strong", { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }),
      mk("fake-mid", { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }),
      mk("fake-cheap", { input: 0.25, output: 2, cacheRead: 0.025, cacheWrite: 0 }),
  ];
  const streamFn = ((model: any, context: any, options: any) => {
      const s = createAssistantMessageEventStream();
      (async () => {

        // Failure injection for the R11 transport tests.
        reqCount++;
        const bad = (process.env.FAKE_BAD_KEYS || "").split(",").filter(Boolean);
        const fail = (code: string) => {
          const em: any = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "error", errorMessage: code, timestamp: Date.now() };
          s.push({ type: "error", reason: "error", error: em }); s.end();
        };
        if (options?.apiKey && bad.includes(options.apiKey)) return fail("429 Too Many Requests: quota exceeded for requests per day (key " + options.apiKey + ")");
        if (reqCount <= Number(process.env.FAKE_503_FIRST || 0)) return fail("503 Service Unavailable: model overloaded");
        if (process.env.FAKE_413_MODEL === model.id && (context.tools || []).length) return fail("413 Request too large for the free limit");
        const n = (context.messages || []).filter((m: any) => m.role === "assistant").length;
        const prompt = Math.round(((context.systemPrompt || "").length + (context.messages || []).reduce((a: number, m: any) => a + chars(m), 0)) / 4) + 3000;
        const c = caches.get(model.id);
        const warm = c && Date.now() - c.t < 300000 && prompt >= 1024;
        const read = warm ? Math.min(c!.tokens, prompt) : 0;
        caches.set(model.id, { t: Date.now(), tokens: prompt });
        const usage: any = { input: 0, output: 200, cacheRead: read, cacheWrite: prompt - read, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
        usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
        calculateCost(model, usage);
        const isUtility = !context.tools || context.tools.length === 0;
        const step = isUtility ? { text: "summary" } : SCRIPT[Math.min(n, SCRIPT.length - 1)];
        const content: any[] = [{ type: "thinking", thinking: `thinking by ${model.id} (effort ${options?.reasoning})`, thinkingSignature: "sig-" + model.id }];
        if (step.tool) content.push({ type: "toolCall", id: `call_${n}`, name: step.tool, arguments: step.args });
        else content.push({ type: "text", text: step.text });
        const msg: any = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, usage, stopReason: step.tool ? "toolUse" : "stop", timestamp: Date.now() };
        s.push({ type: "start", partial: msg });
        await new Promise((r) => setTimeout(r, 20));
        s.push({ type: "done", reason: msg.stopReason, message: msg });
        s.end();

      })();
      return s;
  }) as any;
  // "fake2" is a second fake provider, so provider fallback (R11) can be tested.
  pi.registerProvider("fake2", { baseUrl: "http://fake2.local", apiKey: "fake2", api: "fake-api" as any, models: models() as any, streamSimple: streamFn });
  pi.registerProvider("fake", {
    baseUrl: "http://fake.local", apiKey: "fake", api: "fake-api" as any,
    models: [
      mk("fake-strong", { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }),
      mk("fake-mid", { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }),
      mk("fake-cheap", { input: 0.25, output: 2, cacheRead: 0.025, cacheWrite: 0 }),
    ],
    streamSimple: streamFn,
  });
}
