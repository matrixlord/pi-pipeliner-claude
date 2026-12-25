import { assert, section, finish } from "./harness.ts";
import { parseStreamLine, totalInputTokens } from "../stream.ts";

section("parseStreamLine: assistant tool_use and text");
{
  const toolUse = parseStreamLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/a" } }] } }));
  assert(toolUse.length === 1 && toolUse[0].kind === "tool_use" && (toolUse[0] as any).name === "Read", "tool_use block parsed");
  const text = parseStreamLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "hello" }] } }));
  assert(text.length === 2 && text[0].kind === "thinking" && (text[0] as any).text === "x", "thinking block parsed");
  assert(text[1].kind === "assistant_text" && (text[1] as any).text === "hello", "text block parsed");
  assert(parseStreamLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "" }] } })).length === 0, "empty thinking block ignored");
}

section("parseStreamLine: tool_result");
{
  const r = parseStreamLine(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "boom", is_error: true }] } }));
  assert(r.length === 1 && r[0].kind === "tool_result" && (r[0] as any).isError === true && (r[0] as any).content === "boom", "string tool_result with error flag");
  const arr = parseStreamLine(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }] } }));
  assert((arr[0] as any).content === "a\nb" && (arr[0] as any).isError === false, "array tool_result joined, error defaults to false");
}

section("parseStreamLine: result");
{
  const r = parseStreamLine(JSON.stringify({ type: "result", result: "final", is_error: false, usage: { input_tokens: 2, output_tokens: 5 }, total_cost_usd: 0.5, num_turns: 3, stop_reason: "end_turn" }));
  const e: any = r[0];
  assert(e.kind === "result" && e.text === "final" && e.isError === false && e.costUsd === 0.5 && e.numTurns === 3, "result event parsed");
  const err: any = parseStreamLine(JSON.stringify({ type: "result", result: "bad", is_error: true }))[0];
  assert(err.isError === true && err.text === "bad", "is_error propagated");
  const text = (data: any) => (parseStreamLine(JSON.stringify({ type: "result", ...data }))[0] as any).text;
  assert(text({ is_error: true, errors: ["one", 2, "two"] }) === "one\ntwo", "errors field is the text of a failed result");
  assert(text({ is_error: true, result: "bad", errors: ["one"] }) === "bad", "result text wins over the errors field");
  assert(text({ is_error: true }) === "" && text({ is_error: true, errors: "one" }) === "", "missing or malformed errors field ignored");
  assert(text({ is_error: false, errors: ["one"] }) === "", "errors field of a successful result ignored");
}

section("parseStreamLine: unfinished text");
{
  const delta = (d: any) => parseStreamLine(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: d } }))[0] as any;
  const text = delta({ type: "text_delta", text: "hel" });
  assert(text.kind === "text_delta" && text.text === "hel", "text delta parsed");
  assert(delta({ type: "thinking_delta", thinking: "x" }).kind === "other" && delta({ type: "input_json_delta", partial_json: "{" }).kind === "other", "thinking and tool input deltas ignored");
}

section("parseStreamLine: noise");
{
  assert(parseStreamLine("").length === 0, "empty line ignored");
  assert(parseStreamLine("not json").length === 0, "non-JSON ignored");
  assert(parseStreamLine(JSON.stringify({ type: "system", subtype: "init" }))[0].kind === "other", "other event types map to 'other'");
}

section("totalInputTokens");
{
  assert(totalInputTokens({ input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 100 }) === 112, "sums input and cache tokens");
  assert(totalInputTokens(undefined) === 0, "undefined usage is 0");
}

finish();
