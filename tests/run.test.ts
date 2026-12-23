import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";
import { runClaude } from "../run.ts";

const here = path.dirname(new URL(import.meta.url).pathname);
process.env.PIPELINER_CLAUDE_BIN = path.join(here, "fake-claude.mjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-run-"));
const argsLog = path.join(dir, "args.log");
process.env.FAKE_ARGS_LOG = argsLog;

section("runClaude: successful run streams tool calls and returns the result text");
{
  process.env.FAKE_MODE = "ok";
  const lines: string[] = [];
  const r = await runClaude(["-p", "--x"], "the prompt", dir, 10_000, (l) => lines.push(l));
  assert(r.output === "OK-1" && !r.isError && r.exitCode === 0 && r.sawResult, "output taken from the result event");
  assert(r.tokenInput === 113 && r.tokenOutput === 7 && r.costUsd === 0.25 && r.numTurns === 2, "usage, cost and turns captured");
  assert(lines.some((l) => l === `  [tool] → mcp__pi__ls({"path":"."})`), "tool call logged as '[tool] → name(args)'");
  assert(lines.some((l) => l === `  [tool] ← mcp__pi__ls "a.txt"`), "tool result logged as '[tool] ← name result'");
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
  const started = Date.now();
  const t = await runClaude(["-p"], "p", dir, 400);
  assert(t.timedOut === true && Date.now() - started < 5000, "timed out and returned promptly");
  assert(t.usage.requests.length === 1 && t.usage.requests[0].input === 3 && t.usage.incomplete.length === 1, "a killed run keeps its usage and is marked incomplete");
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
