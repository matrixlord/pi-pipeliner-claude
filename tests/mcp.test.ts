import { assert, section, finish } from "./harness.ts";
import { createMcpHandler, type BridgeTool } from "../bridge/mcp.ts";
import { createShimPi, createToolContext } from "../bridge/shim.ts";

const echo: BridgeTool = {
  name: "echo",
  description: "echoes",
  parameters: { type: "object", properties: { v: { type: "string" } } },
  async run(params) { return { text: `echo:${params.v}`, isError: false }; },
};
const boom: BridgeTool = { name: "boom", description: "", parameters: undefined, async run() { throw new Error("kaput"); } };
const blocked: BridgeTool = { name: "blocked", description: "", parameters: {}, async run() { return { text: "BLOCKED", isError: true }; } };
const handle = createMcpHandler(new Map([[echo.name, echo], [boom.name, boom], [blocked.name, blocked]]));

section("MCP handler: initialize / ping / list");
{
  const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
  assert(init.result.protocolVersion === "2025-03-26" && init.result.capabilities.tools !== undefined, "initialize echoes the client protocol version and advertises tools");
  assert((await handle({ jsonrpc: "2.0", method: "notifications/initialized" })) === null, "notifications get no response");
  assert((await handle({ jsonrpc: "2.0", id: 2, method: "ping" })).result !== undefined, "ping answered");
  const list = await handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  const names = list.result.tools.map((t: any) => t.name);
  assert(names.join(",") === "echo,boom,blocked", "tools/list returns the exposed tools");
  assert(list.result.tools[0].inputSchema.properties.v.type === "string", "original JSON schema is passed through");
  assert(list.result.tools[1].inputSchema.type === "object", "missing schema falls back to an empty object schema");
  assert(list.result.tools.every((t: any) => t._meta["anthropic/maxResultSizeChars"] === 200000), "every tool returns up to 200000 chars inline");
}

section("MCP handler: tools/call");
{
  const ok = await handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo", arguments: { v: "x" } } });
  assert(ok.result.content[0].text === "echo:x" && ok.result.isError === false, "call returns the tool text");
  const thrown = await handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "boom", arguments: {} } });
  assert(thrown.result.isError === true && thrown.result.content[0].text.includes("kaput"), "a throwing tool becomes an isError result");
  const flagged = await handle({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "blocked", arguments: {} } });
  assert(flagged.result.isError === true, "isError from the tool is preserved");
  const unknown = await handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "nope", arguments: {} } });
  assert(unknown.error?.code === -32602, "unknown tool is a JSON-RPC error");
  const method = await handle({ jsonrpc: "2.0", id: 8, method: "nonsense" });
  assert(method.error?.code === -32601, "unknown method is a JSON-RPC error");
}

section("shim pi: registerTool is captured, other pi.* calls are ignored with a warning");
{
  const registered: any[] = [];
  const warnings: string[] = [];
  const pi = createShimPi((t) => registered.push(t), (m) => warnings.push(m));
  pi.registerTool({ name: "t1", execute: async () => ({}) });
  pi.on("tool_call", () => {});
  pi.on("tool_call", () => {});
  pi.registerCommand("x", {});
  assert(registered.length === 1 && registered[0].name === "t1", "registerTool captured");
  assert(warnings.length === 2 && warnings[0].includes("pi.on()") && warnings[1].includes("pi.registerCommand()"), "each unsupported pi.* method warns once");
}

section("tool context: cwd, trust and signal are real, model and session are empty");
{
  const ctx: any = createToolContext("/work", true);
  assert(ctx.cwd === "/work" && ctx.hasUI === false, "cwd and hasUI provided");
  assert(ctx.mode === "print" && ctx.signal === undefined && ctx.isProjectTrusted() === true, "mode, signal and project trust provided");
  assert(ctx.ui.notify("x") === undefined && ctx.ui.setStatus("a", "b") === undefined, "ui calls are no-ops");
  assert(ctx.model === undefined && ctx.thinkingLevel === undefined, "no model and no thinking level");
  assert(ctx.sessionManager.getSessionId() === "" && ctx.sessionManager.getSessionFile() === undefined, "empty session id and no session file");
  const error = (read: () => unknown) => { try { read(); return ""; } catch (e: any) { return e.message; } };
  assert(error(() => ctx.modelRegistry).includes("uses ctx.modelRegistry, which"), "unsupported ctx members throw an error naming the member");
  assert(error(() => ctx.sessionManager.getEntries()).includes("uses ctx.sessionManager.getEntries, which"), "so do the other members of sessionManager");
}

finish();
