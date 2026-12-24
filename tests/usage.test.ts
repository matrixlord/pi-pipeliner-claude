import { assert, section, finish } from "./harness.ts";
import { parseStreamLine } from "../stream.ts";
import { recordUsage, RunUsageCollector } from "../usage.ts";

const start = (over: any = {}) => ({ input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 5, cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 }, output_tokens: 1, ...over });
const reported = (over: any = {}) => ({ inputTokens: 2, outputTokens: 80, cacheReadInputTokens: 5, cacheCreationInputTokens: 10, cacheCreationEphemeral1hInputTokens: 6, ...over });

section("parseStreamLine: request events and run cost");
{
  const s: any = parseStreamLine(JSON.stringify({ type: "stream_event", event: { type: "message_start", message: { model: "m", usage: { input_tokens: 1 } } } }))[0];
  assert(s.kind === "request_start" && s.model === "m" && s.usage.input_tokens === 1, "message_start parsed");
  const d: any = parseStreamLine(JSON.stringify({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 9 } } }))[0];
  assert(d.kind === "request_usage" && d.usage.output_tokens === 9, "message_delta parsed");
  assert(parseStreamLine(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta" } }))[0].kind === "other", "other stream events ignored");
  const r: any = parseStreamLine(JSON.stringify({ type: "result", total_cost_usd: 3, model_usage_since_last_result: { a: { costUSD: 0.5 }, b: { costUSD: 0.25 } } }))[0];
  assert(r.costUsd === 0.75, "cost is this run's, not the session total");
}

section("RunUsageCollector: final counts per request");
{
  const c = new RunUsageCollector();
  c.started("claude-opus-5-5", start());
  c.updated({ input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 80 });
  const u = c.finish({ "claude-opus-5-5": reported() });
  assert(u.requests.length === 1 && u.incomplete.length === 0, "nothing added when the stream matches the result");
  assert(JSON.stringify(u.requests[0]) === JSON.stringify({ model: "claude-opus-5-5", input: 2, cacheRead: 5, cacheWrite5m: 4, cacheWrite1h: 6, output: 80 }), "output from the final event, cache writes split by lifetime");
}

section("RunUsageCollector: long Haiku prompts");
{
  const c = new RunUsageCollector();
  for (const read of [99_988, 99_989]) {
    c.started("claude-haiku-5-5-20261001", start({ cache_read_input_tokens: read }));
    c.updated({ output_tokens: 1 });
  }
  const u = c.finish(undefined);
  assert(u.requests[0].longPrompt === undefined && u.requests[1].longPrompt === 100_000, "marked only above 100000 prompt tokens, cached ones included");
}

section("RunUsageCollector: requests missing from the stream");
{
  const c = new RunUsageCollector();
  c.started("claude-opus-5-5-20261001", start());
  c.updated({ output_tokens: 80 });
  const u = c.finish({ "claude-opus-5-5[1m]": reported({ canonicalModel: "claude-opus-5-5", outputTokens: 100, inputTokens: 5 }), "claude-haiku-5-5": reported() });
  assert(u.requests.length === 3 && u.requests[1].model === "claude-opus-5-5-20261001" && u.requests[1].output === 20 && u.requests[1].input === 3 && u.requests[1].cacheRead === 0, "difference to Claude's own total added to the same model");
  assert(u.requests[2].model === "claude-haiku-5-5" && u.requests[2].output === 80, "model without streamed requests added");
  assert(u.incomplete.length === 1 && u.incomplete[0].model === "claude-haiku-5-5", "flagged only where prompt length changes the price");
}

section("RunUsageCollector: similar model names stay apart");
{
  const c = new RunUsageCollector();
  c.started("claude-opus-5-5", start());
  c.updated({ output_tokens: 80 });
  const u = c.finish({ "claude-opus-5-5": reported(), "claude-opus-5": reported() });
  assert(u.requests.length === 2 && u.requests[1].model === "claude-opus-5", "claude-opus-5 is not taken for claude-opus-5-5");
}

section("RunUsageCollector: Claude's cost per model");
{
  const c = new RunUsageCollector();
  for (const model of ["claude-opus-5-5-20261001", "claude-haiku-5-5", "claude-opus-5-5-20261001"]) {
    c.started(model, start());
    c.updated({ output_tokens: 40 });
  }
  const u = c.finish({
    "claude-opus-5-5": reported({ inputTokens: 4, cacheReadInputTokens: 10, cacheCreationInputTokens: 20, cacheCreationEphemeral1hInputTokens: 12, costUSD: 0.5 }),
    "claude-opus-5-5[1m]": reported({ canonicalModel: "claude-opus-5-5", costUSD: 0.25 }),
    "claude-haiku-5-5": reported({ outputTokens: 40, costUSD: 0.125 }),
    "claude-sonnet-5-5": reported({ costUSD: 1 }),
    "claude-opus-5": { costUSD: 2 },
  });
  assert(JSON.stringify(u.requests.map((r) => [r.model, r.cost?.total])) === JSON.stringify([["claude-opus-5-5-20261001", undefined], ["claude-haiku-5-5", 0.125], ["claude-opus-5-5-20261001", 0.75], ["claude-sonnet-5-5", 1]]), `counted once, on the last request of the model (got ${JSON.stringify(u.requests.map((r) => [r.model, r.cost?.total]))})`);
}

section("RunUsageCollector: interrupted request");
{
  const c = new RunUsageCollector();
  c.started("m", start());
  const u = c.finish(undefined);
  const calls: any[] = [];
  recordUsage({ record: (r: any) => calls.push(r), incomplete: (...a: any[]) => calls.push(a) }, "sid", u);
  assert(calls[0].session === "sid" && calls[0].input === 2 && calls[1].join("|") === "sid|m|request ended without final token counts", "input recorded and marked incomplete");
}

finish();
