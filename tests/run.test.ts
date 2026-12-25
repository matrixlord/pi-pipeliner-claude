import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";
import { processTree } from "../process-tree.ts";
import { runClaude, runLog } from "../run.ts";

const here = import.meta.dirname;
process.env.PIPELINER_CLAUDE_BIN = path.join(here, "fake-claude.mjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-run-"));
const argsLog = path.join(dir, "args.log");
process.env.FAKE_ARGS_LOG = argsLog;
const signaled: string[] = [];
const kill = process.kill;
const refusedPidFile = path.join(dir, "refused.mjs-stubborn.pid");
process.kill = (pid, signal) => {
  if (signal) signaled.push(`${pid} ${signal}`);
  if (signal && fs.existsSync(refusedPidFile) && fs.readFileSync(refusedPidFile, "utf8") === String(pid)) throw new Error("EPERM");
  return kill.call(process, pid, signal);
};

section("runClaude: successful run streams tool calls and returns the result text");
{
  process.env.FAKE_MODE = "ok";
  const lines: string[] = [];
  const structured: any[] = [];
  const helpers = {
    debugLog: (line: string, details?: any) => { lines.push(line); if (details) structured.push(details); },
    logEvent: (message: string, details: any) => structured.push({ message, ...details }),
  };
  const r = await runClaude(["-p", "--x"], "the prompt", dir, 10_000, runLog(helpers));
  assert(r.output === "OK-1" && !r.isError && r.exitCode === 0 && r.sawResult, "output taken from the result event");
  assert(r.tokenInput === 113 && r.tokenOutput === 7 && r.costUsd === 0.25 && r.numTurns === 2, "usage, cost and turns captured");
  assert(lines.some((l) => l === `  [tool] → mcp__pi__ls({"path":"."})`), "tool call logged as '[tool] → name(args)'");
  assert(lines.some((l) => l === `  [tool] ← mcp__pi__ls "a.txt"`), "tool result logged as '[tool] ← name result'");
  assert(structured.map((e) => e.action).join() === "model.thinking,model.message,tool.start,tool.end,model.message", `events in order (${structured.map((e) => e.action).join()})`);
  assert(structured[0].message === "inner thoughts" && !lines.some((l) => l.includes("inner thoughts")), "thinking goes only to the events");
  assert(structured[2].tool_input === `{"path":"."}` && structured[3].tool_output === "a.txt" && structured[3].outcome === "success" && structured[3].tool_call_id === "tu1", "tool events carry input, result and outcome");
  const old: string[] = [];
  await runClaude(["-p", "--x"], "p", dir, 10_000, runLog({ debugLog: (line: string) => old.push(line) }));
  assert(old.length > 0 && old.join("\n") === lines.join("\n"), "a Pipeliner without logEvent gets the same lines");
  assert(lines.some((l) => l.startsWith("  [session] result:") && l.includes("input=113") && l.includes("output=7")), "session result line logged");
  const recorded = JSON.parse(fs.readFileSync(argsLog, "utf8").trim().split("\n")[0]);
  assert(recorded.stdin === "the prompt" && recorded.argv.join(" ") === "-p --x", "prompt goes to stdin, args passed through");
}

section("runClaude: error and empty cases");
{
  process.env.FAKE_MODE = "error";
  const e = await runClaude(["-p"], "p", dir, 10_000);
  assert(e.isError && e.output === "model exploded", "is_error result flagged");
  process.env.FAKE_MODE = "empty";
  const m = await runClaude(["-p"], "p", dir, 10_000);
  assert(m.output === "" && !m.isError && m.sawResult, "empty result reported as empty output");
  process.env.FAKE_MODE = "crash";
  const c = await runClaude(["-p"], "p", dir, 10_000);
  assert(c.exitCode === 3 && c.output === "" && c.stderr === "claude blew up" && !c.sawResult, "crash: exit code and stderr captured");
  process.env.PIPELINER_CLAUDE_BIN = "/nonexistent/claude-bin";
  const n = await runClaude(["-p"], "p", dir, 10_000);
  assert(n.exitCode === 1 && n.output === "" && n.stderr.length > 0, "missing binary reported through stderr");
  process.env.PIPELINER_CLAUDE_BIN = path.join(here, "fake-claude.mjs");
}

