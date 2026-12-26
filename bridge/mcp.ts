export interface BridgeTool {
  name: string;
  description: string;
  parameters: unknown;
  run: (params: any, signal?: AbortSignal) => Promise<{ text: string; content?: unknown[]; isError: boolean }>;
}

const PROTOCOL_FALLBACK = "2025-06-18";
export const MAX_RESULT_SIZE_CHARS = 200000;

export function createMcpHandler(tools: Map<string, BridgeTool>) {
  return async function handle(message: any): Promise<any | null> {
    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;

    const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const fail = (code: number, text: string) => ({ jsonrpc: "2.0", id, error: { code, message: text } });

    switch (method) {
      case "initialize":
        return ok({
          protocolVersion: params?.protocolVersion ?? PROTOCOL_FALLBACK,
          capabilities: { tools: {} },
          serverInfo: { name: "pipeliner-pi-tools", version: "1.0.0" },
        });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({
          tools: [...tools.values()].map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.parameters && typeof t.parameters === "object" ? t.parameters : { type: "object", properties: {} },
            _meta: { "anthropic/maxResultSizeChars": MAX_RESULT_SIZE_CHARS },
          })),
        });
      case "tools/call": {
        const tool = tools.get(params?.name);
        if (!tool) return fail(-32602, `Unknown tool: ${params?.name}`);
        try {
          const { text, content, isError } = await tool.run(params?.arguments ?? {});
          return ok({ content: content ?? [{ type: "text", text }], isError });
        } catch (err) {
          return ok({ content: [{ type: "text", text: `ERROR: ${err instanceof Error ? err.message : String(err)}` }], isError: true });
        }
      }
      default:
        if (isNotification) return null;
        return fail(-32601, `Method not found: ${method}`);
    }
  };
}

export function serveStdio(
  handler: (message: any) => Promise<any | null>,
  write: (text: string, done?: () => void) => void,
  isStoppedByUser: () => boolean,
  stopTools: () => void,
  shutdown: () => Promise<void>,
): void {
  const running = new Set<Promise<void>>();
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const call = handler(message).then((response) => {
        if (response) write(JSON.stringify(response) + "\n");
      }).finally(() => { running.delete(call); });
      running.add(call);
    }
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await shutdown();
    write("", () => process.exit(0));
  };
  process.stdin.on("end", async () => {
    if (isStoppedByUser()) {
      stopTools();
      await Promise.all(running);
    }
    await stop();
  });
  // Not once: at the step timeout SIGTERM can come twice, from run.ts and from Claude Code, and without a listener the second one ends the bridge
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);
}
