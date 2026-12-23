# pipeliner-claude

Executor plugin for the pipeliner extension. Adds the `claude` step type, which runs a prompt through the Claude Code CLI (`claude -p`), and lets loops summarise through Claude (`"summary": { "type": "claude", ... }`). The step reference (fields, tool mapping, bridge, logging, report) is documented in the pipeliner README, section "Claude Step (plugin)", and the summary fields in its subsection "Loop summaries with Claude"; the plugin mechanism itself is documented in its section "Executor Plugins".

## Install

Lives in `~/.pi/extensions/pipeliner-claude/`. Pipeliner autoloads every `pipeliner-*` directory from `~/.pi/extensions` and `{project-root}/.pi/extensions` on each `/pipe` run; no registration needed. To override it for one project, put a `pipeliner-claude` directory (or any directory exporting `type: "claude"`) in that project's `.pi/extensions`.

Requirements: `claude` CLI on `PATH`; a Node.js with `module.registerHooks` and native `.ts` execution (tested with Node 26.10, Claude Code 2.1.300).

## Files

```
index.ts          the executor: validate / resolve / execute / report / summary hooks (+ no-op default export for pi)
summary.ts        loop summary hooks: validateSummaryConfig and summarize (claude without tools, reply resumes the session)
args.ts           builds the claude argv
tools.ts          maps step "tools" to Claude built-ins and bridged pi tools
stream.ts         parses claude's stream-json output
usage.ts          token counts of every model request of a run, recorded through the pipeliner's ctx.usage
run.ts            spawns claude, streams events to the debug log, enforces the timeout
bridge.ts         lists bridge tools, writes the temporary MCP config
bridge/           stdio MCP server that exposes pi extension tools to Claude
  server.ts       entry point (--list prints the available tool names)
  registry.ts     loads pi extensions with a shim pi object, runs tools with ctx = { cwd }
  shim.ts         the shim pi object and tool context
  discover.ts     finds pi extensions (skips pipeliner and pipeliner-*)
  builtin-tools.ts  tools Claude lacks (ls)
  mcp.ts          minimal JSON-RPC / MCP handler
  register.mjs    module hooks: .js -> .ts specifiers, pi SDK lookup
tests/            *.test.ts, fake-claude.mjs (stand-in for the claude binary)
run-tests.sh      runs all tests
```

## Token usage

Counts come from the request events of `--include-partial-messages`, so a run killed by the timeout keeps its counts. Tokens that Claude's own run total (`model_usage_since_last_result`) has beyond those events are added as one more request. `LONG_PROMPTS` in `usage.ts` lists the models that cost more above a prompt length (Claude Haiku 5.5: 100000 tokens).

## Tests

```bash
cd ~/.pi/extensions/pipeliner-claude && bash run-tests.sh
```

## Environment variables

- `PIPELINER_CLAUDE_BIN` — path of the `claude` binary (default `claude`)
- `PIPELINER_CLAUDE_RETRY_WAIT_MS` — wait between attempts (default `10000`)
- `PIPELINER_CLAUDE_LIMIT_WAIT_MS` — wait before retrying a step that hit the usage limit; such attempts do not count toward `retry` (default `1800000`)
- `PIPELINER_PI_SDK` — directory of the pi SDK package, if it cannot be found from `PATH`
