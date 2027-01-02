#!/usr/bin/env bash
set -euo pipefail
umask 077
export PYTHONDONTWRITEBYTECODE=1 BH_AAED_PREVIEW=1
usage() { echo 'Usage: ./benchmark.sh [[--sample] [-n COUNT] [-j 1|2] | --rapid3 | --check | --report]' >&2; exit 2; }
mode=personal
n=1
j=2
case "$#:${1:-}" in
  1:--rapid3) mode=live ;;
  1:--check) mode=offline ;;
  1:--report) mode=report ;;
  *)
    while (($#)); do
      case "$1" in
        --sample) mode=sample ;;
        -n) [[ ${2:-} =~ ^[1-9][0-9]*$ ]] || usage; n=$2; shift ;;
        -j) [[ ${2:-} =~ ^[12]$ ]] || usage; j=$2; shift ;;
        *) usage ;;
      esac
      shift
    done ;;
esac
cd "$(dirname "$0")"
if [[ $mode == report || $mode == sample ]]; then exec python3 lab/benchmark.py "$mode" "$n" "$j"; fi
if [[ $mode == live ]]; then
  echo "Rapid3: GPT-6.3 Astra medium, Pi OAuth, 3 runs each: BH (Git HEAD) and Stock Pi."
  echo "1200s per run. Uses paid quota. A blocked trial may retry once."
  read -rp 'Run missing trials? [y/N] ' answer
  [[ $answer == y || $answer == Y ]] || exit 1
fi
test -x /usr/bin/rg || { echo 'Install ripgrep in /usr/bin.' >&2; exit 1; }
python3 -c 'import requests, tomllib'
docker info >/dev/null
if [[ ! -x node_modules/.bin/pi || ! -x runtime/bin/ruby ]]; then npm ci --include=dev; fi
node -e 'if(require("./node_modules/@earendil-works/pi-coding-agent/package.json").version!=="1.10.0") throw Error("Run npm ci --include=dev")'
task=lab/cache/deepswe/cattrs-partial-structuring-recovery
[[ -f $task/task.toml ]] || bash lab/fetch-pair.sh rapid3
image=$(python3 -c 'import sys,tomllib; print(tomllib.load(open(sys.argv[1],"rb"))["environment"]["docker_image"])' "$task/task.toml")
docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
docker network inspect bh-lite-internal >/dev/null 2>&1 || docker network create --internal bh-lite-internal
export BH_RAPID_GATEWAY=$(docker network inspect bh-lite-internal -f '{{if .Internal}}{{(index .IPAM.Config 0).Gateway}}{{end}}')
test -n "$BH_RAPID_GATEWAY" || { echo 'Expected an internal Docker network.' >&2; exit 1; }
if [[ $mode == personal ]]; then exec node lab/personal.mjs "$n" "$j"; fi
bash lab/proxy/envoy/setup.sh
exec python3 lab/benchmark.py "$mode"
