import * as fs from "node:fs";
import * as path from "node:path";

const INDEX_CANDIDATES = ["index.ts", "index.js", "index.mjs"];
const FILE_EXTENSIONS = [".ts", ".js", ".mjs"];

export function isPipelinerPlugin(name: string): boolean {
  return name === "pipeliner" || name.startsWith("pipeliner-");
}

export function extensionDirs(cwd: string, home: string): string[] {
  return [
    path.join(home, ".pi", "extensions"),
    path.join(home, ".pi", "agent", "extensions"),
    path.join(cwd, ".pi", "extensions"),
  ];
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
        const index = INDEX_CANDIDATES.map((f) => path.join(full, f)).find((f) => fs.existsSync(f));
        if (index) entries.push(index);
      } else if (FILE_EXTENSIONS.includes(path.extname(name)) && !name.endsWith(".d.ts")) {
        entries.push(full);
      }
    }
  }
  return entries;
}
