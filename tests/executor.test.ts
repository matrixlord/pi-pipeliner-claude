import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";
import { executor } from "../index.ts";
import { clearBridgeToolCache } from "../bridge.ts";

const here = import.meta.dirname;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-exec-"));
const home = path.join(dir, "home");
process.env.HOME = home;
delete process.env.PI_CODING_AGENT_DIR;
process.env.PIPELINER_CLAUDE_BIN = path.join(here, "fake-claude.mjs");
process.env.PIPELINER_CLAUDE_RETRY_WAIT_MS = "10";
process.env.PIPELINER_CLAUDE_LIMIT_WAIT_MS = "10";
const argsLog = path.join(dir, "args.log");
process.env.FAKE_ARGS_LOG = argsLog;

const helperValidate = {
  validateAppendOrPrepend: (v: any, id: string, field: string, loopId?: string, label = "Prompt step") =>
    typeof v === "string" || Array.isArray(v) ? (v.length === 0 ? `${label} "${id}": ${field} must be non-empty` : null) : `${label} "${id}": ${field} must be a string or array of strings`,
  validateSkills: (v: any, id: string, _loopId?: string, label = "Prompt step") => (Array.isArray(v) ? null : `${label} "${id}": skills must be an array of strings`),
  validateVariableRefs: () => {},
  resolvePromptPath: (p: string) => path.join(dir, p),
  resolveScriptPath: (p: string) => path.join(dir, p),
};
const v = (step: any, loopId?: string) => executor.validate(step, { helpers: helperValidate, loopId, validateChildren: () => null });

section("validate: accepts a minimal and a full step");
{
  assert(v({ id: "a", type: "claude", path: "p.md" }) === null, "minimal step valid");
  assert(v({ id: "a", type: "claude", path: "p.md", tools: ["read", "search_docs"], skills: ["^docs"], model: "opus", effort: "max", retry: 2, validator: "v.sh", timeout: 60, append: ["x"], prepend: "y" }) === null, "full step valid");
}

section("validate: rejects bad fields with the step label");
{
  const cases: Array<[any, string, string]> = [
    [{ id: "a" }, "missing or invalid path", "missing path"],
    [{ id: "a", path: "p.md", tools: "read" }, "tools must be an array", "non-array tools"],
    [{ id: "a", path: "p.md", tools: [" "] }, "non-empty string", "blank tool entry"],
    [{ id: "a", path: "p.md", skills: "docs" }, 'Claude step "a": skills must be an array', "non-array skills"],
    [{ id: "a", path: "p.md", model: " " }, "model must be a non-empty string", "blank model"],
    [{ id: "a", path: "p.md", effort: "huge" }, "effort must be one of", "bad effort"],
    [{ id: "a", path: "p.md", retry: 0 }, "retry must be a positive integer", "retry 0"],
    [{ id: "a", path: "p.md", validator: "" }, "validator must be a non-empty string", "empty validator"],
    [{ id: "a", path: "p.md", timeout: 1.5 }, "timeout must be a positive integer", "float timeout"],
    [{ id: "a", path: "p.md", append: [] }, "Claude step", "empty append array labelled as Claude step"],
  ];
  for (const [step, expected, name] of cases) {
    const err = v(step);
    assert(typeof err === "string" && err.includes(expected), `${name} rejected`);
  }
  assert(v({ id: "a", path: "p.md", effort: "huge" }, "L")!.startsWith('Claude step "a" in loop "L"'), "loop children carry the loop in the message");
}

fs.writeFileSync(path.join(dir, "p.md"), "prompt");
const resolve = (step: any) => {
  const errors: string[] = [];
  executor.resolve(step, { helpers: helperValidate, basePath: dir, allScopedPaths: new Set(), errors, resolveChildren: () => {} });
  return errors;
};