section("runClaude: text after the last tool call is kept when claude does not finish");
{
  const cases: Array<[string, string[][], string]> = [
    ["several text blocks", [["tool"], ["start"], ["text", "FIRST "], ["text", "SECOND"]], "FIRST SECOND"],
    ["finished and unfinished text", [["tool"], ["start"], ["delta", "FIR"], ["delta", "ST "], ["text", "FIRST "], ["delta", "UNFIN"], ["delta", "ISHED"]], "FIRST UNFINISHED"],
    ["only unfinished text", [["start"], ["delta", "UNFIN"], ["delta", "ISHED"]], "UNFINISHED"],
    ["restarted request", [["start"], ["delta", "HAL"], ["start"], ["delta", "HALF"]], "HALF"],
    ["text before a tool call", [["start"], ["text", "BEFORE"], ["delta", "BEFORE"], ["tool"]], ""],
    ["finished run", [["start"], ["text", "FIRST "], ["delta", "SECOND"], ["text", "SECOND"], ["result", "FINAL"]], "FINAL"],
    ["timeout", [["tool"], ["start"], ["text", "FIRST "], ["delta", "UNFINISHED"], ["hang"]], "FIRST UNFINISHED"],
  ];
  process.env.FAKE_MODE = "cut";
  for (const [name, writes, expected] of cases) {
    process.env.FAKE_WRITES = JSON.stringify(writes);
    const r = await runClaude(["-p"], "p", dir, name === "timeout" ? 3000 : 10_000);
    assert(r.output === expected && r.timedOut === (name === "timeout"), `${name}: ${JSON.stringify(expected)} (got ${JSON.stringify(r.output)})`);
  }
  delete process.env.FAKE_WRITES;
}

section("runClaude: character split between two chunks");
{
  process.env.FAKE_MODE = "split";
  const s = await runClaude(["-p"], "p", dir, 10_000);
  assert(s.output === "€", "kept whole in the answer");
  assert(s.stderr === "€", "kept whole in stderr");
}

section("runClaude: timeout kills the process");
{
  process.env.FAKE_MODE = "hang";
  process.env.FAKE_PID_FILE = path.join(dir, "ended.pid");
  const started = Date.now();
  const t = await runClaude(["-p"], "p", dir, 400);
  assert(t.timedOut === true && Date.now() - started < 5000, "timed out and returned promptly");
  assert(t.usage.requests.length === 1 && t.usage.requests[0].input === 3 && t.usage.incomplete.length === 1, "a killed run keeps its usage and is marked incomplete");
}

