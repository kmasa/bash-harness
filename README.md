# bash-harness

**One tool. Fewer turns.** Replace [Pi](https://pi.dev/)'s built-in `bash`, `edit`, and `read` tools with one enhanced `bash` tool. Run commands in parallel, reuse saved output, and write Bash without JSON escaping in Freeform mode.

[![Terra refactoring: stock Pi took 160 seconds and 12 turns, BH / JSON 62 seconds and 2 turns, and BH / Freeform 54 seconds and 2 turns.](docs/terra.svg)](#benchmarks)

Stock Pi and BH ran in separate batches. Times include retries after two stock Pi API overload errors. [All models and pass counts](#benchmarks)

[日本語](README.ja.md) · [Usage guide](USAGE.md)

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

**Example: adding a Python test with the Ruby `edit` command inside Bash**

These excerpts show the same edit, shortened from model-generated calls in the bug fix benchmark.

JSON — line breaks become `\n` and Python quotes become `\"`:

```json
{"input":"#!bash\nedit tests/test_durations.py <<'RB'\ninsert 30, %q{    def test_signed_durations(self) -> None:\n        self.assertEqual(parse_duration(\"-0h30m\"), timedelta(minutes=-30))\n        self.assertEqual(parse_duration(\"-0s\"), timedelta(0))}\nRB"}
```

Freeform — line breaks and quotes stay intact:

```bash
#!bash
edit tests/test_durations.py <<'RB'
insert 30, %q{    def test_signed_durations(self) -> None:
        self.assertEqual(parse_duration("-0h30m"), timedelta(minutes=-30))
        self.assertEqual(parse_duration("-0s"), timedelta(0))}
RB
```

## Benchmarks

- Each value is the median of five runs. Bars are relative to `stock-pi` for each task and model.
- Each model response counts as one turn, including the final answer. Parallel tool calls in the same response count as one turn.

### Task 1: Bug fix

![Median turns dropped from 5–6 with stock Pi to 3–4 with BH / JSON and 3 with BH / Freeform. Both modes were faster than stock Pi on all four models.](docs/openai-bugfix.svg)

### Task 2: Refactoring

![Freeform took 36–66% less time than stock Pi across four OpenAI models, with 2–4 turns instead of 8–12.](docs/openai-refactor.svg)

<details>
<summary>Benchmark setup and pass counts</summary>

- Two [pi-harness-eval](https://github.com/pungggi/pi-harness-eval) tasks, five runs per model, setup, and task.
- Pi 1.10.0, OpenAI Responses, medium reasoning effort.
- Stock Pi and BH ran in separate batches on December 26, 2026, with up to 24 concurrent runs each.
- Both BH modes used the same prompt and execution logic. Only the input format differed.
- Medians were calculated separately for each metric, including failed runs.
- Elapsed time includes retries. API errors do not count as turns.
- Terra encountered two overload errors on the bug fix with BH / Freeform and two on refactoring with stock Pi.
- Costs are Pi estimates, not billed amounts.
- Bug fix passes: stock Pi 19/20, BH / JSON 20/20, BH / Freeform 20/20.
- Refactoring passes: stock Pi 20/20, BH / JSON 18/20, BH / Freeform 19/20.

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

- Independently of compaction, BH removes older tool calls and results from model input while keeping chat text.
- `@N` shows the turns remaining before cutoff. Parallel calls in a single response count as one turn.
- Saved Bash output stays accessible by ID until Pi restarts.

| Total tool tokens (defaults) | Turns left | History to remove |
|---|---|---|
| 30k | `@10` | Everything up to this point |
| 60k | At most `@5` | Extend the cutoff through 60k |
| 90k | `@1` | Extend the cutoff through 90k |

The countdown never increases. If it’s already at `@3`, reaching 60k won’t reset it to `@5`.

### Reading the token counters

- `C13k/30k`: about 13k chat tokens. The 30k warning does not trigger compaction.
- `T38k/30k@8`: about 38k tool tokens. Eight turns remain before the cutoff scheduled at 30k.

[Settings and `/bh` commands](USAGE.md#context-budget)

**Before you run it:** Bash runs with Pi’s permissions without asking for confirmation. On the first prompt, BH may send a project overview and matching source files to the model without displaying them in chat.