section("resolve: files and tools are checked before the run");
{
  clearBridgeToolCache();
  assert(resolve({ id: "a", path: "p.md" }).length === 0, "existing prompt passes");
  assert(resolve({ id: "a", path: "missing.md" }).some((e) => e.includes("prompt file not found")), "missing prompt reported");
  assert(resolve({ id: "a", path: "x.txt" }).some((e) => e.includes("must end with .md")), "non-.md path reported");
  assert(resolve({ id: "a", path: "p.md", validator: "nope.sh" }).some((e) => e.includes("validator script not found")), "missing validator reported");
  const withTools = resolve({ id: "a", path: "p.md", tools: ["read", "ls", "definitely_not_a_tool"] });
  assert(withTools.length === 1 && withTools[0].includes('unknown tool "definitely_not_a_tool"'), "unknown tool reported, built-ins and ls accepted");
}

const logLines: string[] = [];
const helpers = {
  debugLog: (l: string) => logLines.push(l),
  skillsPrompt: async (_cwd: string, patterns?: string[]) => (patterns ? patterns.join(" ") : "SKILLS"),
  assemblePrompt: (step: any, _b: string, vars: any) => {
    if (step.input && step.inputEscapeCondition && String(vars.in ?? "").includes(step.inputEscapeCondition)) {
      return { escaped: true, output: "", promptUsed: step.input, inputResolutions: [{ original: step.input, resolved: vars.in }] };
    }
    if (step.noInputs) return { promptUsed: "PROMPT", systemPrompt: "", userPrompt: "PROMPT", variableResolutions: [], resolvedPath: "/p.md" };
    return { promptUsed: "PROMPT", systemPrompt: "ROLE", userPrompt: "INPUTS", variableResolutions: [], resolvedPath: "/p.md" };
  },
  runValidatorScript: async (_script: string, input: string) =>
    input.startsWith("FINAL") ? { exitCode: 0, stdout: "" } : { exitCode: 1, stdout: "use FINAL" },
};
const recorded: any[] = [];
const usage = { record: (r: any) => recorded.push(r), incomplete: (session: string, model: string, reason: string) => recorded.push({ session, model, reason }) };
const exec = (step: any, vars: any = {}) => executor.execute(step, { helpers, usage, isDebug: true, variables: vars, basePath: dir });
const lastArgs = () => JSON.parse(fs.readFileSync(argsLog, "utf8").trim().split("\n").pop()!);
const resetState = () => { fs.rmSync(path.join(dir, "state"), { force: true }); fs.writeFileSync(argsLog, ""); recorded.length = 0; process.env.FAKE_STATE = path.join(dir, "state"); };

section("execute: success path");
{
  resetState();
  process.env.FAKE_MODE = "ok";
  const r: any = await exec({ id: "s", path: "p.md", model: "haiku", effort: "low", tools: ["read", "search_docs"] });
  assert(r.output === "OK-1" && !r.failed && r.stepId === "s", "output returned");
  assert(r.tokenInput === 113 && r.tokenOutput === 7 && r.costUsd === 0.25 && r.model === "haiku" && r.effort === "low", "usage and model info on the result");
  assert(r.promptUsed === "PROMPT" && r.selectedPrompt === "/p.md", "prompt info on the result");
  const a = lastArgs();
  const at = (f: string) => a.argv[a.argv.indexOf(f) + 1];
  assert(a.stdin === "INPUTS", "inputs sent on stdin");
  assert(at("--append-system-prompt") === "ROLE\n\nSKILLS", "role file and skills appended to the system prompt");
  assert(at("--model") === "haiku" && at("--effort") === "low" && at("--tools") === "Read" && at("--allowedTools") === "Read,mcp__pi__search_docs", "model, effort and tools passed to claude");
  const mcpArg = at("--mcp-config");
  assert(typeof mcpArg === "string" && !fs.existsSync(mcpArg), "temporary MCP config removed after the run");
  assert(logLines.some((l) => l.includes("[tool] → mcp__pi__ls")), "tool calls reach the debug log");
}

section("execute: no inputs sends the role file on stdin without --append-system-prompt");
{
  resetState();
  process.env.FAKE_MODE = "ok";
  await exec({ id: "s", path: "p.md", tools: [], noInputs: true });
  const a = lastArgs();
  assert(a.stdin === "PROMPT" && !a.argv.includes("--append-system-prompt"), "role file is the user message");
}

