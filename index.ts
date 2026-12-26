import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { buildClaudeArgs, EFFORT_LEVELS } from "./args.ts";
import { listBridgeTools, writeMcpConfig } from "./bridge.ts";
import { DEFAULT_TOOLS, mapTools } from "./tools.ts";
import { DEFAULT_TIMEOUT_SECONDS, failureReason, runClaude, runLog, type RunResult } from "./run.ts";
import { recordUsage } from "./usage.ts";
import { summarize, validateSummaryConfig } from "./summary.ts";

const MAX_VALIDATOR_RETRIES = 10;
const DEFAULT_RETRIES = 3;
const MAX_TIMEOUT_SECONDS = 2_147_483;
const RETRY_WAIT_MS = Number(process.env.PIPELINER_CLAUDE_RETRY_WAIT_MS ?? 10_000);
const USAGE_LIMIT = /^You've hit your .*limit/;

const label = (step: any, loopId?: string) =>
  loopId ? `Claude step "${step.id}" in loop "${loopId}"` : `Claude step "${step.id}"`;

function toolErrors(step: any, cwd: string): string[] {
  if (step.tools?.length === 0) return [];
  let available: string[];
  try {
    available = listBridgeTools(cwd);
  } catch (err) {
    return [`could not load the pi tool bridge to check tools: ${err instanceof Error ? err.message : String(err)}`];
  }
  return mapTools(step.tools, available).bridge.filter((name) => !available.includes(name)).map((name) => `unknown tool "${name}" (not a built-in tool and not registered by any pi extension)`);
}

