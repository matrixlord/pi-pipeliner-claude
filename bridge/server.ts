import * as fs from "node:fs";
import * as os from "node:os";
import { createMcpHandler, serveStdio, type BridgeTool } from "./mcp.ts";
import { loadPiTools, toBridgeTool } from "./registry.ts";
import { discoverExtensionEntries, extensionDirs, selectEntries } from "./discover.ts";
import { isProjectTrusted, listPiExtensions, loadPiSdk } from "./packages.ts";
import { loadValidateArguments } from "./validate.ts";
import { runShutdownHandlers } from "./shutdown.ts";
import type { ShutdownHandler } from "./shim.ts";

const warn = (message: string) => process.stderr.write(`[pipeliner-pi-bridge] ${message}\n`);
const writeOut = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
// When Claude is gone, a write fails. Without a listener that ends the bridge before session_shutdown is done
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});

const cwd = process.env.PIPELINER_BRIDGE_CWD || process.cwd();
const home = os.homedir();
const sdk = await loadPiSdk(warn);
const projectTrusted = isProjectTrusted(sdk, cwd, home);
const folders = extensionDirs(cwd, home, sdk?.CONFIG_DIR_NAME, sdk?.getAgentDir());
const entries = selectEntries(discoverExtensionEntries(folders), await listPiExtensions(sdk, cwd, projectTrusted));
const shutdownHandlers = new Map<string, Set<ShutdownHandler>>();
const tools = await loadPiTools(entries, warn, shutdownHandlers);

if (process.argv.includes("--list")) {
  writeOut(JSON.stringify([...tools.keys()]), () => process.exit(0));
  await new Promise(() => {});
}

const requested = (process.env.PIPELINER_BRIDGE_TOOLS || "").split(",").map((s) => s.trim()).filter(Boolean);
const runningCalls = new Set<AbortController>();
const validate = await loadValidateArguments(warn);
const exposed = new Map<string, BridgeTool>();
// No pi session starts here, so only extensions whose tools were called have something to close
const toClose = new Set<Set<ShutdownHandler>>();
for (const name of requested) {
  const tool = tools.get(name);
  if (tool) {
    const bridgeTool = toBridgeTool(tool, cwd, projectTrusted, validate);
    exposed.set(name, {
      ...bridgeTool,
      async run(params) {
        toClose.add(shutdownHandlers.get(name) ?? new Set());
        const call = new AbortController();
        runningCalls.add(call);
        try {
          return await bridgeTool.run(params, call.signal);
        } finally {
          runningCalls.delete(call);
        }
      },
    });
  } else {
    warn(`Requested tool "${name}" was not found`);
  }
}

const stopFile = process.env.PIPELINER_BRIDGE_STOP_FILE;
serveStdio(
  createMcpHandler(exposed),
  writeOut,
  () => stopFile !== undefined && fs.existsSync(stopFile),
  () => { for (const call of runningCalls) call.abort(); },
  () => runShutdownHandlers([...toClose].flatMap((handlers) => [...handlers]), cwd, projectTrusted, warn),
);
