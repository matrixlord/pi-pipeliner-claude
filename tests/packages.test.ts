import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-packages-")));
const home = path.join(root, "home");
const cwd = path.join(root, "project");
const agent = path.join(home, ".pi", "agent");
const npm = path.join(agent, "npm", "node_modules");
const bridge = path.join(import.meta.dirname, "..", "bridge");

const write = (file: string, content: string | object) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
};
const tool = (name: string, text = name) =>
  `export default function (pi: any) { pi.registerTool({ name: ${JSON.stringify(name)}, parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: ${JSON.stringify(text)} }] }; } }); }`;
const addPackage = (dir: string, files: Record<string, string>, pi?: object, name = path.basename(dir)) => {
  write(path.join(dir, "package.json"), { name, version: "1.0.0", type: "module", pi });
  for (const [file, content] of Object.entries(files)) write(path.join(dir, file), content);
};
const settings = (user: object, project: object = {}) => {
  write(path.join(agent, "settings.json"), user);
  write(path.join(cwd, ".pi", "settings.json"), project);
};

fs.mkdirSync(path.join(root, "bin"));
const npmLog = path.join(root, "npm.log");
write(path.join(root, "bin", "npm"), `#!/bin/sh\necho "$* offline=$npm_config_offline notifier=$npm_config_update_notifier" >> "${npmLog}"\necho "${root}/global"\n`);
fs.chmodSync(path.join(root, "bin", "npm"), 0o755);

