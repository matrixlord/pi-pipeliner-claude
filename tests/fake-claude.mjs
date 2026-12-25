#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
let stdin = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) stdin += chunk;

const state = process.env.FAKE_STATE;
const mode = process.env.FAKE_MODE || "ok";
if (process.env.FAKE_ARGS_LOG) appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify({ argv, stdin }) + "\n");

let call = 1;
if (state) {
  call = existsSync(state) ? Number(readFileSync(state, "utf8")) + 1 : 1;
  writeFileSync(state, String(call));
}

const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const MODEL = "claude-sonnet-5-5";
const inputUsage = { input_tokens: 3, cache_creation_input_tokens: 10, cache_read_input_tokens: 100 };
const requestStart = () => emit({ type: "stream_event", event: { type: "message_start", message: { model: MODEL, usage: { ...inputUsage, cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 }, output_tokens: 1 } } } });
const requestUsage = () => emit({ type: "stream_event", event: { type: "message_delta", usage: { ...inputUsage, output_tokens: 7 } } });
const result = (text, isError = false, errors = undefined) => {
  requestStart();
  requestUsage();
  emit({
    type: "result", subtype: isError ? "error" : "success", is_error: isError, result: text, errors,
    usage: { ...inputUsage, output_tokens: 7 },
    model_usage_since_last_result: { [MODEL]: { canonicalModel: MODEL, inputTokens: 3, outputTokens: 7, cacheReadInputTokens: 100, cacheCreationInputTokens: 10, cacheCreationEphemeral1hInputTokens: 6, costUSD: 0.25 } },
    total_cost_usd: 0.25 * call, num_turns: 2, stop_reason: "end_turn",
  });
};

if (mode === "crash") { process.stderr.write("claude blew up"); process.exit(3); }
if (mode === "stubborn") process.on("SIGTERM", () => {});
if (mode === "hang" || mode === "stubborn") { requestStart(); if (process.env.FAKE_PID_FILE) writeFileSync(process.env.FAKE_PID_FILE, String(process.pid)); await new Promise((r) => setTimeout(r, 30000)); process.exit(0); }

if (mode === "split") {
  const pause = () => new Promise((r) => setTimeout(r, 200));
  const line = Buffer.from(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "€" }) + "\n");
  const middle = line.indexOf("€") + 1;
  process.stdout.write(line.subarray(0, middle));
  process.stderr.write(Buffer.from("€").subarray(0, 1));
  await pause();
  process.stdout.write(line.subarray(middle));
  process.stderr.write(Buffer.from("€").subarray(1));
  await pause();
  process.exit(0);
}

emit({ type: "system", subtype: "init" });
if (mode === "cut") {
  const writes = {
    start: requestStart,
    tool: () => emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Read", input: {} }] } }),
    text: (text) => emit({ type: "assistant", message: { content: [{ type: "text", text }] } }),
    delta: (text) => emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } }),
    result: (text) => result(text),
    hang: () => new Promise((r) => setTimeout(r, 30000)),
  };
  for (const [name, text] of JSON.parse(process.env.FAKE_WRITES)) await writes[name](text);
  process.stderr.write("claude blew up");
  process.exit(3);
}
if (mode === "empty") { result(""); process.exit(0); }
if (mode === "errors-field") { result(undefined, true, ["REAL CAUSE", "second cause"]); process.exit(1); }
if (mode === "errors-after-text") {
  emit({ type: "assistant", message: { content: [{ type: "text", text: "partial words" }] } });
  result(undefined, true, ["REAL CAUSE"]);
  process.exit(1);
}
if (mode === "error") { result("model exploded", true); process.exit(1); }
if (mode === "flaky" && call === 1) { result(""); process.exit(0); }
if (mode === "limited" && call <= 2) { result("You've hit your 5-hour limit · resets 3am (Europe/Athens)", true); process.exit(1); }

emit({ type: "assistant", message: { content: [{ type: "thinking", thinking: "inner thoughts" }] } });
emit({ type: "assistant", message: { content: [{ type: "text", text: "thinking out loud" }] } });
emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "mcp__pi__ls", input: { path: "." } }] } });
emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "a.txt", is_error: false }] } });
emit({ type: "assistant", message: { content: [{ type: "text", text: "final text" }] } });

if (mode === "validator") {
  result(call === 1 ? "ANSWER: first" : "FINAL: second");
} else if (mode === "never-valid") {
  result("ANSWER: nope");
} else {
  result("OK-" + call);
}
