import { pathToFileURL } from "node:url";
import { builtinBridgeTools } from "./builtin-tools.ts";
import { createShimPi, createToolContext, type PiToolDefinition } from "./shim.ts";
import { discoverExtensionEntries } from "./discover.ts";
import type { BridgeTool } from "./mcp.ts";

export async function loadPiTools(dirs: string[], cwd: string, warn: (message: string) => void): Promise<Map<string, PiToolDefinition>> {
  const tools = new Map<string, PiToolDefinition>();
  for (const tool of builtinBridgeTools) tools.set(tool.name, tool);

  const shim = createShimPi((tool) => { tools.set(tool.name, tool); }, warn);
  for (const entry of discoverExtensionEntries(dirs)) {
    try {
      const mod = await import(pathToFileURL(entry).href);
      if (typeof mod.default === "function") await mod.default(shim);
    } catch (err) {
      warn(`Extension skipped (${entry}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return tools;
}

export function toBridgeTool(tool: PiToolDefinition, cwd: string): BridgeTool {
  const ctx = createToolContext(cwd);
  return {
    name: tool.name,
    description: tool.description ?? tool.name,
    parameters: tool.parameters,
    async run(params) {
      const result = await tool.execute(`call_${Date.now()}`, params, new AbortController().signal, () => {}, ctx);
      const text = (result?.content ?? [])
        .map((c: any) => (c?.type === "text" ? c.text : JSON.stringify(c)))
        .join("\n");
      const isError = !!(result?.details?.error || result?.details?.blocked);
      return { text, isError };
    },
  };
}
