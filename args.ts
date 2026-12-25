export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];

export interface ClaudeArgsInput {
  sessionId: string;
  resume: boolean;
  model?: string;
  effort?: string;
  builtinTools: string[];
  allowedTools: string[];
  mcpConfigPath?: string;
  appendSystemPrompt?: string;
  thinkingSummaries?: boolean;
}

export function buildClaudeArgs(input: ClaudeArgsInput): string[] {
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--permission-mode", "dontAsk",
    input.resume ? "--resume" : "--session-id", input.sessionId,
  ];
  if (input.model) args.push("--model", input.model);
  if (input.effort) args.push("--effort", input.effort);
  args.push("--tools", input.builtinTools.join(","));
  if (input.allowedTools.length > 0) args.push("--allowedTools", input.allowedTools.join(","));
  if (input.mcpConfigPath) args.push("--mcp-config", input.mcpConfigPath);
  if (input.appendSystemPrompt) args.push("--append-system-prompt", input.appendSystemPrompt);
  if (input.thinkingSummaries) args.push("--settings", JSON.stringify({ showThinkingSummaries: true }));
  return args;
}
