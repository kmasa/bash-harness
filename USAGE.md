# Using bash-harness

[Installation](README.md) · [日本語](USAGE.ja.md)

The Bash tool accepts raw Bash. Use `bh spawn` for parallel jobs.

## Run commands and read results

```text
printf 'one\ntwo\n'
git status --short
```

Statements run in order in one shell. A nonzero exit normally continues; use `build && test` when success is required. Pipelines and `&&` chains count as one statement.

```text
[001] /work $ printf 'one\ntwo\n'
one
two
```
- Command echoes show up to 20 characters of the first line. Normal commands and `bh wait` show only whole seconds on success (e.g. `[003] 2sec`) and omit the footer below one second. Failures show `$?=N`. Background updates show `[001] 433sec` while running and `[001] $?=0 433sec` when done. Read the PID from "$tmp/ID/pid".

- For `[001]`, `cat "$tmp/001/log"` reads combined stdout and stderr (including standalone `bh check`). The same directory contains `cmd`, `pid` and, after completion, `exit`. Inspect `cmd` before replaying with `bash "$tmp/001/cmd"`; earlier shell state is not restored.
- `echo "next step" > "$tmp/note"` sets an optional session note shown by `bh status` and in the post-purge snapshot alongside running jobs.
- `bh log 00f` shows the last five lines. `bh log 00f 'config|sequencer'` also shows up to 30 earlier matches. `bh log 00f -k REGEX` is equivalent.
- `cat "$tmp/chat/ID"` reads the original user or assistant text for `[chat:ID]` on the current branch. `bh history` lists the last 40 completed commands; `bh history git` filters by case-sensitive substring of the first command line. The index is `"$tmp/index.jsonl"`.
- `$tmp` persists across calls. Search saved output with `rg PATTERN "$tmp"/*/log`. Do not clear this directory: it holds logs and history.
- `$SCRATCH` is shared across blocks. Copy anything you want to keep into your workspace. Saved scripts, logs and scratch files are temporary and are not restored when resuming Pi.
- Use the standalone `media` tool with a `path` to view an image. Requires a model with image input.

## Background jobs and limits

```text
a=$(bh spawn npm test)
b=$(bh spawn npm run lint)
git diff --stat
bh wait "$a" "$b" && echo passed
```

`bh spawn` prints only the job ID. Use `bh spawn 'build && test'` for shell syntax. `bh wait` waits for every specified ID and returns the first failure in argument order, or zero. `bh wait all` snapshots running jobs. Esc interrupts the wait, not its targets. Automatic updates list running IDs and elapsed times. On completion, BH shows the exit status and last five log lines (up to 2,000 characters) once. Read the full log with `cat "$tmp/ID/log"`. Stop a managed process group with `kill -- -PID`. Plain `&` is native Bash, not a managed job.

A single string runs as Bash unless it names an executable. Pass untrusted data as separate arguments to `bh spawn COMMAND ARG...`, not inside the script. Start Pi with `BH_AAED_PREVIEW=0` to suppress `aaed` diffs but keep errors.

`bh wait` waits up to 300 seconds for the entire group. It returns as soon as all jobs finish. Timeout returns 124 without stopping jobs. Override with `bh wait -t 120 all`. Output does not reset the deadline.

BH stops managed jobs on session exit. For a persistent Linux service, use `setsid -f server </dev/null >server.log 2>&1` without a trailing `&`.

| Limit | Behavior |
| --- | --- |
| 60 seconds per foreground statement | On timeout or Esc, the statement continues in the background and later statements are skipped. The timer pauses during `bh wait`. Managed jobs survive `/reload`. |
| 1 MiB per statement, stdout and stderr combined | Exceeding the limit stops the block (exit 125) and keeps the first MiB. Redirect large output to a file. |
| 400,000 bytes of combined Bash output per tool call | Above this, the result gives sizes and IDs instead of output bodies. Retrieve selected lines with `sed -n '1,20p' "$tmp/ID/log"`. |
| Waiting for Bash arguments, including the first chunk | Show elapsed silence every second after 10 seconds. After 10 minutes, retry generation in the same session (up to 3 retries). Each chunk resets the timer. Manual cancellation never triggers a retry. |
| Highly repetitive tool arguments or assistant text | Every second, abort if any trailing window (1,024, 2,048, 4,096 or 8,192 characters) compresses to less than 10% of its original byte size with DEFLATE. |

In default mode, output over 200 lines or 16,000 characters (~4k estimated tokens) keeps up to 100 lines and 7,900 characters at each end, regardless of exit status. `cat`, `bh view` and `rg` bypass this preview limit. Use `cat "$tmp/ID/log"` for the original output.

`bh view` automatically expands smaller files first, up to 8,000 characters per file and 12,000 per call including headings and line numbers. Files over budget or over 1,000 lines get an index. Indexes, `-k` hits, explicit ranges and `--full` are outside this budget.
`bh view -k REGEX FILE...` shows up to 30 matches per file (`*`) with one surrounding line on either side, including in generated files. Explicit ranges and `--full` take precedence over `-k`.
With `python3` (3.8+), `.py` searches also list enclosing functions and classes with line ranges. File indexes include declaration end lines. Unparseable files retain the ordinary view.

