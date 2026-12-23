# pipeliner-claude

Executor plugin for the [pipeliner](https://github.com/matrixlord/pi-pipeliner) extension. Adds the `claude` step type, which runs a prompt through the Claude Code CLI (`claude -p`), and lets loops summarise through Claude (`"summary": { "type": "claude", ... }`). The step reference (fields, tool mapping, bridge, logging, report) is documented in the pipeliner README, section "Claude Step (plugin)", and the summary fields in its subsection "Loop summaries with Claude"; the plugin mechanism itself is documented in its section "Executor Plugins".

## Install

```bash
pi install npm:pi-pipeliner
pi install npm:pi-pipeliner-claude
```

Or put it in `~/.pi/extensions/pipeliner-claude/`. Pipeliner autoloads every `pi-pipeliner-*` package installed with `pi install` and every `pipeliner-*` directory from `~/.pi/extensions` and `{project-root}/.pi/extensions` on each `/pipe` run; no registration needed. To override it for one project, put a `pipeliner-claude` directory (or any directory exporting `type: "claude"`) in that project's `.pi/extensions`.

Requirements: `claude` CLI on `PATH`; a Node.js with `module.registerHooks` and native `.ts` execution (tested with Node 26.10, Claude Code 2.1.300).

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