section("runClaude: timeout ends a claude that ignores SIGTERM or runs behind a wrapper script");
{
  const fake = path.join(here, "fake-claude.mjs");
  const wrapper = path.join(dir, "wrapper.sh");
  fs.writeFileSync(wrapper, `#!/bin/bash\n("${fake}" "$@"; exit $?)\nexit $?\n`, { mode: 0o755 });
  const refused = path.join(dir, "refused.mjs");
  fs.symlinkSync(fake, refused);
  const background = path.join(dir, "background.sh");
  fs.writeFileSync(background, `#!/bin/bash\necho $$ > "${dir}/background.pid"\nFAKE_MODE=ok "${fake}" "$@"\nsleep 25 &\n`, { mode: 0o755 });
  const crashed = path.join(dir, "crashed.sh");
  fs.writeFileSync(crashed, `#!/bin/bash\necho $$ > "${dir}/crashed.pid"\nsleep 25 &\nkill -KILL $$\n`, { mode: 0o755 });
  const restarting = path.join(dir, "restarting.sh");
  fs.writeFileSync(restarting, `#!/bin/bash\ntrap : TERM\n"${fake}" "$@"\n"${fake}" "$@"\n`, { mode: 0o755 });
  const pidIn = (name: string) => fs.readFileSync(path.join(dir, name), "utf8").trim();
  const pipes = () => process.getActiveResourcesInfo().filter((name) => name === "PipeWrap").length;
  const pipesBefore = pipes();
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const run = async (bin: string, mode: string) => {
    const pidFile = path.join(dir, `${path.basename(bin)}-${mode}.pid`);
    process.env.PIPELINER_CLAUDE_BIN = bin;
    process.env.FAKE_MODE = mode;
    process.env.FAKE_PID_FILE = pidFile;
    const started = Date.now();
    const result = await runClaude(["-p"], "p", dir, 4000);
    const ms = Date.now() - started;
    await new Promise((r) => setTimeout(r, 200));
    const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, "utf8")) : undefined;
    const survived = pid !== undefined && alive(pid);
    if (survived) kill.call(process, pid, "SIGKILL");
    return { result, ms, started: pid !== undefined, survived };
  };
  const [wrapped, stubborn, both, held, restarted, unkillable] = await Promise.all([run(wrapper, "hang"), run(fake, "stubborn"), run(wrapper, "stubborn"), run(background, "ok"), run(restarting, "hang"), run(refused, "stubborn"), run(crashed, "ok")]);
  delete process.env.FAKE_PID_FILE;
  process.env.PIPELINER_CLAUDE_BIN = fake;
  assert(wrapped.result.timedOut && wrapped.ms < 8000, `wrapper script: returned promptly (${wrapped.ms}ms)`);
  assert(wrapped.started && !wrapped.survived, "wrapper script: claude behind it is stopped");
  assert(stubborn.result.timedOut && stubborn.ms > 8900 && stubborn.ms < 15_000, `SIGTERM ignored: returned after the grace time (${stubborn.ms}ms)`);
  assert(stubborn.started && !stubborn.survived, "SIGTERM ignored: claude is killed");
  assert(stubborn.result.usage.requests.length === 1 && stubborn.result.usage.incomplete.length === 1, "SIGTERM ignored: usage is kept");
  assert(both.result.timedOut && both.ms < 15_000, `both: returned after the grace time (${both.ms}ms)`);
  assert(both.started && !both.survived, "both: claude is killed after its wrapper is gone");
  assert(held.result.output === "OK-1" && held.ms < 15_000, `output held open by a background process: returned with the answer (${held.ms}ms)`);
  assert(pipes() === pipesBefore, "output held open by a background process: its pipes are closed");
  assert(!signaled.some((entry) => entry.startsWith(`${pidIn("background.pid")} `)), "output held open by a background process: the exited process is not signaled");
  assert(!signaled.some((entry) => entry.startsWith(`${pidIn("crashed.pid")} `)), "output held open by a background process: the crashed process is not signaled");
  assert(restarted.started && !restarted.survived, "claude started again by its wrapper after the timeout: it is killed");
  assert(unkillable.survived && unkillable.ms < 15_000, `claude that cannot be killed: returned after the grace time (${unkillable.ms}ms)`);
  assert(!signaled.includes(`${pidIn("ended.pid")} SIGKILL`), "claude that ended at the timeout: not killed later");
}

section("processTree: without ps");
{
  const searchPath = process.env.PATH;
  process.env.PATH = dir;
  const pids = processTree([process.pid]);
  process.env.PATH = searchPath;
  assert(pids.length === 1 && pids[0] === process.pid, "the given process is still returned");
}

section("runClaude: exiting the parent process kills running claude processes");
{
  const pidFile = path.join(dir, "fake.pid");
  const script = `
    import * as fs from "node:fs";
    import { runClaude } from ${JSON.stringify(new URL("../run.ts", import.meta.url).href)};
    runClaude(["-p"], "p", ${JSON.stringify(dir)}, 60_000);
    while (!fs.existsSync(${JSON.stringify(pidFile)})) await new Promise((r) => setTimeout(r, 20));
    process.exit(0);
  `;
  spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, FAKE_MODE: "hang", FAKE_PID_FILE: pidFile },
    timeout: 10_000,
  });
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const deadline = Date.now() + 3000;
  while (alive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  const survived = alive();
  if (survived) process.kill(pid, "SIGKILL");
  assert(!survived, "claude child is killed when the parent exits");
}

fs.rmSync(dir, { recursive: true, force: true });
finish();
