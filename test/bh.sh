#!/bin/bash
set -euo pipefail
export PATH="$PWD/bin:$PATH"
export SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT
cd "$SCRATCH"
seq 6 > sample
printf '日本語\n' > utf8
[[ $(LC_ALL=C bh view utf8 sample) == *'1:日本語'*'6:6'* ]]
[[ $(bh summary) == *'PATH: '*'rg '*'| missing:'* ]]
[[ $(bh summary sample) != *'PATH: '* ]]
[[ $(bh view sample 1-2 4+1 -1) == $'== sample (6lines, 1-2 4+1 -1) ==\n1:1\n2:2\n4:4\n6:6' ]]
[[ $(bh) == *'bh edit [-q] [-n|--context <N:0..=5>] <FILE:file>'* ]]
for cmd in skill status summary view edit clipout search gcheck check; do
  help=$(bh "$cmd" --help)
  [[ $help == "source: bh --source $cmd"$'\n'"$cmd"* ]]
done
help=$(bh edit --help)
[[ $help == *'Stay silent on success'*'integer >= 0 (default 5)'*'existing regular file'*'delete 3..5'* ]]
for file in missing .; do
  if bh edit "$file" </dev/null 2>err; then exit 1; fi
  grep -q 'existing regular file' err
done
[[ $(bh check printf '%s' --help) == *$'\n--help' ]]
[[ $(bh view sample:2-3 sample:-1) == $'== sample (6lines, 2-3) ==\n2:2\n3:3\n== sample (6lines, -1) ==\n6:6' ]]
[[ $(printf 'abc\n' | bh clipout) == abc ]]
[[ -z $(bh edit -q sample <<< 'delete 2; insert 2, "two"') ]]
[[ $(bh edit -n 0 sample <<< 'replace 4, "four"') == $'edit: sample\n4:four' ]]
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
