import * as fs from "node:fs";
import * as path from "node:path";
import type { PiToolDefinition } from "./shim.ts";

const DEFAULT_LIMIT = 500;
const MAX_BYTES = 50 * 1024;

function fitBytes(entries: string[]): string[] {
  let bytes = -1;
  const end = entries.findIndex((entry) => (bytes += Buffer.byteLength(entry) + 1) > MAX_BYTES);
  return end < 0 ? entries : entries.slice(0, end);
}

const lsTool: PiToolDefinition = {
  name: "ls",
  description: `List the entries of a directory. Directories are suffixed with '/'. Path is relative to the working directory (default '.'). Output is truncated to ${DEFAULT_LIMIT} entries or ${MAX_BYTES / 1024}KB (whichever is hit first).`,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory to list, relative to the working directory. Defaults to '.'" },
      limit: { type: "number", description: `Maximum number of entries to return (default: ${DEFAULT_LIMIT})` },
    },
  },
  async execute(_id: string, params: { path?: string; limit?: number }, _signal: unknown, _onUpdate: unknown, ctx: { cwd: string }) {
    const dir = path.resolve(ctx.cwd, params.path || ".");
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      const limit = params.limit && params.limit >= 1 ? Math.floor(params.limit) : DEFAULT_LIMIT;
      const limited = entries.slice(0, limit);
      const shown = fitBytes(limited);
      let text = shown.length > 0 ? shown.join("\n") : "(empty directory)";
      if (shown.length < entries.length) {
        const reason = shown.length < limited.length ? `${MAX_BYTES / 1024}KB limit reached` : `${limit} entries limit reached. Use limit=${limit * 2} for more`;
        text += `\n\n[Showing ${shown.length} of ${entries.length} entries. ${reason}]`;
      }
      return { content: [{ type: "text", text }] };
    } catch (err: any) {
      return { content: [{ type: "text", text: `error: ${err.message}` }], isError: true };
    }
  },
};

export const builtinBridgeTools: PiToolDefinition[] = [lsTool];
