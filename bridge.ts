import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BRIDGE_SERVER_NAME } from "./tools.ts";

const BRIDGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "bridge");
const REGISTER = pathToFileURL(path.join(BRIDGE_DIR, "register.mjs")).href;
const SERVER = path.join(BRIDGE_DIR, "server.ts");

const listCache = new Map<string, string[]>();
const liveConfigDirs = new Set<string>();

function removeConfigDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  liveConfigDirs.delete(dir);
}

process.on("exit", () => {
  for (const dir of liveConfigDirs) {
    try { removeConfigDir(dir); } catch {}
  }
});

export function listBridgeTools(cwd: string): string[] {
  const cached = listCache.get(cwd);
  if (cached) return cached;
  const stdout = execFileSync(process.execPath, ["--import", REGISTER, SERVER, "--list"], {
    cwd,
    env: { ...process.env, PIPELINER_BRIDGE_CWD: cwd },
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

export function writeMcpConfig(bridgeTools: string[], cwd: string): { path: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipeliner-claude-"));
  liveConfigDirs.add(dir);
  const file = path.join(dir, "mcp.json");
  const config = {
    mcpServers: {
      [BRIDGE_SERVER_NAME]: {
        command: process.execPath,
        args: ["--import", REGISTER, SERVER],
        env: { PIPELINER_BRIDGE_CWD: cwd, PIPELINER_BRIDGE_TOOLS: bridgeTools.join(",") },
      },
    },
  };
  fs.writeFileSync(file, JSON.stringify(config));
  return { path: file, cleanup: () => removeConfigDir(dir) };
}
