#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
rev=0b9fabbb63b9104d678fe965e1632f2dd9eaa2ea
task=claude-code-by-agents-recursive-delegation
if [[ ${1:-} == rapid3 ]]; then task=cattrs-partial-structuring-recovery; fi
mkdir -p cache/deepswe
archive=$(mktemp cache/deepswe/download.XXXXXX)
trap 'rm -f "$archive"' EXIT
curl -fsSL "https://codeload.github.com/datacurve-ai/deep-swe/tar.gz/$rev" -o "$archive"
echo "2c3178146ae5d5e4dce988691e90e79c608fcc9d2ea0c9f20ac96e137f73b94b  $archive" | sha256sum -c -
if [[ ${1:-} == lite ]]; then
  jq -r --arg root "deep-swe-$rev/tasks/" '.tasks["deep-swe"][] | $root + .' cache/official/subset.json |
    tar xzf "$archive" -C cache/deepswe --strip-components=2 -T -
else
  tar xzf "$archive" -C cache/deepswe --strip-components=2 "deep-swe-$rev/tasks/$task"
fi
