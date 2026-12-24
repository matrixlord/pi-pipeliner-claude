import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge pi sdk-")));
const cwd = path.join(root, "project");

const write = (file: string, content: string, mode?: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
};
const link = (target: string, file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(target, file);
  return file;
};
const program = `
import { readFileSync } from "node:fs";
const bridge = await import(${JSON.stringify(new URL("../bridge.ts", import.meta.url).href)});
const config = bridge.writeMcpConfig(["library"], process.cwd());
console.log(JSON.stringify({ tools: bridge.listBridgeTools(process.cwd()), server: JSON.parse(readFileSync(config.path, "utf8")).mcpServers.pi }));
`;
const addPi = (modules: string, name: string) => {
  const dir = path.join(modules, "@earendil-works", "pi-coding-agent");
  write(path.join(dir, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", type: "module" }));
  write(path.join(dir, "dist", "bundle", "cli.js"), program);
  write(path.join(dir, "dist", "index.js"), `
export const library = ${JSON.stringify(name)};
export const getAgentDir = () => "/nowhere";
export const SettingsManager = { create: () => ({}) };
export class DefaultPackageManager { async resolve() { return { extensions: [] }; } }
`);
  return dir;
};
const start = (file: string, bin: string, env: Record<string, string> = {}) => {
  const base = { PATH: bin, HOME: root, TMPDIR: root };
  const run = spawnSync(process.execPath, [file], { cwd, env: { ...base, ...env }, encoding: "utf8", timeout: 30_000 });
  const { tools, server } = JSON.parse(run.stdout);
  const answer = spawnSync(server.command, server.args, {
    cwd,
    env: { ...base, ...server.env },
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n",
    encoding: "utf8",
    timeout: 30_000,
  });
  const served = answer.stdout ? JSON.parse(answer.stdout).result.tools.map((t: any) => t.description) : [];
  return { listed: tools.filter((name: string) => name !== "ls").sort().join(), served: served.join(), env: server.env };
};

write(path.join(cwd, ".pi", "extensions", "library.ts"), `
import { library } from "@earendil-works/pi-coding-agent";
export default function (pi: any) {
  for (const name of ["library", library]) pi.registerTool({ name, description: library, parameters: { type: "object", properties: {} }, async execute() {} });
}
`);

const release = path.join(root, "agent", "install", "releases", "1.0.0", "node_modules");
addPi(release, "running");
const running = link("../@earendil-works/pi-coding-agent/dist/bundle/cli.js", path.join(release, ".bin", "pi"));
write(path.join(root, "agent", "bin", "pi"), `#!/bin/sh\nexec "${running}" "$@"\n`, 0o755);
const installerBin = path.dirname(link(path.join(root, "agent", "bin", "pi"), path.join(root, "local", "bin", "pi")));

const onPath = addPi(path.join(root, "npm", "lib", "node_modules"), "on_path");
const npmBin = path.dirname(link(path.join(onPath, "dist", "bundle", "cli.js"), path.join(root, "npm", "bin", "pi")));

section("the pi that is running provides the library");
{
  const installer = start(running, installerBin);
  assert(installer.listed === "library,running", `pi's installer, where the pi in PATH is a script: tools are listed (got ${installer.listed})`);
  assert(installer.served === "running", `and served (got ${installer.served})`);
  const other = start(running, npmBin);
  assert(other.listed === "library,running" && other.served === "running", `another pi in PATH is not used (got ${other.listed}; ${other.served})`);
}

section("PIPELINER_PI_SDK set by the user wins");
{
  const user = start(running, npmBin, { PIPELINER_PI_SDK: addPi(path.join(root, "user"), "from_user") });
  assert(user.listed === "from_user,library" && user.served === "from_user", `over the running pi and PATH (got ${user.listed}; ${user.served})`);
}

section("a program that is not pi");
{
  const file = path.join(root, "other", "program.mjs");
  write(file, program);
  const other = start(file, npmBin);
  assert(other.listed === "library,on_path" && other.served === "on_path", `the library comes from the pi in PATH (got ${other.listed}; ${other.served})`);
  assert(!("PIPELINER_PI_SDK" in other.env), "PIPELINER_PI_SDK stays unset");
}

section("a pi without the loader files that the bridge uses");
{
  const ownCopy = (name: string) => `
import * as typebox from "typebox";
export default function (pi) { pi.registerTool({ name: ${JSON.stringify(name)} + "_" + typebox.owner, parameters: { type: "object", properties: {} }, async execute() {} }); }
`;
  const addTypebox = (modules: string, owner: string) => {
    write(path.join(modules, "typebox", "package.json"), JSON.stringify({ name: "typebox", type: "module", exports: "./index.js" }));
    write(path.join(modules, "typebox", "index.js"), `export const owner = ${JSON.stringify(owner)};`);
  };
  const extensions = path.join(cwd, ".pi", "extensions");
  addTypebox(path.join(root, "npm", "lib", "node_modules"), "pi");
  addTypebox(path.join(extensions, "node_modules"), "own");
  write(path.join(extensions, "package.json"), JSON.stringify({ type: "module" }));
  write(path.join(extensions, "a.ts"), ownCopy("ts"));
  write(path.join(extensions, "b.js"), ownCopy("js"));
  const { listed } = start(path.join(root, "other", "program.mjs"), npmBin);
  assert(listed === "js_own,library,on_path,ts_pi", `extensions load, .ts files with pi's packages and compiled files with their own (got ${listed})`);
}

const plain = (name: string) => `export default function (pi) { pi.registerTool({ name: ${JSON.stringify(name)}, parameters: { type: "object", properties: {} }, async execute() {} }); }`;

section("without pi, in the home folder");
{
  write(path.join(cwd, ".pi", "agent", "extensions", "agent.mjs"), plain("agent"));
  const { listed } = start(path.join(root, "other", "program.mjs"), path.join(root, "nowhere"), { HOME: cwd });
  assert(listed === "agent,js_own,ts_own", `the extensions that plain Node.js can load are found (got ${listed})`);
}

section("a pi with another config folder");
{
  const acme = addPi(path.join(root, "acme"), "acme");
  fs.appendFileSync(path.join(acme, "dist", "index.js"), `export const CONFIG_DIR_NAME = ".acme";`);
  write(path.join(cwd, ".acme", "extensions", "library.ts"), fs.readFileSync(path.join(cwd, ".pi", "extensions", "library.ts"), "utf8"));
  for (const dir of [".acme", ".pi"]) write(path.join(root, dir, "extensions", "home.mjs"), plain(`home${dir}`));
  const { listed } = start(running, npmBin, { PIPELINER_PI_SDK: acme });
  assert(listed === "acme,home.acme,library", `only its extensions are found (got ${listed})`);
}

fs.rmSync(root, { recursive: true, force: true });
finish();
