import { builtinBridgeTools } from "./builtin-tools.ts";
import { createExtensionLoader } from "./load.ts";
import { createShimPi, createToolContext, type PiToolDefinition, type ShutdownHandler } from "./shim.ts";
import type { BridgeTool } from "./mcp.ts";
import type { ValidateArguments } from "./validate.ts";

export async function loadPiTools(entries: string[], warn: (message: string) => void, shutdownHandlers = new Map<string, Set<ShutdownHandler>>()): Promise<Map<string, PiToolDefinition>> {
  const tools = new Map<string, PiToolDefinition>();
  for (const tool of builtinBridgeTools) tools.set(tool.name, tool);

  const load = await createExtensionLoader(warn);
  const owners = new Map<string, string>();
  for (const entry of entries) {
    const handlers = new Set<ShutdownHandler>();
    const shim = createShimPi((tool) => {
      if ((owners.get(tool.name) ?? entry) !== entry) return;
      owners.set(tool.name, entry);
      tools.set(tool.name, tool);
      shutdownHandlers.set(tool.name, handlers);
    }, warn, handlers);
    try {
      const factory = await load(entry);
      if (typeof factory === "function") await factory(shim);
    } catch (err) {
      warn(`Extension skipped (${entry}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return tools;
}

const isImage = (item: any): boolean => item?.type === "image";

function itemText(item: any): string {
  if (isImage(item)) return `[${item.mimeType} image]`;
  return item?.type === "text" ? item.text : JSON.stringify(item);
}

export function toBridgeTool(tool: PiToolDefinition, cwd: string, projectTrusted: boolean, validate?: ValidateArguments): BridgeTool {
  return {
    name: tool.name,
    description: tool.description ?? tool.name,
    parameters: tool.parameters,
    async run(params) {
      const id = `call_${Date.now()}`;
      let args = tool.prepareArguments ? tool.prepareArguments(params) : params;
      if (validate && tool.parameters) args = validate(tool, { type: "toolCall", id, name: tool.name, arguments: args });
      const signal = new AbortController().signal;
      const result = await tool.execute(id, args, signal, () => {}, createToolContext(cwd, projectTrusted, signal));
      const items: any[] = result?.content ?? [];
      const text = items.map(itemText).join("\n");
      const isError = result?.isError === true;
      if (isError || !items.some(isImage)) return { text, isError };
      const content = items.map((c) => (isImage(c) ? { type: "image", data: c.data, mimeType: c.mimeType } : { type: "text", text: itemText(c) }));
      return { text, content, isError };
    },
  };
}
