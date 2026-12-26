import { spawn, type ChildProcess } from "node:child_process";
import { killAll, processTree } from "./process-tree.ts";
import { parseStreamLine, totalInputTokens, type StreamEvent } from "./stream.ts";
import { RunUsageCollector, type RunUsage } from "./usage.ts";

export interface RunResult {
  output: string;
  isError: boolean;
  exitCode: number;
  timedOut: boolean;
  stderr: string;
  tokenInput?: number;
  tokenOutput?: number;
  costUsd?: number;
  numTurns?: number;
  sawResult: boolean;
  usage: RunUsage;
}

export const DEFAULT_TIMEOUT_SECONDS = 2 * 60 * 60;

const KILL_GRACE_MS = 5000;
const LOG_LIMIT = 300;
const clip = (s: string) => (s.length > LOG_LIMIT ? s.slice(0, LOG_LIMIT) + "…" : s);

const liveProcesses = new Set<ChildProcess>();

// Not session_shutdown: pi also sends it on /new, /resume, /fork and /reload, and pipelines keep running then
process.on("exit", () => {
  for (const proc of liveProcesses) {
    try { proc.kill(); } catch {}
  }
});

export function claudeBinary(): string {
  return process.env.PIPELINER_CLAUDE_BIN || "claude";
}

export function failureReason(result: RunResult, timeoutSeconds: number): string {
  if (result.timedOut) return `timed out after ${timeoutSeconds}s`;
  return (result.sawResult && result.output) || result.stderr || `claude exited with code ${result.exitCode} and produced no response`;
}

export interface RunLog {
  line(text: string, details?: Record<string, unknown>): void;
  event(text: string, details: Record<string, unknown>): void;
}

// Pipeliner before 0.1.4 has no logEvent and ignores the details
export function runLog(helpers: any): RunLog {
  return { line: helpers.debugLog, event: (text, details) => helpers.logEvent?.(text, details) };
}

export function runClaude(args: string[], prompt: string, cwd: string, timeoutMs: number, log?: RunLog, onStart?: (proc: ChildProcess) => void): Promise<RunResult> {
  return new Promise((resolve) => {
    const proc = spawn(claudeBinary(), args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    liveProcesses.add(proc);
    onStart?.(proc);
    const toolNames = new Map<string, string>();
    const requests = new RunUsageCollector();
    let buffer = "";
    let stderr = "";
    let text = "";
    let unfinishedText = "";
    let resultEvent: Extract<StreamEvent, { kind: "result" }> | undefined;
    let timedOut = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const handle = (event: StreamEvent) => {
      if (event.kind === "tool_use") {
        toolNames.set(event.id, event.name);
        text = "";
        unfinishedText = "";
        const input = JSON.stringify(event.input);
        log?.line(`  [tool] → ${event.name}(${clip(input)})`, { action: "tool.start", tool: event.name, tool_call_id: event.id, tool_input: input });
      } else if (event.kind === "tool_result") {
        const name = toolNames.get(event.id) ?? "unknown";
        log?.line(`  [tool] ← ${name}${event.isError ? " [error]" : ""} ${clip(JSON.stringify(event.content))}`, {
          action: "tool.end", level: event.isError ? "warn" : "info", outcome: event.isError ? "failure" : "success",
          tool: name, tool_call_id: event.id, tool_output: event.content,
        });
      } else if (event.kind === "thinking") {
        log?.event(event.text, { action: "model.thinking" });
      } else if (event.kind === "assistant_text") {
        if (event.text.trim()) log?.event(event.text, { action: "model.message" });
        text += event.text;
        unfinishedText = "";
      } else if (event.kind === "text_delta") {
        unfinishedText += event.text;
      } else if (event.kind === "request_start") {
        unfinishedText = "";
        requests.started(event.model, event.usage);
      } else if (event.kind === "request_usage") {
        requests.updated(event.usage);
      } else if (event.kind === "result") {
        resultEvent = event;
        const u = event.usage ?? {};
        log?.line(`  [session] result: stopReason=${event.stopReason} turns=${event.numTurns} input=${totalInputTokens(u)} output=${u.output_tokens ?? 0} cost=${event.costUsd ?? "unknown"}${event.isError ? " error" : ""}`);
      }
    };

    proc.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        parseStreamLine(line).forEach(handle);
      }
    });
    proc.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      liveProcesses.delete(proc);
      clearTimeout(timer);
      clearTimeout(killTimer);
      if (buffer.trim()) parseStreamLine(buffer).forEach(handle);
      const raw = (resultEvent?.text || text + unfinishedText).trim().replace(/\n{3,}/g, "\n\n");
      resolve({
        output: raw,
        isError: resultEvent?.isError === true,
        exitCode,
        timedOut,
        stderr: stderr.trim(),
        tokenInput: resultEvent ? totalInputTokens(resultEvent.usage) : undefined,
        tokenOutput: resultEvent?.usage?.output_tokens,
        costUsd: resultEvent?.costUsd,
        numTurns: resultEvent?.numTurns,
        sawResult: resultEvent !== undefined,
        usage: requests.finish(resultEvent?.modelUsage),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      const running = proc.exitCode === null && proc.signalCode === null;
      const pids = running ? processTree([proc.pid!]) : [];
      killAll(pids, "SIGTERM");
      killTimer = setTimeout(() => {
        killAll(processTree(pids), "SIGKILL");
        for (const pipe of proc.stdio) pipe?.destroy();
        finish(1);
      }, KILL_GRACE_MS);
    }, timeoutMs);

    proc.on("error", (err) => {
      stderr += err.message;
      finish(1);
    });
    proc.on("close", (code) => finish(code ?? 0));

    proc.stdin.on("error", () => {});
    proc.stdin.end(prompt);
  });
}
