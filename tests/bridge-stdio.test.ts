import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { assert, section, finish } from "./harness.ts";
import { listBridgeTools, writeMcpConfig, clearBridgeToolCache } from "../bridge.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-stdio-"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-stdio-home-"));
process.env.HOME = home;
delete process.env.PI_CODING_AGENT_DIR;
fs.mkdirSync(path.join(dir, "inner"));
fs.writeFileSync(path.join(dir, "file.txt"), "x");
fs.mkdirSync(path.join(dir, ".pi", "extensions", "mytool"), { recursive: true });
fs.writeFileSync(path.join(dir, ".pi", "extensions", "mytool", "index.ts"), `
import { defineTool } from "@earendil-works/pi-coding-agent";
import { helper } from "./helper.js";
const tool = defineTool({
  name: "my_tool",
  description: "my tool",
  parameters: { type: "object", properties: { who: { type: "string" } }, required: ["who"] } as any,
  async execute(_id: string, params: { who: string }, _s: unknown, _u: unknown, ctx: any) {
    return { content: [{ type: "text" as const, text: helper(params.who) + "@" + ctx.cwd }] };
  },
});
export default async function (pi: any) { pi.registerTool(tool); }
`);
fs.writeFileSync(path.join(dir, ".pi", "extensions", "mytool", "helper.ts"), `export const helper = (w: string): string => "hi " + w;`);

section("listBridgeTools: discovers built-in ls and extension tools from the working directory");
{
  clearBridgeToolCache();
  const names = listBridgeTools(dir);
  assert(names.includes("ls") && names.includes("my_tool"), "ls and the project's own extension tool are listed (SDK import and .js->.ts resolution work)");
}

