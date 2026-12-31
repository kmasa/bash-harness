# bash-harness

A [Pi](https://pi.dev/) extension for inspecting code, making changes, and running tests with fewer round trips. Keep working in one Pi session and refer back to earlier logs and decisions.

[![Astra median estimated cost: $1.59 with BH vs. $6.10 with stock Pi. All six runs passed all 76 tests.](docs/rapid3-astra.svg)](#rapid3)

**With Astra, both BH and stock Pi passed all three runs on cattrs. BH’s median estimated cost was $4.51 lower (73.9%).**

Already using Pi on Linux? With [Docker and the other prerequisites](benchmark/README.md#rapid3) in place, run these commands to compare. No extra Pi configuration or extension installation needed.

```sh
git clone https://github.com/kmasa/bash-harness.git
cd bash-harness
./benchmark.sh
```

Example run with ./benchmark.sh -n 3

![alt text](docs/image.png)

The script uses your saved Pi model, thinking level, and credentials to run two trials in parallel on the same task: one with the extension and one without. It asks before using your model quota. Compare tests passed, elapsed time, tokens, and estimated cost when pricing is available.

[![Difference in median estimated cost (BH minus stock Pi): Astra −$4.5056, Sol −$0.3069, Terra +$0.2788 (both harnesses passed 3/3 for each model), Luna +$0.0166 (both 0/3).](docs/rapid3-models.svg)](#rapid3)

**For cost savings, we recommend GPT-6.2 Sol or above.** Bars to the left (−) mean BH cost less than stock Pi; bars to the right (+) mean it cost more. On this cattrs task, BH raised median estimated cost to 4.8 times that of stock Pi with Terra and 2.1 times with Luna, without increasing the number of successful runs.

[日本語](README.ja.md) · [Usage guide](USAGE.md) · [Astra results and data](#rapid3) · [Four-model comparison](#benchmarks)

## Install

```sh
pi install npm:bash-harness
```

Ask Pi to work as usual. Instead of its standard file tools, Pi uses Bash to inspect files, edit code, and run tests. It can still view local images.

**Before you run it:** Bash runs with Pi’s permissions without asking for confirmation on each command. On the first prompt, Pi may send relevant file information to the model without displaying it in chat.

<details>
<summary>Supported platforms and requirements</summary>

- **Linux** (x64 / arm64) and **macOS** (Intel / Apple silicon): Bash, `curl`, `tar`, and `sha256sum` (`shasum` on macOS).
- **Windows** (x64): install [Git for Windows](https://gitforwindows.org/) in its default location. Pi runs Git Bash directly. No WSL required.
- **Ruby 4.0.10:** downloaded and SHA-256 verified during installation. Windows uses the built-in `curl.exe` and `tar.exe`.
- Allow install scripts. `bh summary` and `bh search` use `rg`.

</details>

## How bash-harness reduces costs

### Bash sessions

Instead of making a separate tool call for each command, Pi can run several lines of Bash in one call. For example, to find a function in both the source and the tests:

```bash
name=parse_duration
for dir in src tests; do
  rg -n "$name" "$dir"
done
```

Within a call, commands run from top to bottom in the same shell. The model can use variables and `for` loops just as it learned them from shell scripts. The goal is to spend less reasoning on clever one-liners and make fewer round trips between commands.

<details>
<summary>Continuing a long task in one Pi session</summary>

“Check the log from the test that just failed and fix the cause.” You don’t need to paste the log back into chat. Each Bash command gets an ID such as `003`. Pi can search the saved output with `bh log 003 -k 'error'` without rerunning the test.

- **Ask for something else while tests run.** Press `Esc` during a Bash command to let it finish in the background. Pi skips the remaining statements in that block and notifies you when the job finishes. [Check or stop jobs](USAGE.md#background-jobs-and-limits)
- **Keep decisions in view.** Open `/bh memo` to share decisions and outstanding work with Pi. When older tool output drops out of the model’s context, Pi gets the memo again. Logs remain accessible by ID until you quit Pi.
- **Trace earlier decisions after compaction.** Automatic compaction and `/compact` without arguments keep the opening request, recent conversation, and references to the original messages in between. Use `/bh compact off` to restore Pi’s standard summaries. [Settings and commands](USAGE.md#context-budget)

</details>

### Freeform

Ask Pi to add a test for negative durations. The model needs to send code with quotes and line breaks to Bash. In JSON, it has to escape those characters inside a string. With Freeform, it can write the command just as you would paste it into a terminal.

Freeform is available on supported OpenAI Responses models. With JSON, Pi can still batch commands and revisit saved logs. [Compare time and cost across four models](#json-vs-freeform)

<details>
<summary>Code example: adding the same Python test with JSON and Freeform</summary>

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

</details>

### aaed

[`aaed`](aaed/README.md) is a small editing language inspired by `sed` and `ed`. It lets the model use familiar line numbers and regular expressions to specify just the changes instead of rewriting the whole file.

Suppose you ask Pi to document a setting in `config.py` and change the timeout to 30 seconds. Pi can check line numbers with `bh view` and make both changes in one call:

```bash
aaed config.py <<'EOF'
@@1i
# Network settings
@@/^TIMEOUT = /c
TIMEOUT = 30
EOF
```

Unlike `ed`, `aaed` matches both line numbers and patterns against the **original file** for each call. Inserting a line at the top doesn’t shift later addresses.

Here’s the preview Pi gets back. `+` marks an insertion and `*` a replacement. Adding the comment at the top moved `TIMEOUT` from line 3 to line 4.

```text
+1 # Network settings   |
 2 HOST = "localhost"   |
 3 PORT = 8080          |
*4 TIMEOUT = 30
 5 RETRIES = 3          |
```

The preview shows the replacement in full with up to three lines of context on either side. Lines ending in `|` (context, additions, and deletions) show up to 24 characters including the line number. Pi can check what changed and where without reading the whole file again.

## Benchmarks

### JSON vs Freeform

**JSON vs Freeform: two ways to send the same Bash commands.** On both tasks, Freeform had a lower median estimated cost than JSON on Terra, Sol and Astra. JSON cost less on Luna. JSON passed 40 of 40 runs and Freeform passed 39 of 40.

BH versions: 0.7.5 for all four models.

- Charts show BH / JSON and BH / Freeform medians over five runs each. Compare bar lengths within the same task, model and metric.
- The [full CSV](benchmark/published.csv) also includes stock Pi. BH cost more than stock Pi in three of eight bug fix comparisons and less in all eight refactoring comparisons. Overall, 119 of 120 runs passed.
- Each model response counts as one turn, including the final answer. Parallel tool calls in the same response count as one turn.

#### Task 1: Bug fix

![Bug fix: time, turns and estimated cost](docs/openai-bugfix.svg)

#### Task 2: Refactoring

![Refactoring: time, turns and estimated cost](docs/openai-refactor.svg)

<details>
<summary>Benchmark setup and pass counts</summary>

- Two [pi-harness-eval](https://github.com/pungggi/pi-harness-eval) tasks, five runs per model, setup, and task.
- Pi 1.10.0, OpenAI Responses, medium reasoning effort.
- Both BH modes used the same prompt and execution logic. Only the input format differed.
- Medians were calculated separately for each metric, including failed runs.
- Elapsed time includes retry delays within a scored run. API errors do not count as turns.
- AFK disabled, up to 24 concurrent runs. Batch for all four models (stock Pi and BH): 20270101-022253.
- The runner stopped while 24 trials were in progress. We graded their completed worktrees without rerunning them and estimated their durations from the PID file and final event timestamps.
- API interruptions: reran only the 1 ungraded attempts under the same settings. Only replacements were counted; graded failures were not rerun. Luna / BH JSON / refactoring / #2
- Costs are Pi estimates, not billed amounts.
- Bug fix: stock Pi 20/20, BH / JSON 20/20, BH / Freeform 20/20; Refactoring: stock Pi 20/20, BH / JSON 20/20, BH / Freeform 19/20

</details>

#### Check the published numbers

With Python 3.11+, recalculate the medians and pass counts from [all 120 runs](benchmark/published.csv). No API key or Docker required. Open the HTML path printed on the last line in your browser.

```sh
./benchmark/run.sh published
```

### Rapid3

We ran the same cattrs task three times per model with stock Pi and three times with BH 0.7.5 (`e6e0b6ff`). All runs used medium reasoning and a 1,200-second limit. Median estimated costs include failed runs.

- **Astra and Sol** passed every run with both harnesses. BH cost less on both models.
- **Terra** also passed every run with both harnesses, but BH cost about 4.8 times as much as stock Pi.
- **Luna** cost about 2.1 times as much with BH and passed fewer tests on average: 36.3 of 76 versus 40 with stock Pi. Neither harness solved the task, so these costs do not represent completed solutions.

[All 24 runs (CSV)](benchmark/rapid3-models.csv) · [Chart source](benchmark/rapid3-models.py)

#### Astra breakdown

**Implementing partial recovery in cattrs with Astra.** The task was to recover valid parts of a data structure when other parts fail conversion.

| Harness | Run 1 | Run 2 | Run 3 | Passed all 76 tests |
|---|---:|---:|---:|---:|
| **bash-harness 0.7.5** | $1.48 | $1.59 | $2.84 | **3/3** |
| Stock Pi | $6.24 | $6.10 | $4.94 | 3/3 |

- Local evaluation on one DeepSWE Lite task, `cattrs-partial-structuring-recovery`, with GPT-6.3 Astra medium. Three runs per harness, not an official ranking or a suite-wide average.
- We ran 69 new tests and 7 regression tests against the working tree at completion. All six runs finished within the 1,200-second limit.
- Costs are estimates. The percentage uses medians before rounding to cents.

[All six runs (CSV)](benchmark/rapid3-astra.csv) · [Chart source](benchmark/rapid3-astra.py) (`python3 benchmark/rapid3-astra.py`)

The benchmark uses your Pi default model, thinking level and credentials. Run from the repository root on Linux with Docker:

```sh
./benchmark.sh           # One run per side in parallel (-n 1 -j 2); asks before using quota
./benchmark.sh -j 1      # Alternate Vanilla Pi and BH sequentially
./benchmark.sh -n 3      # Compare medians over three runs per side
./benchmark.sh --check   # Local Rapid3 proxy check; no login or model calls
./benchmark.sh --rapid3  # 1,200s limit, three runs per side, CSV and charts
```

Both sides use pinned Pi without other extensions. BH comes from Git HEAD. Credentials stay on the host. For `--rapid3`, sign in to OpenAI via Pi's `/login` with access to Astra. No separate API key is needed.

[Requirements, cost calculation and resuming a run](benchmark/README.md#rapid3)
