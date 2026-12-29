#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
repo=pi-harness-eval
mkdir -p out
if [[ ${1:-} == check ]]; then
  exec ruby check.rb
fi
if [[ ${1:-} == published ]]; then
  exec python3 report.py published.csv
fi
git submodule update --init -- "$repo"
runner=(python3 "$repo/eval_runner.py" --results out/results.csv)
report() {
  "${runner[@]}" --summary-only | tee out/report.md
  python3 report.py out/results.csv
}
case "${1:-}" in
  report) report; exit ;;
  --dry-run|--report-setups) ;;
  *) : "${EVAL_API_KEY:?Set EVAL_API_KEY}" "${EVAL_BASE_URL:?Set EVAL_BASE_URL}" "${EVAL_MODEL:?Set EVAL_MODEL}" ;;
esac
if [[ ${1:-} != --dry-run ]]; then
  # Give both setups the same system tools. Avoid downloading Ruby on every pass.
  { cat "$repo/Dockerfile"; echo
    echo 'RUN apt-get update && apt-get install -y --no-install-recommends ruby ripgrep && rm -rf /var/lib/apt/lists/*'
  } | docker build -q -t bh-eval-runner -f - "$repo" >&2
fi
setups=$(mktemp -d "$PWD/out/setups.XXXXXX")
trap 'rm -rf "$setups"' EXIT
cp -R "$repo/setups/stock-pi" "$setups/"
bh=$setups/bash-harness
ext=$bh/extensions/bash-harness
mkdir -p "$ext" "$bh/hooks"
cp -R ../{bin,oppi,prompts,*.ts,run-ruby,package.json,package-lock.json} "$ext/"
install -Dm644 ../aaed/aaed.rb "$ext/aaed/aaed.rb"
cp setup.sh "$bh/hooks/"
args=(--image bh-eval-runner --setups-dir "$setups" --tasks-dir "$repo/tasks" --tasks task_02_refactor --passes 1)
case "${1:-}" in
  --report-setups) "${runner[@]}" "${args[@]}" "$@" | tee out/setups.md ;;
  --dry-run) "${runner[@]}" "${args[@]}" "$@" ;;
  *) "${runner[@]}" "${args[@]}" "$@"; report ;;
esac