section("MCP server over stdio");
{
  const config = writeMcpConfig(["ls", "my_tool"], dir);
  const parsed = JSON.parse(fs.readFileSync(config.path, "utf8"));
  const server = parsed.mcpServers.pi;
  assert(server.env.PIPELINER_BRIDGE_TOOLS === "ls,my_tool" && server.env.PIPELINER_BRIDGE_CWD === dir, "generated config carries the requested tools and cwd");

  const proc = spawn(server.command, server.args, { cwd: dir, env: { ...process.env, ...server.env }, stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map<number, (m: any) => void>();
  let buf = "";
  proc.stdout.on("data", (c: Buffer) => {
    buf += c.toString();
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      pending.get(msg.id)?.(msg);
    }
  });
  const rpc = (id: number, method: string, params?: any) => new Promise<any>((resolve) => {
    pending.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });

  const init = await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert(init.result.serverInfo.name === "pipeliner-pi-tools", "initialize works");
  const list = await rpc(2, "tools/list");
  assert(list.result.tools.map((t: any) => t.name).sort().join(",") === "ls,my_tool", "only the requested tools are exposed");
  assert(list.result.tools.find((t: any) => t.name === "my_tool").inputSchema.required[0] === "who", "pi tool schema passed through unchanged");
  const call = await rpc(3, "tools/call", { name: "my_tool", arguments: { who: "bob" } });
  assert(call.result.content[0].text === `hi bob@${dir}` && call.result.isError === false, "pi tool executes with ctx.cwd");
  const ls = await rpc(4, "tools/call", { name: "ls", arguments: {} });
  assert(ls.result.content[0].text === ".pi/\nfile.txt\ninner/", "ls tool lists the working directory");

  proc.kill();
  config.cleanup();
  assert(!fs.existsSync(config.path), "cleanup removes the temporary config");
}

section("bridge runs from an npm install (Node strips no types inside node_modules)");
{
  const installed = path.join(dir, "node_modules", "pi-pipeliner-claude", "bridge");
  fs.cpSync(path.join(import.meta.dirname, "..", "bridge"), installed, { recursive: true });
  const run = spawnSync(process.execPath, ["--import", path.join(installed, "register.mjs"), path.join(installed, "server.ts"), "--list"], {
    cwd: dir,
    env: { ...process.env, PIPELINER_BRIDGE_CWD: dir },
    encoding: "utf8",
  });
  const names = run.status === 0 ? JSON.parse(run.stdout) : [];
  assert(names.includes("ls") && names.includes("my_tool"), "tools are listed from inside node_modules");
}

section("bridge starts from an install path with #, ? and %20");
{
  const root = path.join(import.meta.dirname, "..");
  const installed = path.join(dir, "C# why? a%20b", "pipeliner-claude");
  for (const name of ["package.json", "bridge.ts", "tools.ts", "bridge"]) {
    fs.cpSync(path.join(root, name), path.join(installed, name), { recursive: true });
  }
  const bridge = await import(pathToFileURL(path.join(installed, "bridge.ts")).href);
  let names: string[] = [];
  try {
    names = bridge.listBridgeTools(dir);
  } catch {}
  assert(names.includes("ls") && names.includes("my_tool"), "tools are listed");

  const config = bridge.writeMcpConfig(["ls"], dir);
  const server = JSON.parse(fs.readFileSync(config.path, "utf8")).mcpServers.pi;
  const run = spawnSync(server.command, server.args, {
    cwd: dir,
    env: { ...process.env, ...server.env },
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n",
    encoding: "utf8",
    timeout: 30_000,
  });
  assert(run.stdout.includes('"name":"ls"'), "the MCP server answers");
  config.cleanup();
}

section("output of an extension stays out of the tool list and the MCP answers");
{
  const cwd = path.join(dir, "printing");
  fs.mkdirSync(path.join(cwd, ".pi", "extensions"), { recursive: true });
  fs.writeFileSync(path.join(cwd, ".pi", "extensions", "printing.ts"), `
console.log("importing");
export default function (pi: any) {
  process.stdout.write("loading... ");
  pi.registerTool({
    name: "printing_tool",
    parameters: { type: "object", properties: {} },
    async execute() {
      console.log("searching");
      process.stdout.write("still searching... ");
      return { content: [{ type: "text", text: "found" }] };
    },
  });
}
`);
  let names: string[] = [];
  try {
    names = listBridgeTools(cwd);
  } catch {}
  assert(names.includes("ls") && names.includes("printing_tool"), "tools are listed");

  const config = writeMcpConfig(["printing_tool"], cwd);
  const server = JSON.parse(fs.readFileSync(config.path, "utf8")).mcpServers.pi;
  const requests = [{ id: 1, method: "initialize" }, { id: 2, method: "tools/call", params: { name: "printing_tool" } }, { id: 3, method: "ping" }];
  const run = spawnSync(server.command, server.args, {
    cwd,
    env: { ...process.env, ...server.env },
    input: requests.map((r) => JSON.stringify({ jsonrpc: "2.0", ...r }) + "\n").join(""),
    encoding: "utf8",
    timeout: 30_000,
  });
  config.cleanup();
  let answers: any[] = [];
  try {
    answers = run.stdout.trim().split("\n").map((line) => JSON.parse(line));
  } catch {}
  assert(answers.map((a) => a.id).sort().join(",") === "1,2,3", "stdout holds only the MCP answers");
  assert(answers.find((a) => a.id === 2)?.result.content[0].text === "found", "the tool result arrives");
  assert(["importing", "loading... ", "searching", "still searching... "].every((text) => run.stderr.includes(text)), "the output goes to stderr");
}

section("images from a tool reach Claude as images");
{
  const cwd = path.join(dir, "images");
  fs.mkdirSync(path.join(cwd, ".pi", "extensions"), { recursive: true });
  fs.writeFileSync(path.join(cwd, ".pi", "extensions", "shot.ts"), `
export default function (pi: any) {
  pi.registerTool({
    name: "shot",
    parameters: { type: "object", properties: {} },
    async execute(_id: string, params: any) { return params; },
  });
}
`);
  const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
  const text = (value: string) => ({ type: "text", text: value });
  const other = { type: "other", v: 1 };
  const calls = [
    { content: [image] },
    { content: [text("before"), image, other, text("after")] },
    { content: [text("a"), text("b"), other] },
    { content: [] },
    { content: [text("failed"), image], isError: true },
    { content: [text("partial"), image], details: { error: "one file skipped", blocked: true } },
  ];
  const config = writeMcpConfig(["shot"], cwd);
  const server = JSON.parse(fs.readFileSync(config.path, "utf8")).mcpServers.pi;
  const run = spawnSync(server.command, server.args, {
    cwd,
    env: { ...process.env, ...server.env },
    input: calls.map((c, id) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "shot", arguments: c } }) + "\n").join(""),
    encoding: "utf8",
    timeout: 30_000,
  });
  config.cleanup();
  const answers = run.stdout.trim().split("\n").map((line) => JSON.parse(line));
  const returns = (id: number, content: unknown[], isError = false) =>
    JSON.stringify(answers.find((a) => a.id === id)?.result) === JSON.stringify({ content, isError });
  assert(returns(0, [image]), "a single image stays an image");
  assert(returns(1, [text("before"), image, text(JSON.stringify(other)), text("after")]), "text and images keep their order");
  assert(returns(2, [text(`a\nb\n${JSON.stringify(other)}`)]), "a result without images is one text");
  assert(returns(3, [text("")]), "an empty result is an empty text");
  assert(returns(4, [text("failed\n[image/png image]")], true), "an error is one text that names the image without its data");
  assert(returns(5, [text("partial"), image]), "error and blocked in details do not make a result an error");
}

