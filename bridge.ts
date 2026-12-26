import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BRIDGE_SERVER_NAME } from "./tools.ts";

const BRIDGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "bridge");
const REGISTER = pathToFileURL(path.join(BRIDGE_DIR, "register.mjs")).href;
const BRIDGE_SERVER = path.join(BRIDGE_DIR, "server.ts");
const PI_SDK = process.env.PIPELINER_PI_SDK || runningPiDir();

const listCache = new Map<string, string[]>();
const liveConfigDirs = new Set<string>();

function runningPiDir(): string | undefined {
  try {
    let dir = path.dirname(fs.realpathSync(process.argv[1]));
    for (; dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (path.basename(dir) === "pi-coding-agent" && fs.existsSync(path.join(dir, "dist", "index.js"))) return dir;
    }
  } catch {}
  return undefined;
}

function removeConfigDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  liveConfigDirs.delete(dir);
}

// Not session_shutdown: pi also sends it on /new, /resume, /fork and /reload, and pipelines keep running then
process.on("exit", () => {
  for (const dir of liveConfigDirs) {
    try { removeConfigDir(dir); } catch {}
  }
});

export function listBridgeTools(cwd: string): string[] {
  const cached = listCache.get(cwd);
  if (cached) return cached;
  const stdout = execFileSync(process.execPath, ["--import", REGISTER, BRIDGE_SERVER, "--list"], {
    cwd,
    env: { ...process.env, PIPELINER_BRIDGE_CWD: cwd, PIPELINER_PI_SDK: PI_SDK },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 30_000,
  }).toString();
  const names = JSON.parse(stdout) as string[];
  listCache.set(cwd, names);
  return names;
}

export function clearBridgeToolCache(): void {
  listCache.clear();
}

export function writeMcpConfig(bridgeTools: string[], cwd: string): { path: string; tag: string; stop: () => void; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-claude-"));
  liveConfigDirs.add(dir);
  const file = path.join(dir, "mcp.json");
  const stopFile = path.join(dir, "stop");
  // Finds the bridge among the running processes. Not its path: ps can print other than ASCII characters differently
  const tag = `bridge-${path.basename(dir)}`;
  const config = {
    mcpServers: {
      [BRIDGE_SERVER_NAME]: {
        command: process.execPath,
        args: ["--import", REGISTER, BRIDGE_SERVER, tag],
        env: { PIPELINER_BRIDGE_CWD: cwd, PIPELINER_BRIDGE_TOOLS: bridgeTools.join(","), PIPELINER_PI_SDK: PI_SDK, PIPELINER_BRIDGE_STOP_FILE: stopFile },
      },
    },
  };
  fs.writeFileSync(file, JSON.stringify(config));
  return {
    path: file,
    tag,
    // Tells the bridge to let running tools finish. The folder then stays until pi quits: the bridge can look for the file after the step ended
    stop: () => { try { fs.writeFileSync(stopFile, ""); } catch {} },
    cleanup: () => { if (!fs.existsSync(stopFile)) removeConfigDir(dir); },
  };
}
