import { spawnSync } from "node:child_process";

export function processTree(roots: number[]): number[] {
  const { stdout } = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const rows = (stdout ?? "").trim().split("\n").map((row) => row.trim().split(/\s+/).map(Number));
  const pids = new Set(roots);
  for (const pid of pids) {
    for (const [child, parent] of rows) if (parent === pid) pids.add(child);
  }
  return [...pids];
}

export function killAll(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try { process.kill(pid, signal); } catch {}
  }
}
