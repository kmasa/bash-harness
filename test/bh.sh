#!/bin/bash
set -euo pipefail
export PATH="$PWD/bin:$PATH"
export SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT
cd "$SCRATCH"
seq 6 > sample
[[ $(bh view sample 1-2 4+1 -1) == $'== sample (6lines, 1-2 4+1 -1) ==\n1:1\n2:2\n4:4\n6:6' ]]
bh edit -q sample <<< 'delete 2; insert 2, "two"'
[[ $(bh search -1 'two|3' sample) == $'2:two\n... 1 lines omitted' ]]
[[ $(printf 'a\nあいうえ\n' | bh clipout -1 3) == $'... 1 lines omitted\nあい…' ]]
bh check bash -c 'seq 40; echo error >&2; exit 7' > summary && exit 1 || [[ $? == 7 ]]
grep -q error summary
[[ $(wc -l < "$(awk '/^log: / { print $2 }' summary)") == 41 ]]
git init -q
git add sample
bh gcheck
echo 'trailing ' >> sample
if bh gcheck > /dev/null; then exit 1; fi
