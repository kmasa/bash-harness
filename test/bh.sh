#!/bin/bash
set -euo pipefail
export PATH="$PWD/bin:$PATH"
export SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT
cd "$SCRATCH"
(
  export PI_CODING_AGENT_DIR="$SCRATCH/agent"
  bh config afk off >/dev/null
  bh config compact on >/dev/null
  [[ $(bh config) == *'"afk": false'*'"chatCompact": true'* ]]
  if bh config afk typo 2>/dev/null; then exit 1; fi
)
seq 6 > sample
printf '日本語\n' > utf8
[[ $(LC_ALL=C bh view utf8 sample) == *'1:日本語'*'6:6'* ]]
[[ $(bh summary) == *'PATH: '*'rg '*'| missing:'* ]]
[[ $(bh summary) == *"$PWD"$'$ git status -sb\nfatal: not a git repository'* ]]
(
  git init -q repo
  cd repo
  touch untracked
  [[ $(bh summary) == *"$PWD"$'$ git status -sb\n## '*'?? untracked'* ]]
)
(
  mkdir no-rg
  for tool in bash dirname ruby; do ln -s "$(command -v "$tool")" "no-rg/$tool"; done
  harness=$(command -v bh)
  export PATH="$PWD/no-rg"
  for cmd in "summary ." "search foo"; do
    if out=$("$harness" $cmd 2>&1); then exit 1; fi
    [[ $out == "bh: rg not found (install ripgrep)" ]]
  done
)
[[ $(bh summary sample) != *'PATH: '* ]]
[[ $(bh view sample 1-2 4+1 -1) == $'== sample (6lines, 1-2 4+1 -1) ==\n1:1\n2:2\n4:4\n6:6' ]]
for cmd in skill status summary sym view clipout search gcheck check; do
  help=$(bh "$cmd" --help)
  [[ $help == "source: bh --source $cmd"$'\n'"$cmd"* ]]
done
bh check printf '%s' --help > summary 2>&1
[[ $(cat summary) == success && $(cat check-*.log) == --help ]]
[[ $(bh view sample:2-3 sample:-1) == $'== sample (6lines, 2-3) ==\n2:2\n3:3\n== sample (6lines, -1) ==\n6:6' ]]
[[ $(printf 'abc\n' | bh clipout) == abc ]]
[[ $(bh search '2|3' sample) == $'2:2\n3:3' ]]
bh search rg missing sample && exit 1 || [[ $? == 1 ]]
seq 100 > hundred
[[ $(bh search rg . hundred) == "$(rg -n . hundred)" ]]
echo 101 >> hundred
out=$(bh search rg . hundred)
[[ $out == 'rg: 101 matching lines in 1 file'*$'\n101 hundred' ]]
diff -u <(rg -n . hundred) "$(awk '/^log: / { print $2 }' <<< "$out")"
mkdir many
for n in {1..101}; do echo hit > "many/$n"; done
out=$(bh search rg hit many)
[[ $out == 'rg: 101 matching lines in 101 files'* && $(wc -l <<< "$out") == 2 ]]
[[ $(wc -l < "$(awk '/^log: / { print $2 }' <<< "$out")") == 101 ]]
[[ $(printf 'a\nあいうえ\n' | bh clipout -1 3) == $'... 1 lines omitted\nあい…' ]]
bh check seq 40 > summary 2>&1
[[ $(cat summary) == success ]]
diff -u <(seq 40) <(cat "$(grep -l '^40$' check-*.log)")
long=error-0123456789012345678901234567890123456789
bh check bash -c 'seq 40; echo "$1" >&2; exit 7' _ "$long" > summary && exit 1 || [[ $? == 7 ]]
diff -u <(printf '%-39.39s|\n' 37 38 39 40 "$long") <(tail -n +2 summary)
diff -u <(seq 40; echo "$long") "$(awk '/^log: / { print $2 }' summary)"
git init -q
printf 'hidden.ts\n' > .ignore
printf 'ignored.tsx\n' > .gitignore
printf 'const hidden = 1;\n' > hidden.ts
printf 'const ignored = 2;\n' > ignored.tsx
printf 'export type State = { value: string };\n' > state.ts
printf '%s\n' 'function Panel() {' '  const [query, search] = signal("");' \
  '  const run = () => {' '    return <span>検索中</span>;' '  };' '  return run();' '}' > panel.tsx
printf '//%010000d\n' 0 >> panel.tsx
map=$(BH_SUMMARY_WORDS=panel bh summary .)
[[ $map == *'2files'*'panel.tsx'*'state.ts'* ]]
[[ $(bh summary panel.tsx) == *'index)'*'1:function Panel'*'3:const run'* ]]
out=$(bh sym '^(run|search|hidden|ignored|State)$')
[[ $out == *'Panel (1-7) > query, search (2-2)'*'2:  const'*'3:  const run'*'5:  };'*'1:export type State'* ]]
[[ $out != *hidden* && $out != *ignored* && $out != *'6:'* ]]
[[ $(bh sym ts -g '検索中') == *'Panel (1-7) > run (3-5)'*'4:    return'* ]]
[[ $(bh sym all -l hidden hidden.ts) == *'hidden (1-1)'* ]]
[[ $(bh sym ts 'Panel|run' panel.tsx | grep -c '^4:') == 1 ]]
if bh sym rb Panel 2>err; then exit 1; fi
grep -q 'not implemented' err
printf '%s\n' 'const answer = 42;' 'function helper() { return answer; }' \
  'function entry() { return helper(); }' 'function caller() { return entry(); }' > app.mjs
[[ $(bh summary .) == *app.mjs* ]]
[[ $(bh sym js -d 1 entry app.mjs) == *'helper (2-2) [d1]'*'entry (3-3)'* ]]
[[ $(bh sym ts entry app.mjs) == '' ]]
out=$(bh search entry . -g '*.mjs')
[[ $out == *'app.mjs:3:function entry'*'entry (3-3) [def]'*'helper (2-2) [d1]'*'caller (4-4) [context]'*'answer (1-1) [d2]'* ]]
[[ $(bh search sym '検索中' panel.tsx) == '== panel.tsx'*'run (3-5) [context]'* ]]
[[ $(bh search rg '検索中' panel.tsx) == '4:    return <span>検索中</span>;' ]]
printf 'const huge = "%s";\nconst small = 1;\n' "$(printf 'あ%.0s' {1..4000})" > budget.js
out=$(bh search sym 'huge|small' budget.js)
[[ $out == *'small (2-2)'* && $out != *huge* && $(wc -c <<< "$out") -le 10000 ]]
printf 'function needle() { return 1; }\n' > large.cjs
printf '// needle %s\n' {1..100} >> large.cjs
out=$(bh search all needle large.cjs)
[[ $out == 'rg: 101 matching lines in 1 file'*'needle (1-1) [def]'* && $out != *'// needle'* ]]
git add sample
bh gcheck
echo 'trailing ' >> sample
if bh gcheck > /dev/null; then exit 1; fi
