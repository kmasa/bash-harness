# Compare stock Pi and the current bash-harness checkout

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