const command = (options: { cwd?: string; env?: Record<string, string> }) => {
  const env: Record<string, string | undefined> = { ...process.env, PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`, HOME: home, PIPELINER_BRIDGE_CWD: options.cwd ?? cwd, PI_CODING_AGENT_DIR: undefined, ...options.env };
  return { args: ["--import", path.join(bridge, "register.mjs"), path.join(bridge, "server.ts")], spawn: { cwd: options.cwd ?? cwd, env, timeout: 30_000 } };
};
const list = (options: { cwd?: string; env?: Record<string, string> } = {}): string => {
  const { args, spawn: how } = command(options);
  return JSON.parse(spawnSync(process.execPath, [...args, "--list"], { ...how, encoding: "utf8" }).stdout).filter((name: string) => name !== "ls").sort().join();
};
const call = async (name: string, args: object = {}, folder = cwd): Promise<string> => {
  const server = command({ cwd: folder, env: { PIPELINER_BRIDGE_TOOLS: name } });
  const proc = spawn(process.execPath, server.args, { ...server.spawn, stdio: ["pipe", "pipe", "ignore"] });
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) + "\n");
  let out = "";
  for await (const chunk of proc.stdout) {
    out += chunk;
    if (out.endsWith("\n")) break;
  }
  proc.kill();
  const answer = JSON.parse(out);
  return answer.result?.content.map((c: any) => c.text).join() ?? answer.error.message;
};

section("tools of npm, git and local packages, for all projects and for one");
{
  addPackage(path.join(npm, "in-field"), { "src/a.ts": tool("npm_field"), "extensions/b.ts": tool("not_in_field") }, { extensions: ["./src/a.ts"] });
  addPackage(path.join(npm, "@me", "in-folder"), { "extensions/a.ts": tool("npm_folder"), "extensions/b/index.ts": tool("npm_subfolder") });
  addPackage(path.join(npm, "not-in-settings"), { "extensions/a.ts": tool("not_in_settings") });
  addPackage(path.join(agent, "git", "github.com", "me", "repo"), { "extensions/a.ts": tool("git_tool") });
  addPackage(path.join(root, "local"), { "extensions/a.ts": tool("local_tool") });
  write(path.join(root, "bare", "index.ts"), tool("bare_folder"));
  write(path.join(root, "file.ts"), tool("local_file"));
  addPackage(path.join(cwd, ".pi", "npm", "node_modules", "for-project"), { "extensions/a.ts": tool("project_npm") });
  addPackage(path.join(cwd, "tools"), { "extensions/a.ts": tool("project_local") });
  settings(
    { packages: ["npm:in-field", "npm:@me/in-folder@1.0.0", "git:github.com/me/repo", path.join(root, "local"), path.join(root, "bare"), path.join(root, "file.ts")] },
    { packages: ["npm:for-project", "../tools"] },
  );
  const names = list();
  assert(names === "bare_folder,git_tool,local_file,local_tool,npm_field,npm_folder,npm_subfolder,project_local,project_npm", `exactly the files that pi loads (got ${names})`);
  assert(await call("npm_field") === "npm_field", "a tool of a package runs");
}

section("filters and disabled entries in settings");
{
  addPackage(path.join(npm, "filtered"), { "extensions/keep.ts": tool("keep"), "extensions/drop.ts": tool("drop") });
  write(path.join(agent, "extensions", "on.ts"), tool("folder_on"));
  write(path.join(agent, "extensions", "off.ts"), tool("folder_off"));
  settings({ extensions: ["-extensions/off.ts"], packages: [{ source: "npm:filtered", extensions: ["!extensions/drop.ts"] }, { source: "npm:in-field", extensions: [] }] });
  assert(list() === "folder_on,keep", `excluded files are left out (got ${list()})`);
  fs.rmSync(path.join(agent, "extensions"), { recursive: true });
}

section("pipeliner and its plugins are skipped");
{
  addPackage(path.join(npm, "pi-pipeliner"), { "index.ts": tool("skip1") }, { extensions: ["./index.ts"] });
  addPackage(path.join(npm, "pi-pipeliner-x"), { "index.ts": tool("skip2") }, { extensions: ["./index.ts"] });
  addPackage(path.join(agent, "git", "github.com", "me", "pi-pipeliner-x"), { "index.ts": tool("skip3") }, { extensions: ["./index.ts"] }, "other");
  addPackage(path.join(root, "clone"), { "index.ts": tool("skip4") }, { extensions: ["./index.ts"] }, "pi-pipeliner-x");
  addPackage(path.join(root, "pipeliner-x"), { "index.ts": tool("skip5") }, { extensions: ["./index.ts"] }, "other");
  addPackage(path.join(root, "set"), { "extensions/pipeliner-x/index.ts": tool("skip6"), "extensions/pipeliner.ts": tool("set_file"), "extensions/a.ts": tool("set_tool") });
  settings({ packages: ["npm:pi-pipeliner", "npm:pi-pipeliner-x", "git:github.com/me/pi-pipeliner-x", path.join(root, "clone"), path.join(root, "pipeliner-x"), path.join(root, "set")] });
  assert(list() === "set_file,set_tool", `only the other tools are found (got ${list()})`);
}

section("a missing package is not installed and nothing uses the network");
{
  settings({ packages: ["npm:missing", "npm:in-field@^2.0.0", "git:github.com/me/missing", "npm:installed-globally"] }, { packages: ["npm:missing-too"] });
  addPackage(path.join(root, "global", "installed-globally"), { "extensions/a.ts": tool("npm_global") });
  const before = fs.readdirSync(root, { recursive: true }).sort().join();
  fs.rmSync(npmLog, { force: true });
  assert(list() === "npm_global", `only the package in npm's global folder is found (got ${list()})`);
  const calls = [...new Set(fs.readFileSync(npmLog, "utf8").trim().split("\n"))].join();
  assert(calls === "root -g offline=true notifier=false", `npm is only asked for its global folder, offline (got ${calls})`);
  fs.rmSync(npmLog);
  assert(fs.readdirSync(root, { recursive: true }).sort().join() === before, "no file or folder is added");
  write(path.join(root, "env.ts"), `export default function (pi: any) { pi.registerTool({ name: "env", async execute() { return { content: [{ type: "text", text: String(process.env.npm_config_offline) }] }; } }); }`);
  settings({ packages: [path.join(root, "env.ts"), "npm:missing"] });
  assert(await call("env") === "undefined", "tools do not inherit npm's offline mode");
  fs.rmSync(npmLog, { force: true });
}

section("extensions from a package.json in pi's folders and from settings");
{
  const manifest = (dir: string, name: string) => addPackage(dir, { "src/index.ts": tool(name) }, { extensions: ["./src/index.ts"] });
  manifest(path.join(agent, "extensions", "user-manifest"), "user_manifest");
  manifest(path.join(cwd, ".pi", "extensions", "project-manifest"), "project_manifest");
  manifest(path.join(agent, "extensions", "off-manifest"), "off_manifest");
  manifest(path.join(agent, "extensions", "pi-pipeliner-x"), "skip1");
  addPackage(path.join(agent, "extensions", "clone"), { "index.ts": tool("skip2") }, undefined, "pi-pipeliner-x");
  write(path.join(home, ".pi", "extensions", "pi-pipeliner-x", "index.ts"), tool("skip3"));
  const listed = path.join(root, "pipeliner", "listed");
  write(path.join(listed, "file.ts"), tool("settings_file"));
  write(path.join(listed, "off.ts"), tool("settings_off"));
  manifest(path.join(listed, "folder", "a"), "settings_folder");
  write(path.join(listed, "folder", "pipeliner-x", "index.ts"), tool("skip4"));
  write(path.join(listed, "project.ts"), tool("settings_project"));
  settings(
    { extensions: [path.join(listed, "file.ts"), path.join(listed, "off.ts"), path.join(listed, "folder"), `-${path.join(listed, "off.ts")}`, "-extensions/off-manifest/src/index.ts"] },
    { extensions: [path.join(listed, "project.ts")] },
  );
  const names = list();
  assert(names === "project_manifest,settings_file,settings_folder,settings_project,user_manifest", `found, without disabled ones and Pipeliner plugins (got ${names})`);
  for (const dir of [path.join(agent, "extensions"), path.join(cwd, ".pi", "extensions"), path.join(home, ".pi", "extensions")]) fs.rmSync(dir, { recursive: true });
}

section("a changed agent folder");
{
  settings({});
  const moved = path.join(root, "agent2");
  write(path.join(agent, "extensions", "a.ts"), tool("default_agent"));
  write(path.join(moved, "extensions", "a.mjs"), tool("moved_agent").replace("pi: any", "pi"));
  const names = list({ env: { PI_CODING_AGENT_DIR: moved } });
  assert(names === "moved_agent", `only its extensions are found (got ${names})`);
  fs.rmSync(path.join(agent, "extensions"), { recursive: true });
}

section("in the home folder, project packages need pi's trust");
{
  write(path.join(root, "home.ts"), tool("home_project"));
  write(path.join(home, ".pi", "extensions", "context.ts"), tool("context").replace("execute()", "execute(_id: string, _params: any, signal: any, _onUpdate: any, ctx: any)").replace('"context" }]', "[ctx.mode, ctx.signal === signal, ctx.isProjectTrusted()].join() }]"));
  const context = async () => [await call("context", {}, home), await call("context")].join(" ");
  fs.rmSync(path.join(cwd, ".pi", "settings.json"));
  write(path.join(agent, "settings.json"), {});
  write(path.join(home, ".pi", "settings.json"), { packages: [path.join(root, "home.ts")] });
  const names = () => list({ cwd: home }).replace(/^context,?/, "");
  assert(names() === "", `without a decision they are not loaded (got ${names()})`);
  assert(await context() === "print,true,false print,true,true", `and a tool sees that, as well as that another project is trusted (got ${await context()})`);
  write(path.join(agent, "trust.json"), { [home]: true });
  assert(names() === "home_project" && (await context()).startsWith("print,true,true"), "trusted: loaded");
  write(path.join(agent, "trust.json"), { [home]: false });
  write(path.join(agent, "settings.json"), { defaultProjectTrust: "always" });
  assert(names() === "" && (await context()).startsWith("print,true,false"), "not trusted: not loaded");
  fs.rmSync(path.join(agent, "trust.json"));
  assert(names() === "home_project" && (await context()).startsWith("print,true,true"), "defaultProjectTrust always: loaded");
  fs.rmSync(path.join(home, ".pi", "extensions"), { recursive: true });
  fs.rmSync(path.join(home, ".pi", "settings.json"));
}

section("two extensions with the same tool name: the one that pi uses");
{
  const places = {
    project: path.join(cwd, ".pi", "extensions"),
    user: path.join(agent, "extensions"),
    projectPackage: path.join(root, "p1.ts"),
    userPackage: path.join(root, "p2.ts"),
    piDoesNotLoad: path.join(home, ".pi", "extensions"),
  };
  write(path.join(places.project, "a.ts"), tool("same", "project a"));
  write(path.join(places.project, "b.ts"), tool("same", "project b"));
  write(path.join(places.user, "a.ts"), tool("same", "user"));
  write(places.projectPackage, tool("same", "project package"));
  write(places.userPackage, tool("same", "user package"));
  write(path.join(places.piDoesNotLoad, "a.ts"), tool("same", "home"));
  settings({ packages: [places.userPackage] }, { packages: [places.projectPackage] });
  const order: string[] = [];
  for (const file of [path.join(places.project, "a.ts"), path.join(places.project, "b.ts"), path.join(places.user, "a.ts"), places.projectPackage, places.userPackage, path.join(places.piDoesNotLoad, "a.ts")]) {
    order.push(await call("same"));
    fs.rmSync(file);
  }
  assert(order.join() === "project a,project b,user,project package,user package,home", `project, user, packages, ~/.pi/extensions (got ${order.join()})`);
}

section("extensions load as in pi");
{
  const extension = path.join(root, "linked", "as-in-pi");
  write(path.join(extension, "helper.ts"), `export interface Opts { text: string }\nexport enum Mode { On = "on" }\nexport const state = { count: 0 };`);
  write(path.join(extension, "index.ts"), `
import { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { helper, Mode, Opts, state } from "./parts";
class Answer { constructor(private opts: Opts) {} get text() { return this.opts.text; } }
export default function (pi: ExtensionAPI) {
  state.count++;
  const execute = async () => ({ content: [{ type: "text", text: [new Answer({ text: helper() }).text, Mode.On, __dirname, state.count].join() }] });
  for (const name of ["as_in_pi", "bash"]) pi.registerTool({ name, parameters: { type: "object", properties: {} }, execute } as any);
}
`);
  write(path.join(extension, "parts", "index.ts"), `export * from "../helper";\nexport const helper = () => "helped";`);
  write(path.join(cwd, ".pi", "extensions", "broken.ts"), `throw new Error("broken");`);
  write(path.join(cwd, ".pi", "extensions", "common.js"), `module.exports = ${tool("common_js").replace("export default ", "").replace("pi: any", "pi")}`);
  write(path.join(cwd, ".pi", "extensions", "module.mjs"), tool("module_mjs").replace("pi: any", "pi"));
  fs.symlinkSync(path.join(extension, "index.ts"), path.join(cwd, ".pi", "extensions", "link.ts"));
  const counter = path.join(root, "linked", "counter.ts");
  write(counter, "export const counter = { count: 0 };");
  for (const name of ["first", "second"]) write(path.join(cwd, ".pi", "extensions", `${name}.ts`), `import { counter } from ${JSON.stringify(counter)};\ncounter.count++;\n${tool(name).replace(`"${name}" }]`, "String(counter.count) }]")}`);
  settings({});
  assert(list() === "as_in_pi,bash,common_js,first,module_mjs,second", `TypeScript that plain Node.js refuses, CommonJS and .mjs; a broken one is skipped (got ${list()})`);
  const expected = `helped,on,${extension},1`;
  assert(await call("as_in_pi") === expected, `a linked extension runs with its own files (got ${await call("as_in_pi")})`);
  assert(await call("bash") === expected, "so does the tool that it replaces");
  assert(await call("first") === "1" && await call("second") === "1", "each extension gets its own copy of a shared file");
  fs.rmSync(path.join(cwd, ".pi", "extensions"), { recursive: true });
}