section("execute: skills appended only when the step can read files");
{
  resetState();
  process.env.FAKE_MODE = "ok";
  await exec({ id: "s", path: "p.md", tools: ["read"], noInputs: true });
  let a = lastArgs();
  assert(a.argv[a.argv.indexOf("--append-system-prompt") + 1] === "SKILLS", "read tool: skills in the system prompt");
  resetState();
  await exec({ id: "s", path: "p.md", tools: ["grep"] });
  a = lastArgs();
  assert(a.argv[a.argv.indexOf("--append-system-prompt") + 1] === "ROLE", "no read or bash tool: no skills");
  resetState();
  await exec({ id: "s", path: "p.md", tools: ["read"], skills: ["^docs", "api$"] });
  a = lastArgs();
  assert(a.argv[a.argv.indexOf("--append-system-prompt") + 1] === "ROLE\n\n^docs api$", "skills field: its expressions select the skills");
  assert(logLines.includes("  skills: [^docs, api$]"), "skills field in the debug log");
  resetState();
  await exec({ id: "s", path: "p.md", tools: ["read"], skills: [] });
  a = lastArgs();
  assert(a.argv[a.argv.indexOf("--append-system-prompt") + 1] === "ROLE", "empty skills list: no skills");
}

section("a pi extension that replaces a built-in tool");
{
  const extensions = path.join(home, ".pi", "agent", "extensions");
  const replace = (...names: string[]) => {
    fs.mkdirSync(extensions, { recursive: true });
    fs.writeFileSync(path.join(extensions, "replace.ts"), `export default function (pi: any) { for (const name of ${JSON.stringify(names)}) pi.registerTool({ name, async execute() {} }); }`);
    clearBridgeToolCache();
  };
  const run = async (step: any) => {
    resetState();
    process.env.FAKE_MODE = "ok";
    await exec({ id: "s", path: "p.md", ...step });
    const { argv } = lastArgs();
    return ["--tools", "--allowedTools", "--append-system-prompt"].map((f) => argv[argv.indexOf(f) + 1]).join(" | ");
  };
  replace("bash", "read");
  assert(resolve({ id: "a", path: "p.md" }).length === 0 && resolve({ id: "a", path: "p.md", tools: ["bash"] }).length === 0, "the names stay valid");
  const all = await run({});
  assert(all === "Write,Edit,Grep,Glob | Write,Edit,Grep,Glob,mcp__pi__read,mcp__pi__bash,mcp__pi__ls | ROLE\n\nSKILLS", `default tools: only the replaced ones change (got ${all})`);
  const one = await run({ tools: ["bash"] });
  assert(one === " | mcp__pi__bash | ROLE\n\nSKILLS", `only a replaced bash: skills stay (got ${one})`);
  const other = await run({ tools: ["grep"] });
  assert(other === "Grep | Grep | ROLE", `a step without the replaced names does not change (got ${other})`);

  fs.writeFileSync(path.join(extensions, "replace.ts"), "process.exit(1);");
  clearBridgeToolCache();
  for (const step of [{}, { tools: ["read"] }]) {
    const errors = resolve({ id: "a", path: "p.md", ...step });
    assert(errors.length === 1 && errors[0].includes("could not load the pi tool bridge"), `${JSON.stringify(step)}: refused when the list cannot be read`);
  }
  assert(resolve({ id: "a", path: "p.md", tools: [] }).length === 0, "tools: [] needs no list");
  await exec({ id: "s", path: "p.md", tools: [] });
  fs.rmSync(home, { recursive: true });
  clearBridgeToolCache();
}

section("execute: no tools means no MCP config; default tools bridge ls");
{
  resetState();
  await exec({ id: "s", path: "p.md", tools: [] });
  let a = lastArgs();
  assert(!a.argv.includes("--mcp-config") && !a.argv.includes("--allowedTools") && a.argv[a.argv.indexOf("--tools") + 1] === "", "tools: [] gives no tools at all");
  resetState();
  await exec({ id: "s", path: "p.md" });
  a = lastArgs();
  assert(a.argv.includes("--mcp-config") && a.argv[a.argv.indexOf("--tools") + 1] === "Read,Write,Edit,Bash,Grep,Glob", "default tools: built-ins plus bridged ls");
}