export const executor = {
  type: "claude",

  validateSummaryConfig,

  summarize,

  validate(step: any, ctx: any) {
    const p = label(step, ctx.loopId);
    if (!step.path || typeof step.path !== "string") return `${p}: missing or invalid path`;
    if (step.append !== undefined) {
      const err = ctx.helpers.validateAppendOrPrepend(step.append, step.id, "append", ctx.loopId, "Claude step");
      if (err) return err;
    }
    if (step.prepend !== undefined) {
      const err = ctx.helpers.validateAppendOrPrepend(step.prepend, step.id, "prepend", ctx.loopId, "Claude step");
      if (err) return err;
    }
    if ("tools" in step) {
      if (!Array.isArray(step.tools)) return `${p}: tools must be an array of strings`;
      for (const tool of step.tools) {
        if (typeof tool !== "string" || !tool.trim()) return `${p}: each entry in tools must be a non-empty string`;
      }
    }
    if ("skills" in step) {
      const err = ctx.helpers.validateSkills(step.skills, step.id, ctx.loopId, "Claude step");
      if (err) return err;
    }
    if ("model" in step && (typeof step.model !== "string" || !step.model.trim())) {
      return `${p}: model must be a non-empty string`;
    }
    if ("effort" in step && !EFFORT_LEVELS.includes(step.effort)) {
      return `${p}: effort must be one of ${EFFORT_LEVELS.join(", ")}`;
    }
    if ("retry" in step && (!Number.isInteger(step.retry) || step.retry <= 0)) {
      return `${p}: retry must be a positive integer`;
    }
    if ("validator" in step && (typeof step.validator !== "string" || !step.validator.trim())) {
      return `${p}: validator must be a non-empty string`;
    }
    if ("timeout" in step && (!Number.isInteger(step.timeout) || step.timeout <= 0)) {
      return `${p}: timeout must be a positive integer`;
    }
    return null;
  },

  resolve(step: any, ctx: any) {
    const p = label(step, ctx.loopId);
    if (!step.path.endsWith(".md")) {
      ctx.errors.push(`${p}: path must end with .md extension: ${step.path}`);
    }
    const resolvedPath = ctx.helpers.resolvePromptPath(step.path, ctx.basePath);
    if (!fs.existsSync(resolvedPath)) {
      ctx.errors.push(`${p}: prompt file not found: ${resolvedPath}`);
    }
    if (step.append) ctx.helpers.validateVariableRefs(step.append, step.id, ctx.errors, ctx.allScopedPaths);
    if (step.prepend) ctx.helpers.validateVariableRefs(step.prepend, step.id, ctx.errors, ctx.allScopedPaths);
    if (step.input) ctx.helpers.validateVariableRefs(step.input, step.id, ctx.errors, ctx.allScopedPaths);
    if (step.validator) {
      const resolvedValidator = ctx.helpers.resolveScriptPath(step.validator, ctx.basePath);
      if (!fs.existsSync(resolvedValidator)) {
        ctx.errors.push(`${p}: validator script not found: ${resolvedValidator}`);
      } else {
        step.validator = resolvedValidator;
      }
    }
    for (const error of toolErrors(step, process.cwd())) {
      ctx.errors.push(`${p}: ${error}`);
    }
  },

  async execute(step: any, ctx: any) {
    const { helpers, isDebug, variables, basePath } = ctx;
    const log = (line: string, details?: Record<string, unknown>) => { if (isDebug) helpers.debugLog(line, details); };
    const cwd = process.cwd();

    if (isDebug) {
      log(`Claude step config:`);
      log(`  id: ${step.id}`);
      log(`  path: ${step.path}`);
      log(`  model: ${step.model ?? "(claude default)"}`);
      log(`  effort: ${step.effort ?? "(claude default)"}`);
      log(`  tools: ${step.tools === undefined ? "(default pi tools)" : `[${step.tools.join(", ")}]`}`);
      if (step.skills !== undefined) log(`  skills: [${step.skills.join(", ")}]`);
      if (step.inputEscapeCondition) log(`  input escape condition: "${step.inputEscapeCondition}"`);
    }

    const assembled = helpers.assemblePrompt(step, basePath, variables, isDebug, { injectTools: false });
    if (assembled.escaped) {
      log(`Claude step "${step.id}" SKIPPED: input escape condition matched`);
      return {
        stepId: step.id,
        escaped: true,
        output: "",
        promptUsed: assembled.promptUsed || "",
        variableResolutions: [],
        inputResolutions: assembled.inputResolutions,
        timestamp: Date.now(),
      };
    }

    const { promptUsed, systemPrompt, userPrompt, variableResolutions, resolvedPath } = assembled;
    const tools: string[] = step.tools ?? DEFAULT_TOOLS;
    const mapped = mapTools(tools, tools.length > 0 ? listBridgeTools(cwd) : []);
    const skills = tools.some((t) => t === "read" || t === "bash") ? await helpers.skillsPrompt(cwd, step.skills) : "";
    const appendSystemPrompt = [systemPrompt, skills].filter((s) => s.length > 0).join("\n\n");
    const mcp = mapped.bridge.length > 0 ? writeMcpConfig(mapped.bridge, cwd) : undefined;
    // Before killOnStop: the bridge must find it when Claude is gone
    const stopBridge = () => mcp?.stop();
    ctx.signal?.addEventListener("abort", stopBridge, { once: true });
    const maxRetries = step.retry ?? DEFAULT_RETRIES;
    const timeoutMs = Math.min(step.timeout ?? DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS) * 1000;

    const fail = (output: string, failReason: string) => ({
      stepId: step.id,
      output,
      failed: true,
      failReason,
      promptUsed,
      variableResolutions,
      selectedPrompt: resolvedPath,
      model: step.model,
      effort: step.effort,
      timestamp: Date.now(),
    });

    const wait = async (ms: number) => {
      await (helpers.pause?.(ms, ctx.signal) ?? new Promise<void>((r) => setTimeout(r, ms)));
      ctx.signal?.throwIfAborted();
    };

    const run = async (sessionId: string, resume: boolean, prompt: string): Promise<RunResult> => {
      const result = await runClaude(
        buildClaudeArgs({
          sessionId,
          resume,
          model: step.model,
          effort: step.effort,
          builtinTools: mapped.builtin,
          allowedTools: mapped.allowed,
          mcpConfigPath: mcp?.path,
          appendSystemPrompt,
          thinkingSummaries: isDebug,
        }),
        prompt,
        cwd,
        timeoutMs,
        isDebug ? runLog(helpers) : undefined,
        (proc) => helpers.killOnStop?.(proc, ctx.signal, mcp?.tag),
      );
      recordUsage(ctx.usage, sessionId, result.usage);
      ctx.signal?.throwIfAborted();
      return result;
    };

    try {
      let lastFailure = "no response from Claude";
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (attempt > 0) {
          log(`Claude step "${step.id}" retry ${attempt}/${maxRetries} (${lastFailure})`);
          await wait(RETRY_WAIT_MS);
        }

        const sessionId = randomUUID();
        let result = await run(sessionId, false, userPrompt);
        let tokenInput = result.tokenInput ?? 0;
        let tokenOutput = result.tokenOutput ?? 0;
        let costUsd = result.costUsd ?? 0;

        if (!result.output || result.isError) {
          lastFailure = failureReason(result, timeoutMs / 1000);
          log(`Claude step "${step.id}" attempt ${attempt + 1}/${maxRetries + 1}: ${lastFailure}`);
          if (USAGE_LIMIT.test(result.output)) {
            const limitWaitMs = Number(process.env.PIPELINER_CLAUDE_LIMIT_WAIT_MS ?? 30 * 60_000);
            log(`Claude step "${step.id}" waiting ${limitWaitMs / 1000}s for the usage limit to reset`);
            await wait(limitWaitMs);
            attempt--;
            continue;
          }
          if (attempt === maxRetries) {
            return fail(`(no response from Claude: ${lastFailure})`, `Step "${step.id}" returned no response from Claude: ${lastFailure}`);
          }
          continue;
        }

        if (attempt > 0) log(`Claude step "${step.id}" succeeded on retry ${attempt}/${maxRetries}`);

        if (step.validator) {
          log(`  [validator] initial model response (${result.output.length} chars):\n${result.output}`);
          let passed = false;
          for (let vAttempt = 0; vAttempt < MAX_VALIDATOR_RETRIES; vAttempt++) {
            log(`  [validator] → ${step.validator} (attempt ${vAttempt + 1}/${MAX_VALIDATOR_RETRIES})`);
            const { exitCode, stdout } = await helpers.runValidatorScript(step.validator, result.output, ctx.signal);
            ctx.signal?.throwIfAborted();
            log(`  [validator] ← exit=${exitCode}: ${stdout || "(no output)"}`, { action: "validator.end", exit_code: exitCode, outcome: exitCode === 0 ? "success" : "failure" });
            if (exitCode === 0) {
              passed = true;
              break;
            }
            if (vAttempt === MAX_VALIDATOR_RETRIES - 1) break;
            log(`  [validator] re-prompting session (${stdout.length} chars)`);
            const next = await run(sessionId, true, stdout);
            tokenInput += next.tokenInput ?? 0;
            tokenOutput += next.tokenOutput ?? 0;
            costUsd += next.costUsd ?? 0;
            result = next;
            log(`  [validator] model response (${result.output.length} chars):\n${result.output}`);
            if (!result.output || result.isError) {
              return fail(result.output, `Step "${step.id}" returned no response from Claude while fixing validator feedback: ${failureReason(result, timeoutMs / 1000)}`);
            }
          }
          if (!passed) {
            log(`  [validator] exhausted after ${MAX_VALIDATOR_RETRIES} attempts, pipeline failing`);
            return fail(result.output, `Step "${step.id}" output validation failed after ${MAX_VALIDATOR_RETRIES} attempts`);
          }
          log(`  [validator] passed`);
        }

        log(`Claude step completed:`);
        log(`  model output (${result.output.length} chars):\n${result.output}`);
        log(`  prompt used (${promptUsed.length} chars):\n${promptUsed}`);
        log(`  selected prompt file: ${resolvedPath}`);

        return {
          stepId: step.id,
          output: result.output,
          promptUsed,
          variableResolutions,
          selectedPrompt: resolvedPath,
          model: step.model,
          effort: step.effort,
          tokenInput,
          tokenOutput,
          costUsd,
          numTurns: result.numTurns,
          timestamp: Date.now(),
        };
      }
      return fail("(no response from Claude)", `Step "${step.id}" returned no response from Claude`);
    } finally {
      ctx.signal?.removeEventListener("abort", stopBridge);
      mcp?.cleanup();
    }
  },

  report(result: any): string[] {
    const lines: string[] = [];
    if (result.stopped) {
      lines.push(`Claude Step (STOPPED): ${result.stepId}`);
      lines.push(`  Timestamp: ${new Date(result.timestamp).toISOString()}`);
    } else if (result.failed) {
      lines.push(`Claude Step (FAILED): ${result.stepId}`);
      lines.push(`  Status: FAILED: ${result.failReason || "unknown"}`);
      lines.push(`  Timestamp: ${new Date(result.timestamp).toISOString()}`);
    } else if (result.escaped !== undefined) {
      lines.push(`Claude Step (SKIPPED): ${result.stepId}`);
      for (const ir of result.inputResolutions ?? []) {
        lines.push(`  Input: ${JSON.stringify(ir.resolved)} (${ir.resolved.length} chars)`);
      }
    } else {
      lines.push(`Claude Step: ${result.stepId}`);
      lines.push(`  Timestamp: ${new Date(result.timestamp).toISOString()}`);
      const out = result.output || "";
      lines.push(`  Output (${out.length} chars): ${out.substring(0, 300)}${out.length > 300 ? "..." : ""}`);
      if (result.selectedPrompt) lines.push(`  Selected prompt: ${result.selectedPrompt}`);
      lines.push(`  Model: ${result.model ?? "(claude default)"}${result.effort ? `, effort: ${result.effort}` : ""}`);
      if (result.tokenInput !== undefined) lines.push(`  Token input: ${result.tokenInput}`);
      if (result.tokenOutput !== undefined) lines.push(`  Token output: ${result.tokenOutput}`);
      if (result.costUsd !== undefined) lines.push(`  Cost (USD): ${result.costUsd}`);
    }
    const promptUsed = result.promptUsed || "";
    if (promptUsed && result.escaped === undefined) {
      lines.push(`  Prompt preview: ${promptUsed.substring(0, 200)}${promptUsed.length > 200 ? "..." : ""}`);
    }
    if (result.variableResolutions && result.variableResolutions.length > 0) {
      lines.push("  Variable resolutions:");
      for (const vr of result.variableResolutions) {
        lines.push(`    - ${vr.original} -> ${vr.resolved}`);
      }
    }
    return lines;
  },
};

export default function () {}
