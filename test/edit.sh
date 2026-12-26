#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
file=$tmp/file
printf 'あ\nold old\nx\ny\nz\nlast' > "$file"
bin/edit "$file" > "$tmp/output" 2>&1 <<'RB'
delete 3..4
insert 3, 'middle'
replace 6, '終'
insert 5, 'before'
replace 2, '    red blue'
replace 5, '\1'
RB
printf 'edit: %s\n1:あ\n2:    red blue\n3:middle\n4:before\n5:\\1\n6:終\n' "$file" | cmp - "$tmp/output"
printf 'あ\n    red blue\nmiddle\nbefore\n\\1\n終' | cmp - "$file"

printf 'A\nB\nC\nD\n' > "$file"
bin/edit "$file" <<'RB'
delete 2
insert 2, <<'EOS'
X
Y
EOS
replace 3, 'Z'
RB
printf 'A\nX\nY\nZ\nD\n' | cmp - "$file"

printf 'one\nold\nold\nold\n' > "$tmp/original"
cp "$tmp/original" "$file"
reject() {
  if bin/edit "$file" 2>"$tmp/error" <<< "$1"; then exit 1; fi
  grep -Fq "$2" "$tmp/error"
  cmp "$tmp/original" "$file"
}
reject 'delete 2; replace 1, "a\nb"' 'single-line'
reject 'delete 2; replace 1, "a\\nb"' 'single-line'
reject 'replace 1, "ok"; delete 9' 'out of range'
reject 'replace 1, "one", "new"' 'wrong number of arguments'
reject 'replace 1..2, "new"' 'expected a line number'
reject 'replace "one", "new"' 'expected a line number'
reject 'replace /old/, "new"' 'expected a line number'
reject 'replace 5, "new"' 'line 5 out of range'
reject 'replace 2, "new"; delete 2' 'overlapping edits'
reject 'delete /old/' 'expected a line number'
reject 'delete 5' 'line 5 out of range (4 lines)'
reject 'delete 1..3; delete 2..4' 'overlapping edits: 1..3 and 2..4'
reject 'insert "ne", "x"' 'expected a line number'
reject "sub [2, 1], 'old', 'new'" 'no match on line 1'
reject "sub 2, 'old', \"a\\nb\"" 'word-only'
reject $'delete 2\npython -m unittest' 'missing heredoc terminator'
printf 'old old\r\nkeep\r\nold' > "$file"
bin/edit -q "$file" <<'RB2'
sub [1, 3], 'old', '新'
sub 2, 'keep', 'OK'
RB2
printf '新 old\r\nOK\r\n新' | cmp - "$file"

seq 25 > "$file"
bin/edit "$file" > "$tmp/output" <<< 'delete 20; insert 7, "X"'
printf 'edit: %s\n2:2\n3:3\n4:4\n5:5\n6:6\n7:X\n8:7\n9:8\n10:9\n11:10\n12:11\n--\n16:15\n17:16\n18:17\n19:18\n20:19\n21:21\n22:22\n23:23\n24:24\n25:25\n' "$file" | cmp - "$tmp/output"

printf 'A\nB\nC\nD\nE\nF\nG\nH\n' > "$file"
bin/edit "$file" > "$tmp/output" <<'RB'
delete 6..7
insert 2, "X\nY"
RB
printf 'edit: %s\n1:A\n2:X\n3:Y\n4:B\n5:C\n6:D\n7:E\n8:H\n' "$file" | cmp - "$tmp/output"
bin/edit "$file" > "$tmp/output" <<< 'delete 1..8'
printf 'edit: %s\n(empty)\n' "$file" | cmp - "$tmp/output"

seq 10 > "$file"
bin/edit -q "$file" > "$tmp/output" 2>&1 <<< 'replace 4, "X"'
test ! -s "$tmp/output"
if bin/edit -q "$file" 2>"$tmp/error" <<< 'delete 11'; then exit 1; fi
grep -q 'out of range' "$tmp/error"
bin/edit -n 1 "$file" > "$tmp/output" <<< 'insert 5, "Y"'
printf 'edit: %s\n4:X\n5:Y\n6:5\n' "$file" | cmp - "$tmp/output"
bin/edit -n 0 "$file" > "$tmp/output" <<< 'replace 2, "A"; delete 7; insert 9, "B"'
printf 'edit: %s\n2:A\n--\n8:B\n' "$file" | cmp - "$tmp/output"
if bin/edit -n -1 "$file" 2>"$tmp/error" <<< 'delete 1'; then exit 1; fi