## Inspect a project

For OpenAI Responses, BH demonstrates `aaed` and `bh view` in `$tmp/instruction`, then lists `$tmp`. Later turns reuse the transcript.
Separately, the initial `bh summary` includes Python version and PATH tool availability in Python projects and candidate file paths (up to 4,000 characters total). No file bodies are sent automatically.
Initial name extraction and reverse lookup in `bh summary` and `bh view` require at least four characters excluding directories and the final extension. Explicit paths to existing files still work regardless of length.

`bh keyword "converter structure"` finds case-insensitive substrings in declaration names (up to 30 across TS/JS, Python, Ruby, C, Go and Rust) and filenames (up to 15). A TSV shows full-text matching line counts per word for the top 12 files and 12 innermost symbols, ranked by distinct words, word rarity, then total counts. Body-only matches do not expand definitions. Inside BH, initial file hints and previously shown results are skipped.
Markdown (`.md`) gets six separate rows for `#` through `######` headings. Ranges include subsections, but only the innermost section counts each hit. Fenced code cannot start a section.
Instead of expanding definitions, keyword shows up to 48 numbered rg hits (4,000 characters total). It samples the first 100 short matches per file, favoring source files, whole identifiers and varied uses. Use rg for exhaustive searches.

```bash
bh skill
bh summary . README.md
bh sym py -g -l 'return value' src
bh sym ts 'execute|capture' .
bh sym -g 'Loading' src
bh search 'execute|capture' . -g '*.ts'
bh search rg 'TODO'
bh search sym 'execute' index.ts
bh sym js -l -d 1 'expand' bin
bh view index.ts:10-20 bash.ts:-10
bh view index.ts 10-20 35+5 -10
bh check npm test
bh gcheck
git log --oneline | bh clipout 20 100
```

- `summary` maps TypeScript and JavaScript (including TSX and JSX), Ruby, Python, C, C++ and C# sources by directory. An explicitly named file can be any type. A unique file under 10,000 bytes prints in full; larger files get an approximate definition index. Ambiguous names return a file map.
- `sym py [-g] [-l] PATTERN [PATH...]` matches function and class names using a Python regex and prints source including decorators. `-g` selects the innermost declaration around each matching line; `-l` lists names and ranges only. Requires explicit `py`; dependency traversal (`-d`) is not supported.
- `sym rb|c|go|rs [-g] [-l] PATTERN [PATH...]` matches names with a Ruby regex. Use `-g` for enclosing declarations or `-l` for a list. `view -k` also shows ranges. Ruby uses its AST for classes, modules and methods. C (`.c`, `.h`), Go and Rust use function signatures and brace matching, not a full parser; macros and complex signatures may be missed.
- `sym [all|ts|js] [-g] [-l] [-d N] PATTERN [PATH...]` searches TS and JS by default. `-d N` follows same-file dependencies to depth N (default 0; no output budget). Match declaration names by JavaScript regex and show scope, ranges and numbered source. `-g` finds enclosing functions by matching source lines; `-l` lists only. Both `sym` and `summary` use `rg --files` for directory walks.
- `view` prints numbered lines. `35+5` starts at line 35 and prints five lines; `-10` means the last ten. Unchanged full reads can be suppressed within the session. Use `FILE:1-` to force a full read.
- `search [*all|rg|sym] PATTERN [PATH...]` defaults to both modes, using ripgrep for file selection.
  - `rg`: Print all matching lines through 100. Above that, save all results and show line and file totals, the log path and, for up to 100 files, counts per file.
  - `sym`: Use a separate 10,000-byte budget for matching TS/JS definitions, direct dependencies, enclosing functions and deeper dependencies, in that order. Skip blocks that do not fit and avoid repeating lines. Dependencies stay within each file.
- `clipout` defaults to 40 lines and 200 characters per line. A negative line count selects the tail.
- `check` saves the full log, preserves exit status, and prints `success` on exit 0. On failure it prints `cat "$tmp/ID/log"` for the full log (a path outside a standalone BH statement) and the last 5 lines (first 39 characters, space-padded, followed by `|`). `gcheck` runs `git status --short`, `git diff --stat` and `git diff --check`.

## Edit a file

Use [`aaed`](aaed/README.md) with `@@1i` to create a file or fill an empty one. On a nonempty file, `@@1i` prepends text.

```bash
aaed example.py <<'EOF'
@@3,5d
@@8|sed 's/timeout = 30/timeout = 60/'
EOF
```

Use original line numbers. This deletes lines 3–5 and filters the original line 8 through `sed`. BH lists deleted lines first with their original numbers (`<blank>` for blank lines). For each deletion longer than four consecutive lines, BH shows the first and last two lines with `... N lines` between them. After `--`, BH shows the edited file with current line numbers and three lines of context on either side. For consecutive additions (`+`), BH shows the first and last lines with `... N lines` for any omitted lines between them. Run `aaed --help` for the full syntax.

A relative `aaed` range end `,+N` includes N additional lines: `@@/pattern/,+1c` replaces the match and the following line.