section("tool arguments are prepared, converted and checked as in pi; isError marks a failure");
{
  const cwd = path.join(dir, "arguments");
  fs.mkdirSync(path.join(cwd, ".pi", "extensions"), { recursive: true });
  fs.writeFileSync(path.join(cwd, ".pi", "extensions", "arguments.ts"), `
const answer = (params: any, more = {}) => ({ content: [{ type: "text", text: JSON.stringify(params) }], details: {}, ...more });
const parameters = {
  type: "object",
  properties: { ids: { type: "array", items: { type: "string" } }, count: { type: "number" } },
  required: ["ids", "count"],
};
export default function (pi: any) {
  pi.registerTool({ name: "strict", parameters, async execute(_id: string, params: any) { return answer(params); } });
  pi.registerTool({
    name: "prepared",
    parameters,
    prepareArguments: ({ id, ...rest }: any) => (id ? { ...rest, ids: [id] } : rest),
    async execute(_id: string, params: any) { return answer(params); },
  });
  pi.registerTool({ name: "no_parameters", async execute(_id: string, params: any) { return answer(params); } });
  pi.registerTool({
    name: "fails",
    parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "failed" }, { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }], details: {}, isError: true }; },
  });
  pi.registerTool({ name: "succeeds", parameters: { type: "object", properties: {} }, async execute(_id: string, params: any) { return answer(params, { isError: false }); } });
}
`);
  fs.writeFileSync(path.join(cwd, ".pi", "extensions", "enum.ts"), `
import { StringEnum } from "@earendil-works/pi-ai";
export default function (pi: any) {
  pi.registerTool({ name: "enum", parameters: { type: "object", properties: { mode: StringEnum(["a", "b"]) } }, async execute(_id: string, params: any) { return { content: [{ type: "text", text: params.mode }] }; } });
}
`);
  const calls = [
    ["strict", { count: "5" }],
    ["strict", { ids: "a", count: "5" }],
    ["strict", { ids: ["a"], count: "many" }],
    ["prepared", { id: "a", count: 5 }],
    ["prepared", { count: 5 }],
    ["no_parameters", { v: "1" }],
    ["fails", {}],
    ["succeeds", {}],
    ["ls", { path: ".pi", limit: "1" }],
    ["ls", { path: { a: 1 } }],
    ["enum", { mode: "a" }],
  ];
  const config = writeMcpConfig(["strict", "prepared", "no_parameters", "fails", "succeeds", "ls", "enum"], cwd);
  const server = JSON.parse(fs.readFileSync(config.path, "utf8")).mcpServers.pi;
  const ask = (env: Record<string, string> = {}) => {
    const run = spawnSync(server.command, server.args, {
      cwd,
      env: { ...process.env, ...server.env, ...env },
      input: calls.map(([name, args], id) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n").join(""),
      encoding: "utf8",
      timeout: 30_000,
    });
    const answers = run.stdout.trim().split("\n").map((line) => JSON.parse(line));
    return { stderr: run.stderr, returns: (id: number, text: string, isError = false) => {
      const answer = answers.find((a) => a.id === id);
      return answer?.result?.content.length === 1 && answer.result.content[0].text.startsWith(text) && answer.result.isError === isError;
    } };
  };
  const { returns } = ask();
  assert(returns(0, 'ERROR: Validation failed for tool "strict":\n  - ids:', true), "a missing field is refused");
  assert(returns(1, '{"ids":["a"],"count":5}'), "values are converted to the schema");
  assert(returns(2, 'ERROR: Validation failed for tool "strict":\n  - count:', true), "a wrong value is refused");
  assert(returns(3, '{"count":5,"ids":["a"]}'), "prepareArguments runs before the check");
  assert(returns(4, 'ERROR: Validation failed for tool "prepared":', true), "prepared arguments are checked");
  assert(returns(5, '{"v":"1"}'), "a tool without parameters runs");
  assert(returns(6, "failed\n[image/png image]", true), "a result with isError: true is an error with only the text");
  assert(returns(7, "{}"), "a result with isError: false is a success");
  assert(returns(8, "extensions/"), "the built-in ls gets converted arguments");
  assert(returns(9, 'ERROR: Validation failed for tool "ls":', true), "the built-in ls refuses wrong arguments");
  assert(returns(10, "a"), "an extension can import @earendil-works/pi-ai");

  const withoutPi = ask({ PATH: "/nowhere", PIPELINER_PI_SDK: "" });
  config.cleanup();
  assert(withoutPi.returns(8, "extensions/") && withoutPi.stderr.includes("Tool arguments are not checked"), "without pi, ls still works and a warning is printed");
}

section("the server stops when its stdin closes, also while an extension has a running timer");
{
  const cwd = path.join(dir, "timer");
  fs.mkdirSync(path.join(cwd, ".pi", "extensions"), { recursive: true });
  fs.writeFileSync(path.join(cwd, ".pi", "extensions", "timer.ts"), `
export default function (pi: any) {
  setInterval(() => {}, 1000);
  pi.registerTool({
    name: "long_answer",
    parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "x".repeat(1000000) }] }; },
  });
}
`);
  const config = writeMcpConfig(["long_answer"], cwd);
  const server = JSON.parse(fs.readFileSync(config.path, "utf8")).mcpServers.pi;
  const run = spawnSync(server.command, server.args, {
    cwd,
    env: { ...process.env, ...server.env },
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "long_answer" } }) + "\n",
    encoding: "utf8",
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
  config.cleanup();
  assert(run.status === 0, "it exits by itself");
  assert(run.stdout.length > 1000000 && run.stdout.endsWith("\n"), "a long answer to a request sent just before arrives whole");
}

section("exiting the parent process removes the temporary configs");
{
  const tmp = path.join(dir, "tmp");
  fs.mkdirSync(tmp);
  const script = `
    import * as fs from "node:fs";
    import { writeMcpConfig } from ${JSON.stringify(new URL("../bridge.ts", import.meta.url).href)};
    const configs = [1, 2, 3].map(() => writeMcpConfig(["ls"], "/"));
    configs[0].cleanup();
    console.log(configs.map((c) => fs.existsSync(c.path)).join(","));
    process.exit(0);
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, TMPDIR: tmp },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert(run.stdout.trim() === "false,true,true", "cleanup removes only its own config");
  assert(run.status === 0 && !fs.readdirSync(tmp).some((name) => name.startsWith("pipeliner-claude-")), "the others are removed on exit");
}

fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(home, { recursive: true, force: true });
finish();
