// Session features read from the conversation Pi is about to send.
// Pure functions, no I/O: the same features feed both engines and the policy.
// Written for this project (not forked).

export interface Features {
  call_index: number;            // assistant turns already in the context (0 = first call)
  task_chars: number;            // length of the first user message (the task text)
  task_has_traceback: boolean;
  task_hard_keywords: number;    // count of words that usually mean a hard fix
  failed_commands_recent: number; // tool results with isError in the last 6 tool results
  failing_tests_recent: boolean; // the latest test command (within the last 6 tool results) reported failures
  tests_passed_last: boolean;    // the latest test command passed with no failures
  max_same_file_edits: number;   // most edits/writes to one file within the last 6 assistant turns
  turns_without_edit: number;    // assistant turns since the last edit/write (or since start)
  edits_total: number;
  sensitive_paths: string[];     // paths touched by tools that match a floor pattern
  other_model_thinking_blocks: number; // thinking blocks written by another model than `forModel`
  new_chars_since_last_assistant: number;
}

const HARD_WORDS = [
  "race", "concurren", "deadlock", "async", "thread", "regression", "segfault", "memory leak",
  "refactor", "migration", "serializ", "unicode", "encoding", "timezone", "performance", "flaky",
];
const TEST_CMD = /(pytest|py\.test|tox|nox|unittest|npm (run )?test|yarn test|pnpm test|jest|vitest|go test|cargo test|mvn test|gradle test|rspec|phpunit|make test)/i;
const TEST_FAIL = /(\b\d+ failed\b|\bFAILED\b|\bFAIL\b|AssertionError|Traceback \(most recent call last\)|\berror(s)? during collection\b|Tests? failed)/;
const TEST_PASS = /(\b\d+ passed\b|\bOK\b|\bPASS\b|All tests passed|\b0 failed\b)/;

function textOf(content: any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: any) => (b && b.type === "text" ? b.text : "")).join("\n");
}

function pathsInArgs(args: any): string[] {
  if (!args || typeof args !== "object") return [];
  const out: string[] = [];
  for (const k of ["path", "file", "file_path", "filePath", "goal", "context"]) {
    if (typeof args[k] === "string") out.push(args[k]);
  }
  return out;
}

export function extractFeatures(messages: any[], sensitivePatterns: string[], forModel?: { provider: string; id: string }): Features {
  const f: Features = {
    call_index: 0, task_chars: 0, task_has_traceback: false, task_hard_keywords: 0,
    failed_commands_recent: 0, failing_tests_recent: false, tests_passed_last: false,
    max_same_file_edits: 0, turns_without_edit: 0, edits_total: 0, sensitive_paths: [],
    other_model_thinking_blocks: 0, new_chars_since_last_assistant: 0,
  };
  const firstUser = messages.find((m) => m && m.role === "user");
  const task = firstUser ? textOf(firstUser.content) : "";
  f.task_chars = task.length;
  f.task_has_traceback = /Traceback \(most recent call last\)|^\s+at .+:\d+/m.test(task);
  const lowTask = task.toLowerCase();
  f.task_hard_keywords = HARD_WORDS.filter((w) => lowTask.includes(w)).length;

  const editsPerFile = new Map<string, number>();
  const editLog: { turn: number; path: string }[] = [];
  const toolCallArgs = new Map<string, { name: string; args: any }>();
  const toolResults: { name: string; isError: boolean; text: string; command: string }[] = [];
  const sensitive = new Set<string>();
  const lowPatterns = sensitivePatterns.map((p) => p.toLowerCase());
  const checkSensitive = (s: string) => {
    const low = s.toLowerCase();
    for (const p of lowPatterns) if (low.includes(p)) { sensitive.add(s.length > 120 ? s.slice(0, 120) : s); return; }
  };

  // The task text can RAISE a floor when it names a sensitive directory (payments/, auth/), never lower one.
  for (const p of lowPatterns) if (p.endsWith("/") && lowTask.includes(p)) { sensitive.add(`task text mentions '${p}'`); break; }

  let lastAssistantIdx = -1;
  messages.forEach((m, i) => {
    if (!m) return;
    if (m.role === "assistant") {
      lastAssistantIdx = i;
      f.call_index += 1;
      let editedThisTurn = false;
      for (const b of m.content || []) {
        if (b.type === "thinking" && forModel && (m.provider !== forModel.provider || m.model !== forModel.id)) {
          f.other_model_thinking_blocks += 1;
        }
        if (b.type === "toolCall") {
          toolCallArgs.set(b.id, { name: b.name, args: b.arguments });
          for (const p of pathsInArgs(b.arguments)) checkSensitive(p);
          if (b.name === "edit" || b.name === "write") {
            const p = String(b.arguments?.path ?? "");
            editLog.push({ turn: f.call_index, path: p });
            f.edits_total += 1;
            editedThisTurn = true;
          }
        }
      }
      f.turns_without_edit = editedThisTurn ? 0 : f.turns_without_edit + 1;
    } else if (m.role === "toolResult") {
      const call = toolCallArgs.get(m.toolCallId);
      toolResults.push({
        name: m.toolName,
        isError: !!m.isError,
        text: textOf(m.content).slice(-4000),
        command: call && typeof call.args?.command === "string" ? call.args.command : "",
      });
    }
  });

  const recent = toolResults.slice(-6);
  f.failed_commands_recent = recent.filter((r) => r.isError).length;
  const lastTest = [...toolResults].reverse().find((r) => r.name === "bash" && TEST_CMD.test(r.command));
  const lastRecentTest = [...recent].reverse().find((r) => r.name === "bash" && TEST_CMD.test(r.command));
  f.failing_tests_recent = !!lastRecentTest && (lastRecentTest.isError || TEST_FAIL.test(lastRecentTest.text));
  for (const e of editLog) if (e.turn > f.call_index - 6) editsPerFile.set(e.path, (editsPerFile.get(e.path) || 0) + 1);
  f.tests_passed_last = !!lastTest && !lastTest.isError && TEST_PASS.test(lastTest.text) && !TEST_FAIL.test(lastTest.text);
  f.max_same_file_edits = Math.max(0, ...editsPerFile.values());
  f.sensitive_paths = [...sensitive];
  if (f.call_index === 0) f.turns_without_edit = 0;

  let newChars = 0;
  for (let i = lastAssistantIdx + 1; i < messages.length; i++) newChars += textOf(messages[i]?.content).length;
  if (lastAssistantIdx < 0) newChars = messages.reduce((a, m) => a + textOf(m?.content).length, 0);
  f.new_chars_since_last_assistant = newChars;
  return f;
}

/** The run signals the policy counts for a step-up (requirement 6). */
export function activeSignals(f: Features, cfg: any): string[] {
  const s: string[] = [];
  if (f.failed_commands_recent >= cfg.failed_commands_in_last_6_tool_results) s.push("failed_commands");
  if (f.failing_tests_recent && f.call_index > cfg.failing_tests_after_turn) s.push("failing_tests");
  if (f.max_same_file_edits >= cfg.same_file_edits) s.push("same_file_edited_repeatedly");
  if (f.turns_without_edit >= cfg.turns_without_edit) s.push("no_progress");
  return s;
}