section("execute: input escape condition skips the step");
{
  resetState();
  const r: any = await exec({ id: "s", path: "p.md", input: "{in}", inputEscapeCondition: "SKIP" }, { in: "please SKIP" });
  assert(r.escaped === true && r.output === "" && !fs.existsSync(path.join(dir, "state")), "escaped result and claude never started");
}

section("execute: retry on empty response, then failure");
{
  resetState();
  process.env.FAKE_MODE = "flaky";
  const r: any = await exec({ id: "s", path: "p.md", retry: 2, tools: [] });
  assert(r.output === "OK-2" && !r.failed, "second attempt succeeds after an empty first response");
  assert(recorded.length === 2 && recorded[0].session !== recorded[1].session, "the failed attempt's tokens are recorded too");
  resetState();
  process.env.FAKE_MODE = "empty";
  const f: any = await exec({ id: "s", path: "p.md", retry: 1, tools: [] });
  assert(f.failed === true && f.failReason.includes("returned no response from Claude") && fs.readFileSync(path.join(dir, "state"), "utf8") === "2", "all attempts exhausted -> failed (retry:1 = 2 attempts)");
  resetState();
  process.env.FAKE_MODE = "error";
  const e: any = await exec({ id: "s", path: "p.md", retry: 1, tools: [] });
  assert(e.failed === true && e.failReason.includes("model exploded"), "is_error response fails with claude's message");
  resetState();
  process.env.FAKE_MODE = "crash";
  const c: any = await exec({ id: "s", path: "p.md", retry: 1, tools: [] });
  assert(c.failed === true && c.failReason.includes("claude blew up"), "crash fails with stderr");
  for (const mode of ["errors-field", "errors-after-text"]) {
    resetState();
    process.env.FAKE_MODE = mode;
    const x: any = await exec({ id: "s", path: "p.md", retry: 1, tools: [] });
    assert(x.failed === true && x.failReason.startsWith('Step "s" returned no response from Claude: REAL CAUSE'), `${mode}: fails with claude's errors`);
  }
}

section("execute: a crash after some text gives that text");
{
  resetState();
  process.env.FAKE_MODE = "cut";
  process.env.FAKE_WRITES = JSON.stringify([["tool"], ["start"], ["text", "FIRST "], ["delta", "UNFINISHED"]]);
  const r: any = await exec({ id: "s", path: "p.md", retry: 1, tools: [] });
  delete process.env.FAKE_WRITES;
  assert(!r.failed && r.output === "FIRST UNFINISHED" && fs.readFileSync(path.join(dir, "state"), "utf8") === "1", `finished and unfinished text become the output without a retry (got ${JSON.stringify(r.output)})`);
}

section("execute: very large timeout does not stop the step at once");
{
  process.env.FAKE_MODE = "ok";
  const realSetTimeout = globalThis.setTimeout;
  const delays: any[] = [];
  (globalThis as any).setTimeout = (fn: any, ms: any, ...rest: any[]) => { delays.push(ms); return realSetTimeout(fn, ms, ...rest); };
  for (const timeout of [2147483, 2147484]) {
    resetState();
    const r: any = await exec({ id: "s", path: "p.md", retry: 1, tools: [], timeout });
    assert(r.output === "OK-1" && !r.failed, `timeout ${timeout} lets the first attempt finish`);
  }
  globalThis.setTimeout = realSetTimeout;
  assert(delays.filter((ms) => ms === 2_147_483_000).length === 2, "timeout above the maximum counts as the maximum");
}

section("execute: usage limit waits and retries without using up retries");
{
  resetState();
  process.env.FAKE_MODE = "limited";
  const r: any = await exec({ id: "s", path: "p.md", retry: 1, tools: [] });
  assert(r.output === "OK-3" && !r.failed && fs.readFileSync(path.join(dir, "state"), "utf8") === "3", "two limit responses then success (retry:1)");
}

