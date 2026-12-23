import { randomUUID } from "node:crypto";
import { buildClaudeArgs, EFFORT_LEVELS } from "./args.ts";
import { recordUsage } from "./usage.ts";
import { DEFAULT_TIMEOUT_SECONDS, runClaude, type RunResult } from "./run.ts";

const TIMEOUT_MS = DEFAULT_TIMEOUT_SECONDS * 1000;

export function validateSummaryConfig(config: any, ctx: any): string | null {
  const p = `Loop step "${ctx.loopId}": summary`;
  if ("model" in config && (typeof config.model !== "string" || !config.model.trim())) {
    return `${p}.model must be a non-empty string`;
  }
  if ("effort" in config && !EFFORT_LEVELS.includes(config.effort)) {
    return `${p}.effort must be one of ${EFFORT_LEVELS.join(", ")}`;
  }
  return null;
}

function failure(result: RunResult): string {
  if (result.timedOut) return `timed out after ${DEFAULT_TIMEOUT_SECONDS}s`;
  return result.output || result.stderr || `claude exited with code ${result.exitCode} and produced no response`;
}

export async function summarize(prompt: string, config: any, ctx: any) {
  const log = (line: string) => { if (ctx.isDebug) ctx.helpers.debugLog(line); };
  const sessionId = randomUUID();
  const run = async (resume: boolean, message: string): Promise<string> => {
    const args = buildClaudeArgs({
      sessionId,
      resume,
      model: config.model,
      effort: config.effort,
      builtinTools: [],
      allowedTools: [],
    });
    const result = await runClaude(args, message, process.cwd(), TIMEOUT_MS, log);
    recordUsage(ctx.usage, sessionId, result.usage);
    if (!result.output || result.isError) throw new Error(failure(result));
    return result.output;
  };

  log(`Claude summary for loop "${ctx.loopId}" iteration ${ctx.iteration}: model=${config.model ?? "(claude default)"}, effort=${config.effort ?? "(claude default)"}`);
  const output = await run(false, prompt);
  return { output, reply: (message: string) => run(true, message), dispose: () => {} };
}
