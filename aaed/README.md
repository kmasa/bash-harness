# @@ed — AI Agent Editor

`aaed` is a line editor for AI coding agents. Read a file once, then use the
**original line numbers** for every edit. Write replacement code literally
or pipe selected lines through a Unix command.

## Try it

With `aaed` on your `PATH`, run this in Bash in a scratch directory:

```bash
aaed list.txt <<'EOF'
@@1i
# tools
pear
apple
pear
old
EOF
nl -ba list.txt
```

```text
     1	# tools
     2	pear
     3	apple
     4	pear
     5	old
```

```bash
aaed list.txt <<'EOF'
@@1c
# Fruit
# One per line
@@2,4|sort -u
@@5d
@@$a
plum
EOF
cat list.txt
```

```text
# Fruit
# One per line
apple
pear
plum
```

Replacing line 1 added a line. Sorting lines 2–4 removed a duplicate.
Neither changed what `@@5d` meant: delete the original `old` line.

## Run or build

From this directory, run the Ruby source directly:

```bash
ruby aaed.rb --help
ruby aaed.rb --version
```

Or build a native executable with [Spinel](https://github.com/matz/spinel)
and a C compiler. The resulting `aaed` needs no Ruby runtime.

```bash
make                         # or: make SPINEL=/path/to/spinel
./aaed --help
make test                    # runs the same tests on Ruby and native builds
```

Put the executable on your `PATH` to use `aaed` from other directories.
Filters require Bash and whichever commands you invoke.

## Patch syntax

`aaed FILE` reads a patch from stdin. Use `@@1i` to create a missing file or fill an empty one.
On an existing file, `@@1i` inserts before the first line. A failed patch does not create the file.
Use `nl -ba FILE` to count blank lines too. Addresses start at 1, `$` means
the last line, and ranges include both ends. Directives can appear in any order.
A relative end `,+N` includes N more lines: `@@/pattern/,+1c` replaces the matching line and the next one.

| Directive | Action |
| --- | --- |
| `@@3i` | Insert text before line 3 |
| `@@3a` | Append text after line 3 |
| `@@3c` or `@@3,8c` | Replace a line or range |
| `@@3d` or `@@3,$d` | Delete a line or range |
| `@@2m0` or `@@2,4m8` | Move line 2 to the top, or lines 2–4 after line 8 |
| `@@2t$` or `@@2,4t0` | Copy line 2 to the end, or lines 2–4 to the top |
| `@@2x5` or `@@2,4x7,8` | Swap two lines or two disjoint ranges of any length |
| `@@3\|CMD` or `@@3,8\|CMD` | Filter a line or range |
| `@@\|CMD` | Filter the whole file |

Use `/REGEX/` instead of a line number to match an original line (Ruby regex,
escape `/` as `\/`). A single address or range start must match exactly one
line. A regex range end selects the first match **after** the start, without
wrapping. Missing or ambiguous addresses abort the entire patch.

```bash
aaed config.ts <<'EOF'
@@/groupOrder: null,/a
      shardStrategy: null,
@@/^function oldName/,/^}$/d
EOF
```

On the first input line only, `aaed` accepts a missing `@@` on an addressed
`i`, `a`, `c` or `d` command (e.g. `60,61c`) and warns on stderr.
After this warning, another such line anywhere in the patch aborts the entire edit.
To include literal text like `60,61c`, start the patch with an explicit `@@` directive.
Move, copy, swap and filters always require `@@`.

### Move, copy and swap

Like `ed`, `m` and `t` take a single destination **after** which to place
the lines. Use `0` for the start of the file and `$` for the end. A move
cannot target a line inside its source. `x` swaps two selections without
reversing either. All three read the original file and take no text body.

```bash
printf 'A\nB\nC\nD\nE\nF\n' > letters
aaed letters <<'EOF'
@@2,3m0
@@1t$
@@4x5,6
EOF
cat letters  # one letter per line: B C A E F D A
```

### Literal text

Start each directive in column one. After `i`, `a` or `c`, supply at least
one line of text. A blank line counts. Text continues until the next directive
or end of input. To write `@@` in column one, use `\@@`. A single `@` is literal, as in `@dataclass`.

```bash
printf '%s\n' 'class Item: pass' > item.py
aaed item.py <<'EOF'
@@1c
from dataclasses import dataclass

@dataclass
class Item:
    price: str = "$5"
    pattern: str = r"\d+\.\d+"
EOF
```

`<<'EOF'` is Bash syntax, not part of the patch. It keeps the shell from
expanding `$5`, backticks or backslashes. Bash consumes the final `EOF` line.
If you send a patch directly to stdin, omit both the heredoc opener and terminator.

### Filters

`aaed` borrows the editing verbs of [sed](https://www.gnu.org/software/sed/manual/sed.html)
and [ed](https://www.gnu.org/software/ed/manual/ed_manual.html), not their
scripting languages. For substitutions, pipe the selected text through `sed`:

```bash
aaed item.py <<'EOF'
@@1,$|sed 's/Item/Product/g'
EOF
```

A filter receives the original selection on stdin. Its stdout replaces that
selection **exactly**: empty output deletes it, and no newline is added.
Stderr goes to the terminal unless redirected. Use `sed` without `-i` here.

Filters run under Bash with `pipefail`, so `@@2,8|sort | uniq` fails if
either command fails. `grep` returns 1 for no matches, which aborts the edit;
`sed` normally returns 0 even if a substitution matched nothing.

**Only apply trusted patches.** `aaed` checks addresses and overlaps before
running commands. Invalid edits or a nonzero filter status stop `aaed` before
it writes the file. This cannot undo side effects of shell commands.

### File transfers via filters

Use a different file for `FILE`. Each example is a separate operation.

| Directive | Effect |
| --- | --- |
| `@@10,20\|tee FILE` | Copy lines 10–20 to FILE, overwriting it |
| `@@10,20\|cat > FILE` | Move lines 10–20 to FILE, overwriting it |
| `@@10,20\|tee -a FILE` | Append a copy of lines 10–20 to FILE |
| `@@10,20\|cat >> FILE` | Move lines 10–20 to the end of FILE |
| `@@10\|cat FILE -` | Insert FILE before line 10 |
| `@@10\|cat - FILE` | Insert FILE after line 10 |

`tee` echoes the selection back to `aaed`, keeping it in place. Redirecting
`cat` leaves stdout empty, so `aaed` deletes the selection. With `cat FILE -`,
the `-` reads the original line from stdin. No extra newline is inserted.

The quoted heredoc keeps `$OUT` literal until the filter runs in Bash:

```bash
export OUT="saved lines.txt"
aaed source.py <<'EOF'
@@10,20|tee "$OUT"
EOF
```

Writes to other files are immediate and cannot be rolled back if a later filter fails.