section("packages that pi provides, and tools built with pi's own factories");
{
  write(path.join(npm, "imports", "extensions", "imports.ts"), `
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import { Value } from "typebox/value";
import { Type as OldType } from "@sinclair/typebox";
import { StringEnum, Type as AiType, complete, getModel } from "@earendil-works/pi-ai";
import { getModel as compatModel } from "@earendil-works/pi-ai/compat";
import * as models from "@earendil-works/pi-ai/models";
import * as oauth from "@earendil-works/pi-ai/oauth";
import * as providers from "@earendil-works/pi-ai/providers/all";
import { Agent } from "@earendil-works/pi-agent-core";
import { Text } from "@earendil-works/pi-tui";
import { createBashTool, createReadTool, isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createBashTool as oldBash } from "@mariozechner/pi-coding-agent";
import { getModel as oldModel } from "@mariozechner/pi-ai";
export default function (pi: ExtensionAPI) {
  const same = Type === OldType && Type === AiType && getModel === compatModel && getModel === oldModel && createBashTool === oldBash;
  const all = [Compile, Value, complete, models, oauth, providers, Agent, Text, isToolCallEventType].every(Boolean);
  pi.registerTool({ name: "imports", label: "", description: "", parameters: Type.Object({ mode: StringEnum(["a", "b"]) }), async execute(_id, params) { return { content: [{ type: "text", text: [same, all, params.mode].join() }], details: {} }; } });
  const bash = createBashTool(process.cwd());
  pi.registerTool({ ...bash, async execute(id, params, ...rest) {
    if (params.command.includes("forbidden")) throw new Error("blocked");
    return bash.execute(id, params, ...rest);
  } });
  pi.registerTool(createReadTool(process.cwd()));
}
`);
  write(path.join(npm, "imports", "package.json"), { name: "imports", version: "1.0.0", type: "module" });
  const ownCopy = (name: string) => `import * as typebox from "typebox";\n${tool(name).replace("pi: any", "pi").replace(`"${name}" }]`, 'typebox.mine ?? "pi typebox" }]')}`;
  addPackage(path.join(npm, "own-copy"), {
    "extensions/a.ts": ownCopy("own_copy_ts"),
    "extensions/b.js": ownCopy("own_copy_js"),
    "node_modules/typebox/index.js": `export const mine = "own typebox";`,
    "node_modules/typebox/package.json": JSON.stringify({ name: "typebox", type: "module", exports: "./index.js" }),
  });
  write(path.join(cwd, "note.txt"), "a note");
  settings({ packages: ["npm:imports", "npm:own-copy"] });
  assert(await call("imports", { mode: "a" }) === "true,true,a", `every entry point that pi provides (got ${await call("imports", { mode: "a" })})`);
  assert((await call("bash", { command: "echo hi" })).trim() === "hi", `a bash built with createBashTool runs (got ${await call("bash", { command: "echo hi" })})`);
  assert(await call("bash", { command: "forbidden" }) === "ERROR: blocked", "and blocks");
  assert((await call("read", { path: "note.txt" })).includes("a note"), "a read built with createReadTool runs");
  assert(await call("own_copy_ts") === "pi typebox", "a .ts file gets pi's package, not the copy that its extension installed");
  assert(await call("own_copy_js") === "own typebox", "a compiled file gets that copy");
}

fs.rmSync(root, { recursive: true, force: true });
finish();
