import * as fs from "node:fs";
import * as path from "node:path";
import type { PiExtension } from "./packages.ts";

const INDEX_CANDIDATES = ["index.ts", "index.js", "index.mjs"];
const FILE_EXTENSIONS = [".ts", ".js", ".mjs"];

export function isPipelinerPlugin(name: string): boolean {
  return name === "pipeliner" || name.startsWith("pipeliner-");
}

export function extensionDirs(cwd: string, home: string): string[] {
  return [
    path.join(cwd, ".pi", "extensions"),
    path.join(home, ".pi", "agent", "extensions"),
    path.join(home, ".pi", "extensions"),
  ];
}

export function indexFile(dir: string): string | undefined {
  return INDEX_CANDIDATES.map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
}

export function realPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

export function discoverExtensionEntries(dirs: string[]): string[] {
  const entries: string[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = fs.readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (isPipelinerPlugin(name)) continue;
        const index = indexFile(full);
        if (index) entries.push(index);
      } else if (FILE_EXTENSIONS.includes(path.extname(name)) && !name.endsWith(".d.ts")) {
        entries.push(full);
      }
    }
  }
  return entries;
}

export function selectEntries(folderEntries: string[], piExtensions: PiExtension[]): string[] {
  const inFolders = new Set(folderEntries.map(realPath));
  const known = new Set(piExtensions.map((e) => realPath(e.path)));
  return [
    ...piExtensions.filter((e) => e.enabled && (e.fromPackage || inFolders.has(realPath(e.path)))).map((e) => e.path),
    ...folderEntries.filter((entry) => !known.has(realPath(entry))),
  ];
}