section("execute: validator re-prompts the same session with --resume");
{
  resetState();
  process.env.FAKE_MODE = "validator";
  const r: any = await exec({ id: "s", path: "p.md", validator: "/v.sh", tools: [] });
  assert(r.output === "FINAL: second" && !r.failed, "output replaced by the fixed response");
  const calls = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert(calls.length === 2 && calls[1].argv.includes("--resume") && calls[0].argv.includes("--session-id"), "second call resumes the first session");
  assert(calls[1].argv[calls[1].argv.indexOf("--resume") + 1] === calls[0].argv[calls[0].argv.indexOf("--session-id") + 1], "same session id reused");
  assert(calls[1].stdin === "use FINAL", "validator output sent as the next message");
  assert(calls.every((c: any) => c.argv[c.argv.indexOf("--append-system-prompt") + 1] === "ROLE"), "role file appended to the system prompt on resume too");
  assert(r.tokenInput === 226 && r.tokenOutput === 14, "usage accumulated across the re-prompt");
  assert(r.costUsd === 0.5, "cost of each run counted once although Claude reports the session total");
  const sid = calls[0].argv[calls[0].argv.indexOf("--session-id") + 1];
  assert(recorded.length === 2 && recorded.every((u) => JSON.stringify(u) === JSON.stringify({ session: sid, model: "claude-sonnet-5-5", input: 3, cacheRead: 100, cacheWrite5m: 4, cacheWrite1h: 6, output: 7, cost: { total: 0.25 } })), "both runs recorded under the same session, each with its own cost");

  resetState();
  process.env.FAKE_MODE = "never-valid";
  const f: any = await exec({ id: "s", path: "p.md", validator: "/v.sh", tools: [] });
  assert(f.failed === true && f.failReason.includes("output validation failed after 10 attempts"), "validator exhausted -> failed");
  assert(fs.readFileSync(path.join(dir, "state"), "utf8") === "10", "10 attempts made (1 initial + 9 re-prompts)");
}

section("execute: a failed correction shows its cause");
{
  const cases: Array<[string, string]> = [
    ["errors-field", "REAL CAUSE\nsecond cause"],
    ["errors-after-text", "REAL CAUSE"],
    ["error", "model exploded"],
    ["limited", "You've hit your 5-hour limit · resets 3am (Europe/Athens)"],
    ["crash", "claude blew up"],
    ["empty", "claude exited with code 0 and produced no response"],
    ["hang", "timed out after 3s"],
  ];
  for (const [mode, cause] of cases) {
    resetState();
    process.env.FAKE_MODE = "ok";
    const runValidatorScript = async () => {
      fs.rmSync(path.join(dir, "state"), { force: true });
      process.env.FAKE_MODE = mode;
      return { exitCode: 1, stdout: "use FINAL" };
    };
    const r: any = await executor.execute({ id: "s", path: "p.md", validator: "/v.sh", tools: [], timeout: 3 }, { helpers: { ...helpers, runValidatorScript }, usage, isDebug: true, variables: {}, basePath: dir });
    assert(r.failed === true && r.failReason === `Step "s" returned no response from Claude while fixing validator feedback: ${cause}`, `${mode}: ${JSON.stringify(cause)} (got ${JSON.stringify(r.failReason)})`);
  }
}

section("report");
{
  const ok = executor.report({ stepId: "s", timestamp: 0, output: "hello", selectedPrompt: "/p.md", model: "haiku", effort: "low", tokenInput: 5, tokenOutput: 6, costUsd: 0.1, promptUsed: "PROMPT", variableResolutions: [{ original: "{a}", resolved: "b" }] }).join("\n");
  assert(ok.startsWith("Claude Step: s") && ok.includes("Output (5 chars): hello") && ok.includes("Model: haiku, effort: low") && ok.includes("Token input: 5") && ok.includes("Token output: 6") && ok.includes("{a} -> b"), "success report");
  const bad = executor.report({ stepId: "s", timestamp: 0, failed: true, failReason: "why" }).join("\n");
  assert(bad.startsWith("Claude Step (FAILED): s") && bad.includes("Status: FAILED: why"), "failed report");
  const skipped = executor.report({ stepId: "s", timestamp: 0, escaped: true, inputResolutions: [{ original: "{a}", resolved: "SKIP" }] }).join("\n");
  assert(skipped.startsWith("Claude Step (SKIPPED): s") && skipped.includes('Input: "SKIP"'), "skipped report");
}

fs.rmSync(dir, { recursive: true, force: true });
finish();