When a run of deletions is followed by the same number of additions, BH shows only the replacement lines, in full, marked with `*`. In the default mode, deletion (`-`), addition (`+`) and context rows are clipped or padded to 24 characters including the line number, followed by `|`. The saved log has no width limit.

BH skips the aaed preview when creating a new file. In the default mode, if a later `bh view FILE` in the same block shows the full file, BH skips matching current lines in the aaed preview but keeps deletions and the original log. Command headers repeat the working directory only when it changes within a block.

`@@2,4m8` moves lines 2–4 after line 8, `@@2,4t0` copies them to the top, and `@@2x5,6` swaps line 2 with lines 5–6.

## Context budget

`U2k A12k T10k @6k` shows estimated user text, assistant text, tool calls/results and distance to the warning. Round up to whole k. Below 1k: `@1k<`. With cutoff off, no ETA. The 30k chat warning does not trigger compaction.

- At 30/40/50/60/70/80/90k U+A+T, allow at most 15/10/8/5/4/3/1 turns respectively. `--tool-budget 15k` or `15000` shifts the starting threshold; the interval stays 10k. Parallel calls count once.
- Each crossing updates the announced cutoff without extending the countdown. On expiry, purge only through the last announced boundary, keeping the final turn even if it adds more than 10k. At 90% of the model window, emergency removal overrides grace.
- Pi's `!` and `!!` share the Bash tool's `$tmp` directory. Use `!cat "$tmp/009/log"` to share output with the model or `!!cat "$tmp/009/log"` to inspect it without sending it to the model.
- `/bh memo` opens shared notes for a saved session. `$tmp/memo` links to the `.md` next to the session JSONL. Edit it with `aaed` or your editor. In Herdr, Vim opens on the right with absolute line numbers and automatic reload when unmodified. Save to share changes. The next user input or tool completion shows `[memo]` with `-oldLine:` and `+newLine:`. The model gets a numbered snapshot on activation, resume and after purge. No system prompt changes.
- `/bh wait` asks the model to report once all currently running background jobs finish, including failures. Later jobs are excluded. `/bh wait off` or `/reload` cancels the request, not the jobs. By default only the TUI is notified.
- `/bh report N` reopens a temporary Pi overlay. Run `git diff > "$tmp/report-N" 2>&1` in the Bash tool, then end the final answer with the standalone line `#!bash report N` (no fences) to open it automatically. Names use letters, digits, `_` or `-`. Answer text is never executed. History includes the command and reference, not the redirected output. Scroll with arrows or PgUp/PgDn; close with q or Esc.
- `/bh purge` removes earlier tool calls and results from model input. Manual and automatic cutoff drop progress text attached to calls and keep the first 3 and last 5 lines of replies over 8 lines. Read originals with `cat "$tmp/chat/ID"`. Use `bh history` to find command IDs instead of an inline list.
- User messages over 200 lines or ~4k estimated tokens keep up to 100 lines at each end (~4k total) and a `cat "$tmp/chat/ID"` link in U. BH automatically includes the full text as a tool result (T) from the first request until purge. The session retains the original.
- `/bh cache` shows cached vs. total input tokens, the cached percentage and uncached input (including cache writes) for the latest response and the current branch. Skips responses without recorded input. No API call.
- On first launch, BH creates `~/.pi/agent/bash-harness.json` with default settings. Existing files are not overwritten.
- Automatic compaction and plain `/compact` keep the opening message plus the latest 5k of chat and 2k of complete tool exchanges. Read older text with `cat "$tmp/chat/ID"`.
- `/compact` with instructions still uses Pi's summary. Use `/bh compact off` to restore Pi's defaults for this session or set `"chatCompact": false` in the settings file.
- Final review is off by default. Use `/bh review on` for this session or set `"review": true` in the settings file. Review adds a model request and may trigger further tool calls and edits.
- `pi --less` adds just one line: `Done is better than perfect. Less is more.` Off by default, not saved across launches.
- `/bh afk on` disables prefetch and prompts the agent to record progress and next steps when shared memo is active. Off by default; wait times are unchanged.
- `/bh prefetch on` (TUI only, off by default) predicts your reply and continues one step after a report. AFK takes precedence. The transcript stays on the report with a running/completed indicator until you reply or use `/bh prefetch off`. Changes happen immediately in the same session and working directory. Turning it off does not cancel running work; use Esc to interrupt.
- `/bh boostthink on` adds V-model planning, success and failure cases, and checks of existing code and callers from the next request. Off by default and independent of AFK. It does not change model reasoning effort or trigger a review. Enable both for the development guidance previously bundled with AFK in 0.7.2.
- `/bh config` shows saved settings. `/bh config afk off` applies immediately and persists. Use `afk`, `prefetch`, `boostthink`, `compact`, `cutoff`, `counts` or `review` with `on` or `off`. From a shell, `bh config afk off` takes effect at startup or `/reload`. `/bh afk off` changes only the current session.
- `/bh` shows current settings. `/bh compact`, `/bh cutoff`, `/bh counts` and `/bh review` accept `on` or `off`. `/bh reset` clears session overrides without editing the settings file.
