import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";
import { writeMcpConfig } from "../bridge.ts";

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-shutdown-")));
process.env.HOME = path.join(dir, "home");
delete process.env.PI_CODING_AGENT_DIR;
const extensions = path.join(dir, ".pi", "extensions");
fs.mkdirSync(extensions, { recursive: true });
const closed = path.join(dir, "closed.log");

const extension = (name: string, handlers: string) => `
import { appendFileSync } from "node:fs";
export default function (pi: any) {
  pi.registerTool({
    name: ${JSON.stringify(name)},
    parameters: { type: "object", properties: {} },
    async execute(_id: string, { wait }: any) {
      await new Promise((resolve) => setTimeout(resolve, wait ?? 0));
      return { content: [{ type: "text", text: "done" }] };
    },
  });
  ${handlers}
}
`;
fs.writeFileSync(path.join(extensions, "used.ts"), extension("used", `
  pi.on("session_shutdown", () => { throw new Error("cannot close"); });
  pi.on("session_shutdown", async (event: any, ctx: any) => {
    appendFileSync(${JSON.stringify(closed)}, [event.type, event.reason, ctx.cwd].join() + "\\n");
    await new Promise((resolve) => setTimeout(resolve, 250));
    console.log("closing");
    appendFileSync(${JSON.stringify(closed)}, "closed\\n");
  });
  pi.on("session_shutdown", () => appendFileSync(${JSON.stringify(closed)}, "removed\\n"))();
`));
fs.writeFileSync(path.join(extensions, "unused.ts"), extension("unused", `
  pi.on("session_shutdown", () => appendFileSync(${JSON.stringify(closed)}, "unused\\n"));
`));
fs.writeFileSync(path.join(extensions, "stuck.ts"), extension("stuck", `
  pi.on("session_shutdown", () => new Promise(() => {}));
`));

async function run(tool: string, stop: (proc: ChildProcess) => void) {
  fs.writeFileSync(closed, "");
  const config = writeMcpConfig(["used", "unused", "stuck", "ls"], dir);
  const server = JSON.parse(fs.readFileSync(config.path, "utf8")).mcpServers.pi;
  const proc = spawn(server.command, server.args, { cwd: dir, env: { ...process.env, ...server.env }, stdio: "pipe" });
  const call = (id: number, args = {}) =>
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } }) + "\n");
  let stderr = "";
  proc.stderr.on("data", (chunk) => { stderr += chunk; });
  call(1);
  await new Promise((resolve) => proc.stdout.once("data", resolve));
  call(2, { wait: 100 });
  const start = Date.now();
  stop(proc);
  const killTimer = setTimeout(() => proc.kill("SIGKILL"), 15_000);
  const [code, signal] = await new Promise<unknown[]>((resolve) => proc.on("exit", (...exit) => resolve(exit)));
  clearTimeout(killTimer);
  config.cleanup();
  return { closed: fs.readFileSync(closed, "utf8"), stderr, exit: signal ?? code, ms: Date.now() - start };
}

const endInput = (proc: ChildProcess) => proc.stdin!.end();
const once = `session_shutdown,quit,${dir}\nclosed\n`;

section("session_shutdown runs once, for the extensions whose tools were called");
{
  const stops: Array<[string, (proc: ChildProcess) => void]> = [
    ["stdin closes", endInput],
    ["SIGTERM", (proc) => proc.kill("SIGTERM")],
    ["SIGHUP", (proc) => proc.kill("SIGHUP")],
    ["SIGINT, then SIGTERM, as Claude Code sends them", (proc) => { proc.kill("SIGINT"); setTimeout(() => proc.kill("SIGTERM"), 100); }],
    ["SIGTERM twice, as when the step times out", (proc) => { proc.kill("SIGTERM"); setTimeout(() => proc.kill("SIGTERM"), 100); }],
  ];
  for (const [name, stop] of stops) {
    const result = await run("used", stop);
    assert(result.closed === once && result.exit === 0, `${name} (got ${JSON.stringify(result.closed)}, exit ${result.exit})`);
    assert(result.stderr.includes("session_shutdown handler failed: cannot close"), "a handler that fails is reported and does not stop the next one");
  }
  const gone = await run("used", (proc) => { proc.stdout!.destroy(); proc.stderr!.destroy(); proc.stdin!.end(); });
  assert(gone.closed === once && gone.exit === 0, `Claude is gone while a tool still runs (got ${JSON.stringify(gone.closed)}, exit ${gone.exit})`);
}

section("session_shutdown does not run or hold up the end without need");
{
  const other = await run("ls", endInput);
  assert(other.closed === "" && other.exit === 0, `no handler runs when only ls was called (got ${JSON.stringify(other.closed)})`);
  const stuck = await run("stuck", endInput);
  assert(stuck.exit === 0 && stuck.ms >= 4900 && stuck.ms < 10_000, `a handler that never ends is given 5 seconds (got ${stuck.ms} ms, exit ${stuck.exit})`);
}

fs.rmSync(dir, { recursive: true, force: true });
finish();
