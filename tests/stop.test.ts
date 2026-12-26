import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";
import { writeMcpConfig } from "../bridge.ts";
import { executor } from "../index.ts";

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claude-stop-")));
process.env.HOME = path.join(dir, "home");
delete process.env.PI_CODING_AGENT_DIR;
const extensions = path.join(dir, ".pi", "extensions");
fs.mkdirSync(extensions, { recursive: true });
fs.writeFileSync(path.join(extensions, "tools.ts"), `
import { appendFileSync } from "node:fs";
export default function (pi: any) {
  const parameters = { type: "object", properties: {} };
  pi.registerTool({ name: "finishes", parameters, async execute() {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    appendFileSync("log", "finished\\n");
    return { content: [] };
  } });
  pi.registerTool({ name: "done", parameters, async execute(_id: string, _params: any, signal: AbortSignal) {
    signal.addEventListener("abort", () => appendFileSync("log", "aborted\\n"));
    appendFileSync("log", "done\\n");
    return { content: [] };
  } });
  pi.registerTool({ name: "obeys", parameters, async execute(_id: string, _params: any, signal: AbortSignal) {
    await new Promise((resolve) => { const timer = setTimeout(resolve, 20_000); signal.addEventListener("abort", () => { clearTimeout(timer); resolve(undefined); }); });
    appendFileSync("log", "stopped\\n");
    return { content: [] };
  } });
}
`);

type Bridge = { proc: any; config: ReturnType<typeof writeMcpConfig>; log: () => string };
async function callTool(tool: string, waitMs: number): Promise<Bridge> {
  fs.writeFileSync(path.join(dir, "log"), "");
  const config = writeMcpConfig([tool], dir);
  const server = JSON.parse(fs.readFileSync(config.path, "utf8")).mcpServers.pi;
  const proc = spawn(server.command, server.args, { cwd: dir, env: { ...process.env, ...server.env }, stdio: "pipe" });
  const send = (id: number, method: string, params = {}) => proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  send(1, "ping");
  await new Promise((resolve) => proc.stdout.once("data", resolve));
  send(2, "tools/call", { name: tool, arguments: {} });
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  return { proc, config, log: () => fs.readFileSync(path.join(dir, "log"), "utf8") };
}
async function endInput({ proc, config }: Bridge): Promise<number> {
  const start = Date.now();
  proc.stdin.end();
  const killTimer = setTimeout(() => proc.kill("SIGKILL"), 10_000);
  await new Promise((resolve) => proc.on("exit", resolve));
  clearTimeout(killTimer);
  config.cleanup();
  return Date.now() - start;
}

section("after a stop the tool server ends after its running tools");
for (const [tool, expected] of [["finishes", "finished\n"], ["obeys", "stopped\n"]]) {
  const bridge = await callTool(tool, 200);
  bridge.config.stop();
  const ms = await endInput(bridge);
  assert(bridge.log() === expected && ms < 8000, `${tool} (got ${JSON.stringify(bridge.log())} after ${ms} ms)`);
}

section("without a stop it ends at once and aborts nothing");
for (const [tool, waitMs, expected] of [["finishes", 200, ""], ["obeys", 200, ""], ["done", 200, "done\n"]] as const) {
  const bridge = await callTool(tool, waitMs);
  const ms = await endInput(bridge);
  assert(bridge.log() === expected && ms < 1000, `${tool} (got ${JSON.stringify(bridge.log())} after ${ms} ms)`);
}
{
  const bridge = await callTool("done", 200);
  bridge.config.stop();
  await endInput(bridge);
  assert(bridge.log() === "done\n", "a stop does not abort a finished call");
}

const { killOnStop, stoppedProcessesEnded } = await import(new URL("../../pipeliner/executor/stop.ts", import.meta.url).href);
const helpers = {
  checkInputEscape: () => null,
  assemblePrompt: () => ({ promptUsed: "PROMPT", systemPrompt: "ROLE", userPrompt: "INPUTS", resolvedPath: "/p.md" }),
  skillsPrompt: async () => "",
  debugLog() {},
  logEvent() {},
  killOnStop,
};
const usage = { record() {}, incomplete() {} };
const argsLog = path.join(dir, "args.log");
const isStarted = async (file: string) => { while (!fs.existsSync(file) || fs.readFileSync(file, "utf8") === "") await new Promise((resolve) => setTimeout(resolve, 20)); };
const useClaude = (bin: string, mode: string) => {
  fs.rmSync(argsLog, { force: true });
  Object.assign(process.env, { PIPELINER_CLAUDE_BIN: bin, PIPELINER_CLAUDE_RETRY_WAIT_MS: "10", FAKE_MODE: mode, FAKE_ARGS_LOG: argsLog });
};
const fakeClaude = path.join(import.meta.dirname, "fake-claude.mjs");
fs.writeFileSync(path.join(dir, "p.md"), "prompt");
const execute = (step: any, signal: AbortSignal, extra = {}) =>
  (executor as any).execute({ id: "s", type: "claude", path: "p.md", tools: [], ...step }, { helpers: { ...helpers, ...extra }, usage, isDebug: false, variables: {}, basePath: dir, signal }).then(() => "", (err: any) => err.name);

