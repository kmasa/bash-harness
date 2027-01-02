#!/bin/bash
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
file=$dir/source
test "$("$@" --version)" = "aaed 0.0.1"
"$@" --help > "$dir/help"
grep -Fq 'm move, t copy, x swap, | filter' "$dir/help"
grep -Fxq "aaed file.py <<'EOF'" "$dir/help"
grep -Fxq '@dataclass' "$dir/help"
grep -Fxq 'EOF' "$dir/help"

for bad in '@@1d' '@@2i' '@@1c' '@@1a'; do
  if printf '@@1i\nfirst\n%s\n' "$bad" | "$@" "$file" 2>"$dir/error"; then
    exit 1
  fi
  test ! -e "$file"
done
for state in missing empty; do
  if [[ $state == empty ]]; then : > "$file"; fi
  "$@" "$file" >"$dir/out" 2>"$dir/err" <<'EOF'
@@1i
@dataclass(frozen=True)
class Item:
    price = "$5"
EOF
  test ! -s "$dir/out" && test ! -s "$dir/err" || exit 1
  printf '@dataclass(frozen=True)\nclass Item:\n    price = "$5"\n' | diff -u - "$file"
done

seq 6 > "$file"
printf '@@/^2$/,+1c\npair\n@@5,+0d\n' | "$@" "$file"
printf '1\npair\n4\n6\n' | diff -u - "$file"
for bad in '@@3,+2d' '@@+1d' '@@1,+d'; do
  if printf '%s\n' "$bad" | "$@" "$file" 2>"$dir/error"; then exit 1; fi
  printf '1\npair\n4\n6\n' | diff -u - "$file"
done
seq 4 > "$file"
for bare in '3d' '2,$c' '4i' '$a'; do
  if printf '1,2c\ntext\n@@3i\nmore\n%s\n' "$bare" | "$@" "$file" 2>"$dir/error"; then exit 1; fi
  grep -Fq 'warning: stdin:1: use @@1,2c' "$dir/error"
  grep -Fq "stdin:5: missing @@; use @@$bare" "$dir/error"
  grep -Fq 'no edits written' "$dir/error"
  seq 4 | diff -u - "$file"
done
printf '@@1,2c\n3d\n@@4d\n' | "$@" "$file" >"$dir/out" 2>"$dir/error"
test ! -s "$dir/out"
test ! -s "$dir/error"
printf '3d\n3\n' | diff -u - "$file"
printf '1i\nfirst\n' | "$@" "$file" 2>"$dir/error"
grep -Fq 'warning: stdin:1: use @@1i' "$dir/error"
printf 'first\n3d\n3\n' | diff -u - "$file"

cp "$file" "$dir/original"
for bad in 'oops' $'@@1d\n2d' '1|true'; do
  if printf '%s\n' "$bad" | "$@" "$file" 2>"$dir/error"; then exit 1; fi
  grep -Fq 'expected a directive starting with @@, e.g. @@60i or @@60,61c' "$dir/error"
  cmp "$dir/original" "$file"
done
if printf '@@1i\n@@12x\n' | "$@" "$file" 2>"$dir/error"; then exit 1; fi
grep -Fq 'invalid directive at stdin:2: @@12x' "$dir/error"
grep -Fq 'For literal text starting with @@, write \@@12x' "$dir/error"
cmp "$dir/original" "$file"

seq 6 > "$file"
"$@" "$file" <<'PATCH'
@@5,6d
@@1i
@dataclass
@@2,3c
    @property
    pattern = r"\s*(\d+\.\d+)"

@@4a
\@@12i
@12i
PATCH
diff -u - "$file" <<'EXPECTED'
@dataclass
1
    @property
    pattern = r"\s*(\d+\.\d+)"

4
@@12i
@12i
EXPECTED

printf 'あいう\n二行目\nend' > "$file"
"$@" "$file" <<'PATCH'
@@2c
日本語
@@3a
last
PATCH
printf 'あいう\n日本語\nend\nlast\n' | diff -u - "$file"

