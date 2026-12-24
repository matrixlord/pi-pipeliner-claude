export const BUILTIN_TOOL_MAP: Record<string, string> = {
  read: "Read",
  write: "Write",
  edit: "Edit",
  bash: "Bash",
  grep: "Grep",
  find: "Glob",
};

export const DEFAULT_TOOLS = ["read", "write", "edit", "bash", "grep", "find", "ls"];

export const BRIDGE_SERVER_NAME = "pi";

export interface MappedTools {
  builtin: string[];
  bridge: string[];
  allowed: string[];
}

export function mapTools(tools: string[] | undefined, registered: string[] = []): MappedTools {
  const names = tools ?? DEFAULT_TOOLS;
  const builtin: string[] = [];
  const bridge: string[] = [];
  for (const name of names) {
    const claudeName = registered.includes(name) ? undefined : BUILTIN_TOOL_MAP[name];
    if (claudeName) {
      if (!builtin.includes(claudeName)) builtin.push(claudeName);
    } else if (!bridge.includes(name)) {
      bridge.push(name);
    }
  }
  const allowed = [...builtin, ...bridge.map((name) => `mcp__${BRIDGE_SERVER_NAME}__${name}`)];
  return { builtin, bridge, allowed };
}
