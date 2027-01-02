# Local to the tool shell; child scripts use the system commands.
sed() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      --) break ;;
      -[Enrsuz]*i*|-i*|--in-place|--in-place=*) _bh_sed_preview "$@"; return ;;
    esac
  done
  command sed "$@"
}

if command -v ed >/dev/null; then
  ed() {
    local -a files=()
    if (( $# )) && [[ -f "${!#}" ]]; then files+=("${!#}"); fi
    _bh_preview ed "$@"
  }
fi

_bh_sed_preview() {
  # Identify file operands only for the preview. Pass the original argv to sed.
  local arg script=0 consume=0 options=1
  local -a files=()
  for arg in "$@"; do
    if (( consume )); then consume=0; continue; fi
    if (( options )); then
      case "$arg" in
        --) options=0; continue ;;
        -e|-f|--expression|--file) script=1; consume=1; continue ;;
        -e*|-f*|--expression=*|--file=*) script=1; continue ;;
        -?*) continue ;;
      esac
    fi
    if (( !script )); then script=1; continue; fi
    [[ -f "$arg" ]] && files+=("$arg")
  done
  _bh_preview sed "$@"
}

aaed() {
  local -a files=()
  if [[ ${BH_AAED_PREVIEW:-1} == 0 || $# != 1 ]]; then command aaed "$@"; return; fi
  if [[ -e "$1" ]]; then
    files+=("$1")
    _bh_preview aaed "$@" || return $?
  else
    command aaed "$@" || return $?
  fi
  if [[ $1 == *.py && -f $1 ]] && command -v python3 >/dev/null; then
    python3 -I -S -W ignore -c '
import sys
path = sys.argv[1]
try:
    with open(path, "rb") as f:
        compile(f.read(), path, "exec")
except SyntaxError as e:
    print(f"{path}:{e.lineno}:{e.offset}: {type(e).__name__}: {e.msg}")
' "$1" >&2 || :
  fi
}

# Callers supply the local array files. Keep the original stdin.
_bh_preview() (
  set +o pipefail  # diff returns 1 for normal changes.
  local dir i arg
  dir=$(mktemp -d "$SCRATCH/preview.XXXXXXXX") || exit 1
  trap 'rm -rf -- "$dir"' EXIT
  for i in "${!files[@]}"; do
    cp -- "${files[i]}" "$dir/$i" || exit 1
  done
  command "$@" || exit $?
  for i in "${!files[@]}"; do
    arg=${files[i]}
    if cmp -s -- "$dir/$i" "$arg"; then
      printf '%s: %s (no changes)\n' "$1" "$arg"
      continue
    fi
    [[ $1 == aaed ]] || printf '%s: %s\n' "$1" "$arg"
    : > "$dir/current"
    local context=5
    if [[ $1 == aaed ]]; then context=3; fi
    diff -U"$context" -- "$dir/$i" "$arg" | awk -v editor="$1" -v current_file="$dir/current" '
      BEGIN { compact = editor == "aaed"; sep = compact ? " " : ":" }
      function flush(    i,keep) {
        if (compact && count == added) {
          for (i=1;i<=added;i++) print "*" plus[i] > current_file
        } else {
          keep = compact ? 2 : 5
          if (count && !deleted++ && !compact) print "Deleted:"
          for (i=1;i<=count;i++) {
            if (i == keep+1 && count > 2*keep) {
              print "... " count-2*keep (compact ? " lines" : " deleted lines omitted ...")
              i = count-keep+1
            }
            print minus[i]
          }
          for (i=1;i<=added;i++) {
            if (compact && i == 2 && added > 2) {
              print "... " added-2 " lines" > current_file
              i = added
            }
            print "+" plus[i] > current_file
          }
        }
        count = added = 0
      }
      (count || added) && !/^[-+]/ { flush() }
      NR <= 2 && /^(---|\+\+\+) / { next }
      /^@@ / {
        if (hunks++) print "--" > current_file
        old = -$2; current = +$3; next
      }
      /^-/ {
        minus[++count] = "-" old++ sep (/^-[[:space:]]*$/ ? "<blank>" : substr($0, 2))
        next
      }
      /^\+/ {
        plus[++added] = current++ sep substr($0, 2)
        next
      }
      /^ / { old++; print " " current++ sep substr($0, 2) > current_file; next }
      { print }
      END { flush(); if (deleted) print (compact ? "--" : "Current:") }
    '
    cat "$dir/current"
  done >&2
  exit 0
)
