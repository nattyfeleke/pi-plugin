// PROBE (requirement 9): does a model change made DURING an agent run take effect at
// the next LLM call? Load this extension alone (no router) in a Harbor or local run:
//   pi -p --mode json -e probes/setmodel-probe.ts --model google/gemini-3.1-flash-lite-preview "<a task that needs several tool calls>"
// After the FIRST assistant turn it calls pi.setModel(PROBE_TARGET). Then it logs which
// model produced every assistant message. If the change applied at the next call, the
// second message comes from PROBE_TARGET; if it only applies from the next prompt, every
// message in this one-prompt run stays on the launch model.
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import * as fs from "node:fs";

export default function (pi: ExtensionAPI) {
  const target = process.env.PROBE_TARGET || "google/gemini-3.5-flash-lite";
  const out = process.env.PROBE_OUT || "setmodel-probe.jsonl";
  let turns = 0;
  const log = (r: any) => { fs.appendFileSync(out, JSON.stringify({ ts: new Date().toISOString(), ...r }) + "\n"); console.error("[probe] " + JSON.stringify(r)); };
  pi.on("turn_end", async (_e: any, ctx: any) => {
    turns++;
    if (turns === 1) {
      const [p, id] = [target.slice(0, target.indexOf("/")), target.slice(target.indexOf("/") + 1)];
      const m = ctx.modelRegistry.find(p, id);
      const ok = m ? await pi.setModel(m) : false;
      log({ event: "setModel_called_mid_run", target, ok, session_model_now: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null });
    }
  });
  pi.on("message_end", async (e: any, ctx: any) => {
    if (e.message?.role !== "assistant") return;
    log({ event: "assistant_message", turn: turns, served_by: `${e.message.provider}/${e.message.model}`, session_model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null });
  });
}
