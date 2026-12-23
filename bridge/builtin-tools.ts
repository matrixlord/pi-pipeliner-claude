import * as fs from "node:fs";
import * as path from "node:path";
import type { PiToolDefinition } from "./shim.ts";

const lsTool: PiToolDefinition = {
  name: "ls",
  description: "List the entries of a directory. Directories are suffixed with '/'. Path is relative to the working directory (default '.').",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory to list, relative to the working directory. Defaults to '.'" },
      limit: { type: "number", description: "Maximum number of entries to return" },
    },
  },
  async execute(_id: string, params: { path?: string; limit?: number }, _signal: unknown, _onUpdate: unknown, ctx: { cwd: string }) {
    const dir = path.resolve(ctx.cwd, params.path || ".");
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      const limited = params.limit && params.limit > 0 ? entries.slice(0, params.limit) : entries;
      const text = limited.length > 0 ? limited.join("\n") : "(empty directory)";
      return { content: [{ type: "text", text }] };
    } catch (err: any) {
      return { content: [{ type: "text", text: `error: ${err.message}` }], details: { error: err.message } };
    }
  },
};

export const builtinBridgeTools: PiToolDefinition[] = [lsTool];
