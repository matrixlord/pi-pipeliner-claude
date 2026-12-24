import * as fs from "node:fs";
import * as path from "node:path";
import { indexFile, isPipelinerPlugin, realPath } from "./discover.ts";

export interface PiExtension {
  path: string;
  enabled: boolean;
}

const OFFLINE_NPM = { npm_config_offline: "true", npm_config_update_notifier: "false" };

async function withOfflineNpm<T>(run: () => Promise<T>): Promise<T> {
  const before = Object.keys(OFFLINE_NPM).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, OFFLINE_NPM);
  try {
    return await run();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function packageName(dir: string): string {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).name ?? "");
  } catch {
    return "";
  }
}

function belongsToPipeliner(file: string, root: string): boolean {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if ([path.basename(dir), packageName(dir)].some(isPipelinerPlugin)) return true;
    if (dir === root || dir === path.dirname(dir)) return false;
  }
}

export async function loadPiSdk(warn: (message: string) => void): Promise<any> {
  try {
    return await import("@earendil-works/pi-coding-agent");
  } catch (err) {
    warn(`Settings and installed packages are not searched: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

// Pipelines run only in projects that pi trusts, except in the home folder, where they always run
export function isProjectTrusted(sdk: any, cwd: string, home: string): boolean {
  if (realPath(cwd) !== realPath(home)) return true;
  if (!sdk) return false;
  const agentDir = sdk.getAgentDir();
  const saved = new sdk.ProjectTrustStore(agentDir).get(cwd);
  return saved ?? sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: false }).getDefaultProjectTrust() === "always";
}

export async function listPiExtensions(sdk: any, cwd: string, projectTrusted: boolean): Promise<PiExtension[]> {
  if (!sdk) return [];
  const agentDir = sdk.getAgentDir();
  const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted });
  const manager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager });
  const { extensions } = await withOfflineNpm<any>(() => manager.resolve(async () => "skip"));
  return extensions.map(({ path: found, enabled, metadata }: any) => {
    const file = indexFile(found) ?? found;
    return { path: file, enabled: enabled && !belongsToPipeliner(file, metadata.baseDir ?? path.dirname(file)) };
  });
}
