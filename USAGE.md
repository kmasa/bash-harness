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
- Command echoes show up to 20 characters of the first line. Normal commands and `bh wait` show only whole seconds on success (e.g. `[003] 2sec`) and omit the footer below one second. Failures show `$?=N`. Background updates show `[001] 433sec` while running and `[001] $?=0 433sec` when done. Read the PID from "$bh/ID/pid".

- For `[001]`, `cat "$bh/001/log"` reads combined stdout and stderr (including standalone `bh check`). The same directory contains `cmd`, `pid` and, after completion, `exit`. Inspect `cmd` before replaying with `bash "$bh/001/cmd"`; earlier shell state is not restored.
- `echo "next step" > "$bh/note"` sets an optional session note shown by `bh status` and in the post-purge snapshot alongside running jobs.
- `cat "$bh/chat/ID"` reads the original user or assistant text for `[chat:ID]` on the current branch. `bh history` lists the last 40 completed commands; `bh history git` filters by case-sensitive substring of the first command line. The index is `"$bh/index.jsonl"`.
- `$SCRATCH` is shared across blocks. Copy anything you want to keep into your workspace. Saved scripts, logs and scratch files are temporary and are not restored when resuming Pi.
- Use the standalone `media` tool with a `path` to view an image. Requires a model with image input.

## Background jobs and limits

```text
a=$(bh spawn npm test)
b=$(bh spawn npm run lint)
tail "$bh/$a/log"
bh wait "$a" "$b" && echo passed
```

`bh spawn` prints only the job ID. Use `bh spawn bash -c 'build && test'` for shell syntax. `bh wait` waits for every specified ID and returns the first failure in argument order, or zero. `bh wait all` snapshots running jobs. Esc interrupts the wait, not its targets. New output appears in numbered background updates. Stop a managed process group with `kill -- -PID`. Plain `&` is native Bash, not a managed job.

`bh wait` has a single 20-second deadline for the whole group. On timeout it returns 124 without stopping jobs. Check the logs for hangs or bugs before extending the wait with `bh wait -t 120 "$a" "$b"` or `bh wait -t 120 all`. Output does not reset the deadline.

BH stops managed jobs on session exit. For a persistent Linux service, use `setsid -f server </dev/null >server.log 2>&1` without a trailing `&`.

| Limit | Behavior |
| --- | --- |
| 3 seconds per foreground statement | On timeout or Esc, the statement continues in the background and later statements are skipped. The timer pauses during `bh wait`. Managed jobs survive `/reload`. |
| 1 MiB per statement, stdout and stderr combined | Exceeding the limit stops the block (exit 125) and keeps the first MiB. Redirect large output to a file. |
| 400,000 bytes of combined Bash output per tool call | Above this, the result gives sizes and IDs instead of output bodies. Retrieve selected lines with `sed -n '1,20p' "$bh/ID/log"`. |
| No harness argument data for 10 seconds | Abort generation. No limit on total generation time. |
| Highly repetitive tool arguments or assistant text | Every second, abort if any trailing window (1,024, 2,048, 4,096 or 8,192 characters) compresses to less than 10% of its original byte size with DEFLATE. |

In default mode, output over 200 lines or 16,000 characters (~4k estimated tokens) keeps up to 100 lines and 7,900 characters at each end, regardless of exit status. `cat`, `bh view` and `rg` bypass this preview limit. Use `cat "$bh/ID/log"` for the original output.

## Inspect a project

On the first prompt of a new session, Pi sends the short `bh quick` guide and `bh summary` for source names in the prompt and the working directory to the model (up to 20,000 characters total).

