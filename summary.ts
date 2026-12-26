import { randomUUID } from "node:crypto";
import { buildClaudeArgs, EFFORT_LEVELS } from "./args.ts";
import { recordUsage } from "./usage.ts";
import { DEFAULT_TIMEOUT_SECONDS, failureReason, runClaude, runLog } from "./run.ts";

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
      thinkingSummaries: ctx.isDebug,
    });
    const result = await runClaude(args, message, process.cwd(), TIMEOUT_MS, ctx.isDebug ? runLog(ctx.helpers) : undefined, (proc) => ctx.helpers.killOnStop?.(proc, ctx.signal));
    recordUsage(ctx.usage, sessionId, result.usage);
    ctx.signal?.throwIfAborted();
    if (!result.sawResult || !result.output || result.isError) throw new Error(failureReason(result, DEFAULT_TIMEOUT_SECONDS));
    return result.output;
  };

  log(`Claude summary for loop "${ctx.loopId}" iteration ${ctx.iteration}: model=${config.model ?? "(claude default)"}, effort=${config.effort ?? "(claude default)"}`);
  const output = await run(false, prompt);
  return { output, reply: (message: string) => run(true, message), dispose: () => {} };
}
