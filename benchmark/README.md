# Compare stock Pi and the current bash-harness checkout

## Your Pi model

By default (`-n 1 -j 2`), Vanilla Pi and BH run in parallel. Each side starts
its next trial as soon as its own grading finishes. Use `-j 1` to alternate
sequentially, for example when sharing a rate limit. `--sample` accepts both flags.
Run `./benchmark.sh` for one trial per side or `./benchmark.sh -n 3` for three.
Both use the cattrs task and the same 1200-second cutoff as Rapid3. Confirm the
displayed model before spending quota. Each invocation starts fresh and saves
`comparison.csv` under `benchmark/out/<commit>/personal-*/`. Compare tests
passed out of 76, elapsed seconds, assistant turns, total tokens and, when
priced by Pi, estimated USD. These are per-metric medians, not billing records.
`Cached input` counts input tokens read from the provider's cache, not requests.

Run `./benchmark.sh --sample` for an accelerated preview with illustrative data.
No Docker, login or model calls are needed. During a real run the terminal
updates every second. Calls, tokens and estimated cost reflect completed
model responses. Tests appear after grading. Redirected output shows updates
on state changes and new responses instead of redrawing the line.

The pinned Pi SDK uses your saved default provider/model, per-model or default
thinking level and host authentication (including `models.json` providers).
It does not inherit an active session, CLI overrides or other extensions.
The host handles model requests; the agent and tools run inside Docker with
no provider credentials. Providers that require extensions aren't supported.
`--check` tests the Rapid3 path below, not your personal provider.

## Rapid3

Run `./benchmark.sh --rapid3` at the repository root to test the **committed Git HEAD**.
The task and grader are unchanged. The historical proxy dropped `session-id`;
use the corrected 0.7.6 results, not the historical comparison. Rapid3 uses
Envoy to preserve session IDs. It starts
three trials each of BH (Freeform, AFK) and stock Pi on one cattrs task.
The published comparison reused stock Pi runs; a fresh checkout measures all six.

- Linux x86-64 with local Docker, Git, curl, Bash, Node.js 24+, npm,
  `/usr/bin/rg`, Python 3.11+ and `requests`. Allow at least 8 GiB for Docker.
  Use a clean checkout. The script runs `npm ci --include=dev` if Pi or Ruby is missing.
- `--check` and `--rapid3` also require `uv`. Setup extracts Envoy 1.36.13
  from a digest-pinned Docker image and installs the Python dependencies with `uv`.
- `./benchmark.sh --check` verifies that BH and stock Pi each send a request
  with `session-id` and `prompt_cache_key` to Envoy. HTTP 400 is expected:
  the proxy stops there. No login, API key, model call or grading is needed.
- For live Rapid3 runs, log in to OpenAI using Pi (`/login`). You need access to
  GPT-6.3 Astra. The host uses Pi OAuth, never an API key fallback. Confirm
  before spending quota. Trials run sequentially, medium effort, 1200s each.
  A blocked trial may retry once. The task runs on an internal Docker network.
- Results are private under `benchmark/out/<commit>/rapid3-envoy-1200s/`. Rerun the command
  at the same commit to fill missing trials, or `./benchmark.sh --report`
  to regenerate the CSV and both SVGs without inference. A STOP file or
  interrupted trial requires inspection; the script will not overwrite it.
  Do not publish raw logs, local credentials, or `lab/{cache,work,data}`.
- Pi 1.10.0 is pinned in the npm lockfile. The DeepSWE task archive
  is pinned by commit and SHA-256. Each trial grades the worktree at completion
  or cutoff, including uncommitted files, separately from the committed patch.
  This is a local evaluation, not a leaderboard submission.
- Estimated USD per million tokens: ordinary input $8, cached input $0.40,
  cache writes $10, output $40. Compare the medians of the three trials.
  Quota consumption and billed amounts can differ. Model outputs vary.
  `python3 benchmark/rapid3-astra.py` only redraws the published figures from CSV.

## Bug fix and refactoring

For an offline check of the README charts, run `./benchmark/run.sh published`
from a Git checkout with Python 3.11+. This reads `published.csv` and prints
the path to `out/published.html`. No network, Docker or API key required.

For an independent terminal check with Ruby and its `csv` library, run
`./benchmark/run.sh check`. It checks all 120 run IDs and prints median
seconds, median turns and pass counts, including failed runs in the medians.

## Run a new comparison

Requires Git, Bash, Python 3.11+ and Docker. Run from the repository root.
The script initializes the pinned [pi-harness-eval](https://github.com/pungggi/pi-harness-eval)
submodule. Both setups use the upstream image plus Debian Ruby and ripgrep.

```sh
./benchmark/run.sh --dry-run       # plan only, no Docker or key
./benchmark/run.sh --report-setups # inspect initial requests, no model calls
```

For a paid run, set `EVAL_API_KEY`, `EVAL_BASE_URL` and `EVAL_MODEL` for your
OpenAI-compatible endpoint (Chat Completions). Use a fresh `benchmark/out/`
for each model, revision or configuration: the runner resumes by setup, task
and pass number, not by model or source revision.

```sh
./benchmark/run.sh                 # refactoring, one pass per setup
./benchmark/run.sh --tasks task_01_bugfix,task_02_refactor --passes 5
./benchmark/run.sh report          # rebuild Markdown and HTML without API calls
```

The final line gives the absolute path to `benchmark/out/report.html`.
HTML shows medians and individual runs; upstream `report.md` shows averages.
`results.csv` holds the run data. The upstream CSV does not include turn counts.
Live runs compare two setups, not the README's three OpenAI Responses setups.