```bash
bh skill
bh summary . README.md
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
- `sym [*all|ts|rb|py|js|c] [-g] [-l] [-d N] PATTERN [PATH...]` currently supports TS and JS. `-d N` follows same-file dependencies to depth N (default 0; no output budget). Match declaration names by JavaScript regex and show scope, ranges and numbered source. `-g` finds enclosing functions by matching source lines; `-l` lists only. Both `sym` and `summary` use `rg --files` for directory walks.
- `view` prints numbered lines. `35+5` starts at line 35 and prints five lines; `-10` means the last ten. Unchanged full reads can be suppressed within the session. Use `FILE:1-` to force a full read.
- `search [*all|rg|sym] PATTERN [PATH...]` defaults to both modes, using ripgrep for file selection.
  - `rg`: Print all matching lines through 100. Above that, save all results and show line and file totals, the log path and, for up to 100 files, counts per file.
  - `sym`: Use a separate 10,000-byte budget for matching TS/JS definitions, direct dependencies, enclosing functions and deeper dependencies, in that order. Skip blocks that do not fit and avoid repeating lines. Dependencies stay within each file.
- `clipout` defaults to 40 lines and 200 characters per line. A negative line count selects the tail.
- `check` saves the full log, preserves exit status, and prints `success` on exit 0. On failure it prints `cat "$bh/ID/log"` for the full log (a path outside a standalone BH statement) and the last 5 lines (first 39 characters, space-padded, followed by `|`). `gcheck` runs `git status --short`, `git diff --stat` and `git diff --check`.

## Edit a file

Use [`aaed`](aaed/README.md) with `@@1i` to create a file or fill an empty one. On a nonempty file, `@@1i` prepends text.

```bash
aaed example.py <<'EOF'
@@3,5d
@@8|sed 's/timeout = 30/timeout = 60/'
EOF
```

Use original line numbers. This deletes lines 3–5 and filters the original line 8 through `sed`. BH lists deleted lines first with their original numbers (`<blank>` for blank lines). For each deletion longer than four consecutive lines, BH shows the first and last two lines with `... N lines` between them. After `--`, BH shows the edited file with current line numbers and three lines of context on either side. For consecutive additions (`+`), BH shows the first and last lines with `... N lines` for any omitted lines between them. Run `aaed --help` for the full syntax.

When a run of deletions is followed by the same number of additions, BH shows only the replacement lines, in full, marked with `*`. In the default mode, deletion (`-`), addition (`+`) and context rows are clipped or padded to 24 characters including the line number, followed by `|`. The saved log has no width limit.

BH skips the aaed preview when creating a new file. In the default mode, if a later `bh view FILE` in the same block shows the full file, BH skips matching current lines in the aaed preview but keeps deletions and the original log. Command headers repeat the working directory only when it changes within a block.

`@@2,4m8` moves lines 2–4 after line 8, `@@2,4t0` copies them to the top, and `@@2x5,6` swaps line 2 with lines 5–6.

## Context budget

`U2k A12k T10k @6k` shows estimated user text, assistant text, tool calls/results and distance to the warning. Round up to whole k. Below 1k: `@1k<`. With cutoff off, no ETA. The 30k chat warning does not trigger compaction.

- At 30/40/50/60/70/80/90k U+A+T, allow at most 15/10/8/5/4/3/1 turns respectively. `--tool-budget 15k` or `15000` shifts the starting threshold; the interval stays 10k. Parallel calls count once.
- Each crossing updates the announced cutoff without extending the countdown. On expiry, purge only through the last announced boundary, keeping the final turn even if it adds more than 10k. At 90% of the model window, emergency removal overrides grace.
- Pi's `!` and `!!` share the Bash tool's `$bh` directory. Use `!cat "$bh/009/log"` to share output with the model or `!!cat "$bh/009/log"` to inspect it without sending it to the model.
- `/bh memo` opens shared notes for a saved session. `$bh/memo` links to the `.md` next to the session JSONL. Edit it with `aaed` or your editor. In Herdr, Vim opens on the right with absolute line numbers and automatic reload when unmodified. Save to share changes. The next user input or tool completion shows `[memo]` with `-oldLine:` and `+newLine:`. The model gets a numbered snapshot on activation, resume and after purge. No system prompt changes.
- `/bh report N` reopens a temporary Pi overlay. Run `git diff > "$bh/report-N" 2>&1` in the Bash tool, then end the final answer with the standalone line `#!bash report N` (no fences) to open it automatically. Names use letters, digits, `_` or `-`. Answer text is never executed. History includes the command and reference, not the redirected output. Scroll with arrows or PgUp/PgDn; close with q or Esc.
- `/bh purge` removes earlier tool calls and results from model input. Manual and automatic cutoff drop progress text attached to calls and keep the first 3 and last 5 lines of replies over 8 lines. Read originals with `cat "$bh/chat/ID"`. Use `bh history` to find command IDs instead of an inline list.
- User messages over 200 lines or ~4k estimated tokens keep up to 100 lines at each end (~4k total) and a `cat "$bh/chat/ID"` link in U. BH automatically includes the full text as a tool result (T) from the first request until purge. The session retains the original.
- On first launch, BH creates `~/.pi/agent/bash-harness.json` with default settings. Existing files are not overwritten.
- Automatic compaction and plain `/compact` keep the opening message plus the latest 5k of chat and 2k of complete tool exchanges. Read older text with `cat "$bh/chat/ID"`.
- `/compact` with instructions still uses Pi's summary. Use `/bh compact off` to restore Pi's defaults for this session or set `"chatCompact": false` in the settings file.
- Final review is off by default. Use `/bh review on` for this session or set `"review": true` in the settings file. Review adds a model request and may trigger further tool calls and edits.
- `/bh afk on` or `"afk": true` marks subsequent Bash results with `[afk]` (off by default). For requests with marked results, the agent tries alternatives within existing permissions and replies with `AFK_TASK_DONE` alone only after completing and verifying the work. BH also accepts the keyword on its own first or last line. Even if it is still missing after three reminders, BH requests a tool-free review of the original requirements for missing behavior and counterexamples, especially gaps in the agent’s own tests. Passing tests alone do not establish completeness. BH restores tools to investigate suspected gaps and fix issues before a second `AFK_TASK_DONE` confirms completion. Chats without Bash are unaffected. Use `/bh afk off` to disable.
- `/bh config` shows saved settings. `/bh config afk off` applies immediately and persists. Use `afk`, `compact`, `cutoff`, `counts` or `review` with `on` or `off`. From a shell, `bh config afk off` takes effect at startup or `/reload`. `/bh afk off` changes only the current session.
- `/bh` shows current settings. `/bh compact`, `/bh cutoff`, `/bh counts` and `/bh review` accept `on` or `off`. `/bh reset` clears session overrides without editing the settings file.
