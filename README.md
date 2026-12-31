# bash-harness

**2 tools. Fewer turns.** Replace [Pi](https://pi.dev/)'s built-in coding tools with `bash` for commands and file edits and `media` for viewing local images. Run commands in parallel, reuse saved output, and write Bash without JSON escaping in Freeform mode.

[![Terra refactoring, median turns: stock Pi 12, BH / JSON 3, BH / Freeform 3.](docs/terra.svg)](#benchmarks)

118 of 120 runs passed across stock Pi and bash-harness. [Results by model](#benchmarks)

[日本語](README.ja.md) · [Usage guide](USAGE.md) · [AFK review and DeepSWE](#afk-mode)

## Install

```sh
pi install npm:bash-harness
```

- **Linux** (x64 / arm64) and **macOS** (Intel / Apple silicon): Bash, `curl`, `tar`, and `sha256sum` (`shasum` on macOS).
- **Windows** (x64): install [Git for Windows](https://gitforwindows.org/) in its default location. Pi runs Git Bash directly. No WSL required.
- **Ruby 4.0.10:** downloaded and SHA-256 verified during installation. Windows uses the built-in `curl.exe` and `tar.exe`.
- Allow install scripts. `bh summary` and `bh search` use `rg`.

## How it works

**BH / JSON — combine multiple operations in one tool call**

- Read several files in one call, then edit and run tests in the next.
- Run independent operations in parallel, such as checking a diff and running tests.
- Revisit specific lines of saved output by ID without rerunning the command.

**BH / Freeform — write Bash directly instead of encoding it as a JSON string**

- OpenAI Responses custom tools let the model use literal line breaks and quotes.
- Only the input format changes. Batching, parallel execution, and saved output work the same way.

**Press Esc to stop waiting without stopping the work.** The running foreground statement moves to the background, and BH skips the remaining statements in that block. During `bh wait`, Esc cancels only the wait. You can work on something else, then use the ID from the automatic background update in `bh wait 002` to resume waiting. [Checking and stopping jobs](USAGE.md#background-jobs-and-limits)

**Example: adding a Python test with [`aaed`](aaed/README.md) inside Bash**

These examples show the same patch in both input formats.

JSON — line breaks become `\n` and Python quotes become `\"`:

```json
{"input":"aaed tests/test_durations.py <<'EOF'\n@@30i\n    def test_signed_durations(self) -> None:\n        self.assertEqual(parse_duration(\"-0h30m\"), timedelta(minutes=-30))\n        self.assertEqual(parse_duration(\"-0s\"), timedelta(0))\nEOF"}
```

Freeform — line breaks and quotes stay intact:

```bash
aaed tests/test_durations.py <<'EOF'
@@30i
    def test_signed_durations(self) -> None:
        self.assertEqual(parse_duration("-0h30m"), timedelta(minutes=-30))
        self.assertEqual(parse_duration("-0s"), timedelta(0))
EOF
```

## AFK mode

Use `/bh afk on` when you step away. The agent is encouraged to try alternatives within existing permissions. `bh wait` defaults to 300 seconds instead of 20. AFK does not request another review or a completion keyword. Off by default. [Settings and behavior](USAGE.md#context-budget)

### DeepSWE: 6 more passes, no passes lost

On [102 scored tasks](bench/hlb/results/0.5.5/hf-deep-055-fix/review.csv), we graded the patch at first DONE and the final patch from the **same AFK run**. This was not an independent AFK-off comparison.

| BH 0.5.5 · Qwen4-35B-A3B-FP8 (high) | First DONE | After review |
|---|---:|---:|
| Passed | 51/102 | **57/102** |
| Pass rate | 50.00% | **55.88% (+5.88 pp)** |

**1st of 29 by cost-adjusted score (94.02)** in our unofficial DeepSWE comparison. BH ranked 9th by pass rate and 2nd by cost.

We weighted normalized pass rate at 70% and cost efficiency at 30%, using [Harness Leaderboard v0.1.24](https://huggingface.co/spaces/harness-hub/harness-leaderboard) prices. We compared [one local run per task](bench/hlb/results/0.5.5/hf-deep-055-fix/results.csv) with three runs each for 28 harnesses (excluding `rlm`) on the same 102 tasks. Recalculate with `python3 bench/hlb/board.py 055-fix`.

<details>
<summary>What changed and what review cost</summary>

| Newly passing task | New requirement tests passed at first DONE | Final |
|---|---:|---:|
| anko-default-function-arguments | 1/2 | 2/2 |
| arktype-json-schema-refs-dependencies | 23/25 | 25/25 |
| bandit-incremental-cache-control | 87/88 | 88/88 |
| dynamodb-toolbox-lazy-recursive-schemas | 15/37 | 37/37 |
| ink-grid-box-layout | 24/25 | 25/25 |
| pebble-durability-wait-apis | 13/59 | 59/59 |

In Pebble, a failed sync could leave callers waiting forever. The agent reproduced the hang, propagated the error to waiters and ran race tests. In DynamoDB Toolbox, it fixed stack overflows on recursive schemas and corrected the types.

Review changed 98 of 102 patches. Partial scores rose on 7 tasks, stayed flat on 90 and fell on 5. Review added a median of 2 min 8 s. Based on patch timestamps and session usage, we estimate $3.655 through first DONE and $1.134 afterward (23.7% of total cost, or **$0.189 per additional pass**). These estimates use local pricing, not leaderboard prices.

</details>

## Benchmarks

BH versions: 0.7.4 for all four models.

- Each value is the median of five runs. Bars are relative to `stock-pi` for each task and model.
- Each model response counts as one turn, including the final answer. Parallel tool calls in the same response count as one turn.

### Task 1: Bug fix

![Bug fix: time, turns and estimated cost](docs/openai-bugfix.svg)

### Task 2: Refactoring

![Refactoring: time, turns and estimated cost](docs/openai-refactor.svg)

<details>
<summary>Benchmark setup and pass counts</summary>

- Two [pi-harness-eval](https://github.com/pungggi/pi-harness-eval) tasks, five runs per model, setup, and task.
- Pi 1.10.0, OpenAI Responses, medium reasoning effort.
- AFK disabled, up to 24 concurrent runs. Batches (stock Pi / BH): Luna: 20261231-111853 / 20261231-111853; Terra: 20261231-111853 / 20261231-111853; Sol: 20261231-111853 / 20261231-111853; Astra: 20261231-111853 / 20261231-111853
- Both BH modes used the same prompt and execution logic. Only the input format differed.
- Medians were calculated separately for each metric, including failed runs.
- Elapsed time includes retry delays within a scored run. API errors do not count as turns.
- API interruptions: reran only the 1 ungraded attempts under the same settings. Only replacements were counted; graded failures were not rerun. Luna / BH JSON / bug fix / #1
- Costs are Pi estimates, not billed amounts.
- Bug fix: stock Pi 19/20, BH / JSON 20/20, BH / Freeform 20/20; Refactoring: stock Pi 20/20, BH / JSON 20/20, BH / Freeform 19/20

</details>

### Check the numbers or run your own comparison

From a Git checkout, rebuild the charts' medians from [all 120 runs](benchmark/published.csv) with Python 3.11+. No API key or Docker needed.

```sh
./benchmark/run.sh published
```

To run Task 2 once per setup with your own model, start Docker and export `EVAL_API_KEY`, `EVAL_BASE_URL` and `EVAL_MODEL` for a Chat Completions endpoint. **Uses paid API calls.**

```sh
./benchmark/run.sh
```

- The last line is the absolute path to the HTML report. Open it in a browser.
- Live runs compare stock Pi with the current BH / JSON checkout, not the three-way Freeform benchmark. [Options and resume behavior](benchmark/README.md)

## Compaction

### Automatic compaction and `/compact`

- Pi decides when to compact. BH replaces the summary step without calling an LLM.
- **Chat:** keep the opening message in full, plus up to 5k tokens of recent messages.
- **Older messages:** keep the speaker and a link to the original text, including progress updates.
- **Tools:** keep up to 2k tokens of recent tool calls and results. Parallel calls and their results stay together.
- **Exception:** `/compact` with instructions still uses Pi’s default summary.
- **Session override:** `/bh compact off` restores Pi’s default for both automatic and manual compaction.

### Automatic tool history cutoff

- Independently of compaction, BH removes older tool calls and results from model input while keeping user text.
- Automatic and manual cutoff drop progress text attached to tool calls. Replies over 8 lines keep the first 3 and last 5. Read originals with `cat "$bh/chat/ID"`; use `bh history` to find command IDs.
- `U2k A12k T10k @6k`: estimated user text, assistant text, tools and tokens until warning. `@1k<` means under 1k. The 30k chat warning does not trigger compaction.
- At 30k U+A+T by default, the countdown starts at `@15t`. Every additional 10k updates the announced range without extending the countdown. Parallel calls count once.
- Only the last announced range is purged, except at 90% of the model window, when BH purges immediately. Saved Bash output remains readable by ID until Pi restarts.
- `/bh memo` opens the shared `$bh/memo` file. By default, BH reloads its latest contents after each tool purge. `/bh memo off` disables this carryover for the session without deleting the file. Use `/bh memo on` to restore it, or `/bh config memo on|off` to save the preference.

[Settings and `/bh` commands](USAGE.md#context-budget)

**Before you run it:** Bash runs with Pi’s permissions without asking for confirmation. On the first prompt, BH may send a project overview and matching source files to the model without displaying them in chat.
