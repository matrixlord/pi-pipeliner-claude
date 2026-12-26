# Pipeliner Claude

Adds the `claude` step to [Pipeliner](https://github.com/matrixlord/pi-pipeliner), the pi extension that runs multi-step LLM workflows. It runs a prompt file through the Claude Code CLI instead of pi, with the tools you choose, including the tools of your pi extensions. Loops can also use Claude to write their summary.

## Install

Install [Pipeliner](https://github.com/matrixlord/pi-pipeliner) first, then this extension:

```bash
pi install npm:pi-pipeliner-claude
```

Or from GitHub:

```bash
git clone https://github.com/matrixlord/pi-pipeliner-claude ~/.pi/agent/extensions/pipeliner-claude
```

To install it for one project only, run `pi install -l npm:pi-pipeliner-claude` in the project, or clone it to `.pi/extensions/pipeliner-claude` there.

You also need:
- a pi that runs on Node.js, for example installed with npm or Homebrew. The standalone program from pi's GitHub releases is not supported
- the `claude` command (Claude Code CLI), installed and signed in
- a Node.js that runs `.ts` files directly and has `module.registerHooks`. Tested with Node.js 26.10 and Claude Code 2.1.300

## Quick start

Write the prompt file `.pi/prompts/review.md`, save this as `.pi/pipelines/review.json`, and run `/pipe review <what to review>`:

```json
[
    {
        "id": "review",
        "type": "claude",
        "path": "review.md",
        "model": "sonnet",
        "effort": "high",
        "tools": ["read", "grep", "find", "ls"],
        "append": ["{user:prompt}"]
    }
]
```

## How to

### Use the tools of your pi extensions

Add their names to `tools`:

```json
{ "id": "docs", "type": "claude", "path": "docs.md", "tools": ["read", "search_docs"] }
```

### Summarize a loop with Claude

Set the `summary` of a [loop](https://github.com/matrixlord/pi-pipeliner#loop-summary):

```json
"summary": { "type": "claude", "model": "haiku", "effort": "low" }
```

## Reference

### Fields

| Field | Required | Description |
|-------|----------|-------------|
| `path` | yes | Prompt file, as in a [prompt step](https://github.com/matrixlord/pi-pipeliner#prompt-step) |
| `append`, `prepend` | no | Text added after or before the prompt file, as in a prompt step |
| `model` | no | `opus`, `sonnet`, `haiku` or a full model id, without the provider in front. Default: Claude Code's default |
| `effort` | no | `low`, `medium`, `high`, `xhigh` or `max`. Default: Claude Code's default |
| `tools` | no | The only tools Claude may use. Default: `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`. Empty list: no tools |
| `skills` | no | The only pi skills Claude is told about, as in a prompt step. Needs Pipeliner 0.1.3 or later. Default: all |
| `retry` | no | Extra attempts when Claude returns an error or gives no answer, 10 seconds apart. At least `1`, default `3` |
| `validator` | no | Script that checks the answer, up to 10 times, as in a prompt step |
| `timeout` | no | Seconds before an attempt is stopped. If Claude does not end within 5 more seconds, it is killed. Each correction for the validator gets the same time again. Default `7200`. Values above `2147483`, about 25 days, count as `2147483` |

Every step also accepts the [fields for every step](https://github.com/matrixlord/pi-pipeliner#fields-for-every-step): `async`, `persistOnFailure`, `input` and `inputEscapeCondition`.

- The step's output is Claude's final answer
- If Claude is stopped by the timeout or crashes, the text it wrote after its last tool call becomes the output. Without such text, the attempt counts as failed
- The pipeline stops when all attempts fail, when the validator rejects 10 answers, or when Claude fails while correcting a rejected answer. This also applies inside a loop
- When you [stop the pipeline](https://github.com/matrixlord/pi-pipeliner#stop-a-pipeline) (Pipeliner 0.1.5 or later), Claude ends. A pi extension tool that is running and does not support stopping finishes first
- `/pipe --debug` logs Claude's tool calls. With Pipeliner 0.1.4 or later, the `.jsonl` file also has the full tool results, Claude's messages and summaries of its thinking
- When Claude's usage limit is reached, the step waits 30 minutes and tries again. This does not count toward `retry`. While Claude is correcting a rejected answer, it does not wait: the step fails
- The final report shows the model, effort, tokens and cost of a step that succeeded outside a loop. Failed attempts are not in these numbers, only in the token usage per model. A step that was stopped by its timeout or crashed shows 0

### Tools

- `tools` takes `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` and the names of tools that your pi extensions register
- When a pi extension replaces `read`, `write`, `edit`, `bash`, `grep` or `find` by registering a tool with that name, Claude gets this version instead of its own
- Claude uses these tools without asking you for permission. By default it can run commands and change files. To prevent that, set `tools` without `bash`, `write` and `edit`, as in the [quick start](#quick-start)
- An unknown tool is an error before the run. So is a failure to list the tools of your extensions, except for a step with an empty `tools`
- Claude cannot use your other MCP servers or slash commands in these steps
- With `read` or `bash`, Claude also gets the list of your pi skills, or of those that `skills` matches
- pi extension tools are found where pi finds extensions: in the project's `.pi/extensions` and the `extensions` of pi's agent folder, normally `~/.pi/agent` (single files, folders with an `index.ts` or `index.js`, or with a `package.json` that names the files in `pi.extensions`), and in `extensions` in pi's settings. Unlike in pi, also in `~/.pi/extensions` (single files or folders with an index file) and as `.mjs` files
- They are also found in packages installed with `pi install`, for all projects or for one. When you run pi in your home folder, its project packages and project settings count only if the trust is saved (`/trust`) or `defaultProjectTrust` is `always`
- Extensions that you disabled in pi are left out, and so are Pipeliner and its plugins (`pipeliner-*`, `pi-pipeliner-*`). Extensions from `pi -e` are not found
- When several extensions register the same name, the one that pi uses counts. Those that pi does not load itself, for example from `~/.pi/extensions`, come last
- Extensions are loaded with pi's own loader. One that fails to load is left out: its new tools are reported as unknown, and instead of a tool that it replaces Claude gets its own, without a message
- An extension may print with `console.log` or `process.stdout.write`. A program that it starts must not print to the inherited stdout (`stdio: "inherit"`), or the step can fail
- Tools that an extension registers inside an event handler, for example `session_start`, are not found. The same goes for tools registered after a call to `pi.events`
- After you add or replace a tool, or change your packages, run `/reload`
- Only the tools of a pi extension work. Its event hooks do not apply to Claude, for example one that blocks commands. The exception is `session_shutdown`: it runs when Claude stops the tools, for the extensions whose tools Claude called. Claude Code can cut it off after about half a second
- As in pi, `ls` returns at most 500 entries or 50KB and tells Claude when entries are missing. Claude can change the number of entries with `limit`
- As in pi, arguments go through the tool's `prepareArguments`, are converted to its `parameters` (`"5"` to `5`) and are refused with an error when they do not match. If the pi package is not found, they are not converted or checked, extensions from installed packages, settings and a `package.json` are not found, and those that plain Node.js cannot load are left out: set `PIPELINER_PI_SDK`
- Claude sees the PNG, JPEG, GIF and WebP images that a tool returns. When the tool reports an error, Claude gets only the text
- A tool gets the working folder and the project trust from pi; in your home folder, only a saved trust or `defaultProjectTrust` `always` counts. `ctx.mode` is `print`, `ctx.hasUI` is `false` and `ctx.signal` aborts only when you stop the pipeline. The model, the thinking level, the session id and the session file are empty. Reading anything else, for example the messages of the pi session, fails with an error. Commands run through pi and questions or messages to the user do nothing and return no result, so a tool that needs the result can fail

### Loop summary

| Field | Description |
|-------|-------------|
| `model`, `effort` | As in a `claude` step |
| `path`, `validator`, `wordLimit` | As in every [loop summary](https://github.com/matrixlord/pi-pipeliner#loop-summary) |

A summary does not wait for the usage limit: after 3 failures the loop continues with the previous summary. Each attempt is stopped after 7200 seconds. An attempt that is stopped or crashes counts as failed, even when Claude already wrote text.

### Environment variables

| Variable | Description |
|----------|-------------|
| `PIPELINER_CLAUDE_BIN` | Path of the `claude` command. Default `claude` |
| `PIPELINER_CLAUDE_RETRY_WAIT_MS` | Wait between attempts, in milliseconds. Default `10000` |
| `PIPELINER_CLAUDE_LIMIT_WAIT_MS` | Wait after the usage limit is reached, in milliseconds. Default `1800000` |
| `PIPELINER_PI_SDK` | Folder of the pi package. Default: the pi that runs the pipeline, or else the `pi` in `PATH` |

## Run the tests

The tests run in a git clone, not from the npm install. In the clone:

```bash
bash run-tests.sh
```
