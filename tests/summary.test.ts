import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";
import { executor } from "../index.ts";

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-summary-"));
process.env.PIPELINER_CLAUDE_BIN = path.join(here, "fake-claude.mjs");
const argsLog = path.join(dir, "args.log");
process.env.FAKE_ARGS_LOG = argsLog;

const logLines: string[] = [];
const recorded: any[] = [];
const usage = { record: (r: any) => recorded.push(r), incomplete: () => {} };
const ctx = (isDebug = true) => ({ isDebug, usage, loopId: "dev", iteration: 2, debugCtx: {}, helpers: { debugLog: (l: string) => logLines.push(l) } });
const calls = () => fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const argValue = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];
const reset = (mode = "ok") => {
  fs.rmSync(argsLog, { force: true });
  fs.rmSync(path.join(dir, "state"), { force: true });
  process.env.FAKE_STATE = path.join(dir, "state");
  process.env.FAKE_MODE = mode;
  logLines.length = 0;
  recorded.length = 0;
};

section("validateSummaryConfig: model and effort");
{
  const v = (config: any) => executor.validateSummaryConfig(config, { loopId: "dev", helpers: {} });
  assert(v({}) === null, "empty config valid");
  assert(v({ model: "haiku", effort: "low" }) === null, "alias model and effort valid");
  assert(v({ model: "claude-haiku-5-5" }) === null, "full model id valid");
  assert(v({ model: " " }) === 'Loop step "dev": summary.model must be a non-empty string', "blank model rejected");
  assert(v({ model: 3 }) === 'Loop step "dev": summary.model must be a non-empty string', "non-string model rejected");
  assert(v({ effort: "off" })!.startsWith('Loop step "dev": summary.effort must be one of low, medium, high, xhigh, max'), "unsupported effort rejected");
}

section("summarize: runs claude without tools and returns the result");
{
  reset();
  const session = await executor.summarize("SUMMARY PROMPT", { model: "haiku", effort: "low" }, ctx());
  assert(session.output === "OK-1", "output is the result text");
  const [call] = calls();
  assert(call.stdin === "SUMMARY PROMPT", "prompt sent on stdin unchanged");
  assert(argValue(call.argv, "--model") === "haiku", "--model from summary.model");
  assert(argValue(call.argv, "--effort") === "low", "--effort from summary.effort");
  assert(argValue(call.argv, "--tools") === "", "--tools empty: no built-in tools");
  assert(!call.argv.includes("--allowedTools") && !call.argv.includes("--mcp-config"), "no allowed tools and no tool bridge");
  assert(call.argv.includes("--strict-mcp-config"), "user MCP servers excluded");
  assert(call.argv.includes("--session-id") && !call.argv.includes("--resume"), "fresh session");
  assert(logLines.some((l) => l.includes('Claude summary for loop "dev" iteration 2: model=haiku, effort=low')), "summary call logged");
  assert(logLines.some((l) => l.includes("[session] result:")), "session result logged");

  const reply = await session.reply("use FINAL");
  assert(reply === "OK-2", "reply returns the resumed answer");
  const second = calls()[1];
  assert(second.stdin === "use FINAL", "reply message sent on stdin");
  assert(argValue(second.argv, "--resume") === argValue(call.argv, "--session-id"), "reply resumes the same session");
  assert(argValue(second.argv, "--model") === "haiku" && argValue(second.argv, "--effort") === "low", "reply keeps model and effort");
  assert(recorded.length === 2 && recorded[0].session === recorded[1].session && recorded[0].output === 7, "prompt and reply usage recorded");
  session.dispose();
}

section("summarize: defaults and logging");
{
  reset();
  await executor.summarize("P", {}, ctx(false));
  const [call] = calls();
  assert(!call.argv.includes("--model") && !call.argv.includes("--effort"), "claude defaults when model and effort are absent");
  assert(logLines.length === 0, "nothing logged when debug is off");
}

section("summarize: failures throw so the core can retry");
{
  const failing: Array<[string, string]> = [["empty", "produced no response"], ["error", "model exploded"], ["errors-field", "REAL CAUSE"], ["errors-after-text", "REAL CAUSE"], ["crash", "claude blew up"]];
  for (const [mode, expected] of failing) {
    reset(mode);
    let message = "";
    try { await executor.summarize("P", {}, ctx()); } catch (e) { message = (e as Error).message; }
    assert(message.includes(expected), `${mode} run throws (${expected})`);
  }
}
{
  for (const writes of [[["text", "HALF A SUMMARY"]], [["delta", "HALF A SUMMARY"]]]) {
    process.env.FAKE_WRITES = JSON.stringify(writes);
    reset("cut");
    let message = "";
    try { await executor.summarize("P", {}, ctx()); } catch (e) { message = (e as Error).message; }
    assert(message === "claude blew up", `crash after ${writes[0][0]}: cut off summary is not accepted (got ${JSON.stringify(message)})`);
  }
  delete process.env.FAKE_WRITES;
}
{
  reset("flaky");
  let message = "";
  try { await executor.summarize("P", {}, ctx()); } catch (e) { message = (e as Error).message; }
  assert(message !== "", "first flaky attempt throws; retrying is the core's job");
  assert(calls().length === 1, "summarize itself runs claude once");
}
{
  reset();
  const session = await executor.summarize("P", {}, ctx());
  process.env.FAKE_MODE = "error";
  let message = "";
  try { await session.reply("again"); } catch (e) { message = (e as Error).message; }
  assert(message.includes("model exploded"), "failed reply throws");
}

delete process.env.FAKE_STATE;
delete process.env.FAKE_MODE;
fs.rmSync(dir, { recursive: true, force: true });
finish();
