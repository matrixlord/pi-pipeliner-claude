import * as os from "node:os";
import { createMcpHandler, serveStdio, type BridgeTool } from "./mcp.ts";
import { loadPiTools, toBridgeTool } from "./registry.ts";
import { discoverExtensionEntries, extensionDirs, selectEntries } from "./discover.ts";
import { listPiExtensions } from "./packages.ts";
import { loadValidateArguments } from "./validate.ts";

const warn = (message: string) => process.stderr.write(`[pipeliner-pi-bridge] ${message}\n`);
const writeOut = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);

const cwd = process.env.PIPELINER_BRIDGE_CWD || process.cwd();
const home = os.homedir();
const entries = selectEntries(discoverExtensionEntries(extensionDirs(cwd, home)), await listPiExtensions(cwd, home, warn));
const tools = await loadPiTools(entries, warn);

if (process.argv.includes("--list")) {
  writeOut(JSON.stringify([...tools.keys()]), () => process.exit(0));
  await new Promise(() => {});
}

const requested = (process.env.PIPELINER_BRIDGE_TOOLS || "").split(",").map((s) => s.trim()).filter(Boolean);
const validate = await loadValidateArguments(warn);
const exposed = new Map<string, BridgeTool>();
for (const name of requested) {
  const tool = tools.get(name);
  if (tool) {
    exposed.set(name, toBridgeTool(tool, cwd, validate));
  } else {
    warn(`Requested tool "${name}" was not found`);
  }
}

serveStdio(createMcpHandler(exposed), writeOut);