cp "$file" "$dir/original"
for bad in '@@2x' '@@bad' '@@9d' $'@@2,3i\nnew' $'@@2,3d\n@@3c\nnew' $'@@2d\ntext' '@@2c'; do
  if printf '@@1c\nfirst\n%s\n' "$bad" | "$@" "$file" 2>"$dir/error"; then
    echo "accepted: $bad" >&2
    exit 1
  fi
  grep -q 'no edits written' "$dir/error" || { cat "$dir/error"; exit 1; }
  cmp "$dir/original" "$file"
done
printf 'one\nb\na\nb\n消す\nend\n' > "$file"
"$@" "$file" <<'EOF'
@@1i
first
@@2,4|sort | uniq
@@5|true
@@$|sed 's/end/last/'
EOF
printf 'first\none\na\nb\nlast\n' | diff -u - "$file"

"$@" "$file" <<'EOF'
@@|tr a-z A-Z
EOF
printf 'FIRST\nONE\nA\nB\nLAST\n' | diff -u - "$file"
cp "$file" "$dir/original"
if "$@" "$file" 2>"$dir/error" <<'EOF'
@@1c
changed
@@2,$|echo diagnostic >&2; exit 7 | cat
EOF
then
  echo 'accepted failed pipeline' >&2
  exit 1
fi
grep -Fxq diagnostic "$dir/error"
grep -q 'no edits written' "$dir/error"
cmp "$dir/original" "$file"

export marker="$dir/marker"
for bad in '@@2d' '@@4x' '@@9d' '@@3|' '@@3|   ' $'@@3|cat\nextra' \
    '@@3m9' '@@3t8' '@@3x0' '@@3,5m4' '@@3,4x4,5' '@@3x2' $'@@3m0\nextra'; do
  if printf '@@1,2|touch "$marker"\n%s\n' "$bad" | "$@" "$file" 2>"$dir/error"; then
    echo "accepted: $bad" >&2
    exit 1
  fi
  test ! -e "$marker"
  cmp "$dir/original" "$file"
done

printf "先頭\n中央\n最後" > "$file"
"$@" "$file" <<'EOF'
@@2|sed "s/中央/変更/"
@@$a
末尾
EOF
printf "先頭\n変更\n最後\n末尾\n" | diff -u - "$file"

seq 10 > "$file"
"$@" "$file" <<'EOF'
@@2,3m0
@@4t$
@@5x8,9
@@4c
four
EOF
printf '2\n3\n1\nfour\n8\n9\n6\n7\n5\n10\n4\n' | diff -u - "$file"

printf '一\n二\n三\n四\n五\n' > "$file"
"$@" "$file" <<'EOF'
@@1m$
@@3,4t0
@@$x2
EOF
printf '三\n四\n五\n三\n四\n二\n一\n' | diff -u - "$file"

printf 'a\nb\nc' > "$file"
printf '@@1x$\n' | "$@" "$file"
printf 'c\nb\na' | diff -u - "$file"

printf 'end\nclass User\nx/y\nend\nend\ngroupOrder: null,\n' > "$file"
cp "$file" "$dir/original"
for bad in '@@/missing/d' '@@/^end$/d' '@@/[/d' '@@6,/end/d' '@@/class/,4d'; do
  if printf '@@3d\n%s\n' "$bad" | "$@" "$file" 2>"$dir/error"; then exit 1; fi
  grep -q 'no edits written' "$dir/error"
  cmp "$dir/original" "$file"
done
"$@" "$file" <<'PATCH'
@@/groupOrder: null,/a
shardStrategy: null,
@@/^class User/,/^end$/c
new
@@1t/groupOrder/
PATCH
printf 'end\nnew\nend\ngroupOrder: null,\nshardStrategy: null,\nend\n' | diff -u - "$file"
printf 'a/b\n日本語\n' > "$file"
printf '%s\n' '@@/a\/b/|tr a-z A-Z' '@@/^日本語$/i' 'inserted' | "$@" "$file"
printf 'A/B\ninserted\n日本語\n' | diff -u - "$file"

seq 50000 > "$file"
"$@" "$file" <<'EOF'
@@|cat
EOF
seq 50000 | diff -u - "$file"
: > "$file"
"$@" "$file" <<'EOF'
@@|echo hello
EOF
printf 'hello\n' | diff -u - "$file"
echo "PASS: $*"