section("a stopped step ends Claude and does not try again");
{
  useClaude(fakeClaude, "hang");
  const stop = new AbortController();
  const running = execute({}, stop.signal);
  await isStarted(argsLog);
  const start = Date.now();
  stop.abort();
  const error = await running;
  assert(error === "AbortError" && Date.now() - start < 3000, `the step ends (got ${JSON.stringify(error)} after ${Date.now() - start} ms)`);
  assert(fs.readFileSync(argsLog, "utf8").trim().split("\n").length === 1, "Claude ran once");
  const report = (executor as any).report({ stepId: "s", timestamp: Date.now(), failed: true, stopped: true, failReason: "Stopped by the user", stepType: "claude" });
  assert(report.join("\n").includes("(STOPPED)"), "report says stopped");
}

section("a stopped step lets a running extension tool finish, also when claude is a wrapper");
{
  // Ends its tool server on SIGTERM, as Claude Code does
  const claude = path.join(dir, "claude.mjs");
  fs.writeFileSync(claude, `#!/usr/bin/env node
    import { spawn } from "node:child_process";
    import * as fs from "node:fs";
    const { mcpServers } = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--mcp-config") + 1], "utf8"));
    const server = spawn(mcpServers.pi.command, mcpServers.pi.args, { env: { ...process.env, ...mcpServers.pi.env }, stdio: ["pipe", "pipe", "ignore"] });
    process.on("SIGTERM", () => { server.kill("SIGKILL"); process.exit(); });
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\\n");
    server.stdout.once("data", () => {
      server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "finishes", arguments: {} } }) + "\\n");
      setTimeout(() => fs.writeFileSync("called", "yes"), 200);
    });
    setInterval(() => {}, 1000);
  `, { mode: 0o755 });
  const wrapper = path.join(dir, "wrapper.sh");
  fs.writeFileSync(wrapper, `#!/bin/bash\n${claude} "$@"\necho end\n`, { mode: 0o755 });
  const cwd = process.cwd();
  process.chdir(dir);
  for (const bin of [claude, wrapper]) {
    useClaude(bin, "ok");
    fs.rmSync("called", { force: true });
    fs.writeFileSync("log", "");
    const stop = new AbortController();
    const running = execute({ tools: ["finishes"] }, stop.signal);
    await isStarted("called");
    stop.abort();
    await running;
    await stoppedProcessesEnded(stop.signal);
    assert(fs.readFileSync("log", "utf8") === "finished\n", path.basename(bin));
  }
  process.chdir(cwd);
}

section("validators and summaries");
{
  useClaude(fakeClaude, "ok");
  const stop = new AbortController();
  let passed: any;
  const error = await execute({ validator: "v.sh" }, stop.signal, { resolveScriptPath: (p: string) => p, runValidatorScript: async (_script: string, _answer: string, signal: any) => { passed = signal; stop.abort(); return { exitCode: 1, stdout: "no" }; } });
  assert(passed === stop.signal && error === "AbortError", "a validator gets the signal and its answer no longer counts");
  assert(fs.readFileSync(argsLog, "utf8").trim().split("\n").length === 1, "no correction is asked");

  useClaude(fakeClaude, "hang");
  const stopSummary = new AbortController();
  const summary = (executor as any).summarize("PROMPT", {}, { helpers, usage, isDebug: false, loopId: "l", iteration: 1, debugCtx: {}, signal: stopSummary.signal }).then(() => "", (err: any) => err.name);
  await isStarted(argsLog);
  const start = Date.now();
  stopSummary.abort();
  assert((await summary) === "AbortError" && Date.now() - start < 3000, "a summary ends");
}

fs.rmSync(dir, { recursive: true, force: true });
finish();
