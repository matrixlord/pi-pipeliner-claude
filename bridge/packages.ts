import * as fs from "node:fs";
import * as path from "node:path";
import { indexFile, isPipelinerPlugin, realPath } from "./discover.ts";

export interface PiExtension {
  path: string;
  enabled: boolean;
  fromPackage: boolean;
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
    if ([path.basename(dir), packageName(dir)].some((name) => isPipelinerPlugin(name.replace(/^pi-/, "")))) return true;
    if (dir === root || dir === path.dirname(dir)) return false;
  }
}

// Pipelines run only in projects that pi trusts, except in the home folder, where they always run
function isProjectTrusted(sdk: any, cwd: string, home: string, agentDir: string): boolean {
  if (realPath(cwd) !== realPath(home)) return true;
  const saved = new sdk.ProjectTrustStore(agentDir).get(cwd);
  return saved ?? sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: false }).getDefaultProjectTrust() === "always";
}

export async function listPiExtensions(cwd: string, home: string, warn: (message: string) => void): Promise<PiExtension[]> {
  let sdk: any;
  try {
    sdk = await import("@earendil-works/pi-coding-agent");
  } catch (err) {
    warn(`Installed packages are not searched: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
  const agentDir = sdk.getAgentDir();
  const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: isProjectTrusted(sdk, cwd, home, agentDir) });
  const manager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager });
  const { extensions } = await withOfflineNpm<any>(() => manager.resolve(async () => "skip"));
  return extensions.flatMap(({ path: found, enabled, metadata }: any) => {
    const file = indexFile(found) ?? found;
    const fromPackage = metadata.origin === "package";
    return fromPackage && belongsToPipeliner(file, metadata.baseDir) ? [] : [{ path: file, enabled, fromPackage }];
  });
}
