import { assert, section, finish } from "./harness.ts";
import { mapTools, DEFAULT_TOOLS } from "../tools.ts";
import { buildClaudeArgs, EFFORT_LEVELS } from "../args.ts";

section("mapTools: built-in names map to Claude tools");
{
  const m = mapTools(["read", "grep", "find"]);
  assert(JSON.stringify(m.builtin) === JSON.stringify(["Read", "Grep", "Glob"]), "read/grep/find -> Read/Grep/Glob");
  assert(m.bridge.length === 0, "no bridge tools");
  assert(JSON.stringify(m.allowed) === JSON.stringify(["Read", "Grep", "Glob"]), "allowed lists the built-ins");
}

section("mapTools: non built-in names go through the bridge");
{
  const m = mapTools(["read", "ls", "search_docs", "run_tests"]);
  assert(JSON.stringify(m.builtin) === JSON.stringify(["Read"]), "only read is a Claude built-in");
  assert(JSON.stringify(m.bridge) === JSON.stringify(["ls", "search_docs", "run_tests"]), "ls and extension tools are bridged");
  assert(m.allowed.includes("mcp__pi__search_docs") && m.allowed.includes("mcp__pi__ls"), "bridged tools are allowed as mcp__pi__<name>");
}

section("mapTools: a name that a pi extension registered goes through the bridge");
{
  const m = mapTools(["read", "bash", "bash", "ls"], ["ls", "bash", "find"]);
  assert(JSON.stringify(m) === JSON.stringify({ builtin: ["Read"], bridge: ["bash", "ls"], allowed: ["Read", "mcp__pi__bash", "mcp__pi__ls"] }), "bash is bridged, read stays Claude's own");
  const d = mapTools(undefined, ["ls", "find"]);
  assert(d.builtin.join() === "Read,Write,Edit,Bash,Grep" && d.bridge.join() === "find,ls", "default tools: only find is bridged besides ls");
}

section("mapTools: defaults, empty list and duplicates");
{
  const d = mapTools(undefined);
  assert(DEFAULT_TOOLS.length === 7, "default tool set has the 7 pi default tools");
  assert(d.builtin.includes("Bash") && d.builtin.includes("Write") && d.builtin.includes("Edit") && d.bridge.includes("ls"), "default maps write/edit/bash and bridges ls");
  const e = mapTools([]);
  assert(e.builtin.length === 0 && e.bridge.length === 0 && e.allowed.length === 0, "empty list means no tools");
  const dup = mapTools(["read", "read", "search_docs", "search_docs"]);
  assert(dup.builtin.length === 1 && dup.bridge.length === 1, "duplicates are collapsed");
}

section("buildClaudeArgs");
{
  const args = buildClaudeArgs({ sessionId: "sid", resume: false, model: "haiku", effort: "low", builtinTools: ["Read"], allowedTools: ["Read", "mcp__pi__ls"], mcpConfigPath: "/x/mcp.json", appendSystemPrompt: "ROLE" });
  const at = (flag: string) => args[args.indexOf(flag) + 1];
  assert(args[0] === "-p", "starts with -p");
  assert(at("--output-format") === "stream-json" && args.includes("--verbose"), "stream-json with --verbose");
  assert(args.includes("--include-partial-messages"), "partial messages carry each request's token counts");
  assert(args.includes("--strict-mcp-config"), "strict MCP config isolates the user's MCP servers");
  assert(at("--permission-mode") === "dontAsk", "permission mode is dontAsk");
  assert(at("--session-id") === "sid" && !args.includes("--resume"), "first call uses --session-id");
  assert(at("--model") === "haiku" && at("--effort") === "low", "model and effort passed");
  assert(at("--tools") === "Read", "--tools lists built-ins");
  assert(at("--allowedTools") === "Read,mcp__pi__ls", "--allowedTools lists built-ins and mcp tools");
  assert(at("--mcp-config") === "/x/mcp.json", "mcp config path passed");
  assert(at("--append-system-prompt") === "ROLE", "role passed with --append-system-prompt");

  const resumed = buildClaudeArgs({ sessionId: "sid", resume: true, builtinTools: [], allowedTools: [] });
  assert(resumed[resumed.indexOf("--resume") + 1] === "sid" && !resumed.includes("--session-id"), "resume uses --resume");
  assert(!resumed.includes("--model") && !resumed.includes("--effort") && !resumed.includes("--allowedTools") && !resumed.includes("--mcp-config") && !resumed.includes("--append-system-prompt"), "optional flags omitted");
  assert(resumed[resumed.indexOf("--tools") + 1] === "", "empty tool set passes an empty --tools value");
  assert(!resumed.includes("--settings"), "no settings without thinkingSummaries");
  const thinking = buildClaudeArgs({ sessionId: "sid", resume: false, builtinTools: [], allowedTools: [], thinkingSummaries: true });
  assert(thinking[thinking.indexOf("--settings") + 1] === '{"showThinkingSummaries":true}', "thinkingSummaries turns on the setting");
  assert(EFFORT_LEVELS.join(",") === "low,medium,high,xhigh,max", "effort levels match claude --help");
}

finish();
