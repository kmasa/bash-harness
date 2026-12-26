# Using bash-harness

[Installation](README.md) · [日本語](USAGE.ja.md)

Ask Pi in plain language. The `#!` examples below show what the **model sends to the `bash` tool**, not commands to paste into a terminal. The tool accepts raw directives at the start of a line, without Markdown fences. The first `#!bash` is optional. Each subsequent `#!bash` starts a parallel block.

## Run commands and read results

```text
printf 'one\ntwo\n'
#!bash
git status --short
```

Blocks run in parallel. Statements inside a block run in order in one shell, so keep dependent steps together. A nonzero exit normally continues; use `build && test` when success is required. Pipelines and `&&` chains count as one statement.

```text
#!bash [001]
[003] /work $ printf 'one\ntwo\n'
one
two
[003] exit=0 elapsed=0.01sec lines=2
```

- **Block `[001]`**: run `001` in a later Bash block to replay the whole script from the current directory. Inspect it first with `cat "$(command -v 001)"`. Replaying repeats side effects.
- **Statement `[003]`**: `#!read [003] 2` returns `two` without executing anything. Omit the line number for all lines or use `1-2` for an inclusive range. `#!read` accepts output IDs, not filenames.
- Bash can read combined stdout and stderr from `"$OUTPUT/003"`. `"$OUTPUT/index.jsonl"` indexes completed statements. `#!history` lists the last 40 matches; `#!history git` filters by case-sensitive substring of the first command line.
- `$SCRATCH` is shared across blocks. Copy anything you want to keep into your workspace. Saved scripts, logs and scratch files are temporary and are not restored when resuming Pi.
- `#!image path/to/plot.png` sends an image after the Bash blocks finish. This requires a model with image input.

## Background jobs and limits

```text
#!bash 300sec
bh check npm test &
```

End the last statement with `&`. Use `#!jobs` to list jobs, then `#!wait [002]` with the **returned statement ID**, not the PID. User prompts and tool results (including `#!wait`) show only new numbered lines, even on completion. Esc cancels only the wait. Use the displayed `kill -- -PID` to stop the job.

| Limit | Behavior |
| --- | --- |
| 60 seconds per foreground statement | Override with `#!bash 300sec`. On timeout or Esc, the running statement continues in the background and later statements in that block are skipped. Background jobs (including `&`) have no statement timeout and survive `/reload`. |
| 1 MiB per statement, stdout and stderr combined | Exceeding the limit stops the block (exit 125) and keeps the first MiB. Redirect large output to a file. |
| 400,000 bytes of combined Bash output per tool call | Above this, the result gives sizes and IDs instead of output bodies. Retrieve selected lines with `#!read`. |
| No harness argument data for 10 seconds | Abort generation. No limit on total generation time. |
| Highly repetitive harness arguments | Every 10 seconds, abort if the last 2,048 characters compress to less than 10% of their original byte size with DEFLATE. |

## Inspect a project

On the first prompt of a new session, Pi can attach `bh summary` results for source names in the prompt and the working directory. These are hidden in chat but sent to the model (up to 20,000 characters, three-second timeout per summary).

```bash
bh skill
bh summary . README.md
bh search -20 'execute|capture' . -g '*.ts'
bh view index.ts:10-20 bash.ts:-10
bh view index.ts 10-20 35+5 -10
bh check npm test
bh gcheck
git log --oneline | bh clipout 20 100
```

- `summary` maps Ruby, Python, C, C++ and C# sources by directory. An explicitly named file can be any type. A unique file under 10,000 bytes prints in full; larger files get an approximate definition index. Ambiguous names return a file map.
- `view` prints numbered lines. `35+5` starts at line 35 and prints five lines; `-10` means the last ten. Unchanged full reads can be suppressed within the session. Use `FILE:1-` to force a full read.
- `search` uses ripgrep. Both `search` and `clipout` default to 40 lines and 200 characters per line. A negative line count for `clipout` selects the tail.
- `check` saves the full log, preserves exit status, and shows the last 15 lines plus up to five error/fail/panic matches on failure. `gcheck` runs `git status --short`, `git diff --stat` and `git diff --check`.

## Edit a file

Use a Bash heredoc for a new file. For a patch, read the numbered source first, then pass Ruby to `edit` (also available as `bh edit`). Only run trusted input.

```bash
edit example.py <<'RB'
delete 3..5
insert 3, <<'PY'
import pathlib
import sys
PY
insert 8, 'timeout = 60'
RB
```

All numbers refer to the **original**, one-based lines. Deletion includes both endpoints. Insertion goes before the indicated line; an insertion inside a deleted range moves to its start. A failed DSL evaluation or validation leaves the target unchanged, not other commands in the block. The default preview shows five context lines; use `-n N` to change this or `-q` for quiet success.

## Context budget

`C13k/30k T38k/30k@8` shows estimates, not a model context limit.

- `C` counts user and assistant text, excluding thinking, images and tools. Crossing 30k triggers a warning, not compaction. Pi controls when automatic compaction runs.
- `T` counts all tool calls and results. Set the threshold with `pi --tool-budget 15k` or `15000` (default 30,000). At the threshold, older tools are scheduled for removal from model input after ten model turns. At twice or three times the threshold, the cutoff advances and the remaining delay drops to at most five or one turn respectively. `@8` means eight turns left. Parallel calls count as one turn.
- `/bh purge` removes all earlier tool calls and results from model input. Chat and saved output IDs remain available.
- On first launch, BH creates `~/.pi/agent/bash-harness.json` with default settings. Existing files are not overwritten.
- Automatic compaction and plain `/compact` keep the opening message plus the latest 5k of chat and 2k of complete tool exchanges. Read older text with `#!read [chat:ID]`.
- `/compact` with instructions still uses Pi's summary. Use `/bh compact off` to restore Pi's defaults for this session or set `"chatCompact": false` in the settings file.
- Final review is off by default. Use `/bh review on` for this session or set `"review": true` in the settings file. Review adds a model request and may trigger further tool calls and edits.
- `/bh` shows current settings. `/bh compact`, `/bh cutoff`, `/bh counts` and `/bh review` accept `on` or `off`. `/bh reset` clears session overrides without editing the settings file.
