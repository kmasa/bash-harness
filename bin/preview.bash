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
  if [[ $# == 1 && "$1" != --help && "$1" != --version ]]; then files+=("$1"); fi
  _bh_preview aaed "$@"
}

# Callers supply the local array files. Keep the original stdin.
_bh_preview() (
  set +o pipefail  # diff returns 1 for normal changes.
  local dir i arg
  dir=$(mktemp -d "$SCRATCH/preview.XXXXXXXX") || exit 1
  trap 'rm -rf -- "$dir"' EXIT
  for i in "${!files[@]}"; do
    if [[ "$1" == aaed && ! -e "${files[i]}" ]]; then
      : > "$dir/$i"
    else
      cp -- "${files[i]}" "$dir/$i" || exit 1
    fi
  done
  command "$@" || exit $?
  for i in "${!files[@]}"; do
    arg=${files[i]}
    if cmp -s -- "$dir/$i" "$arg"; then
      printf '%s: %s (no changes)\n' "$1" "$arg"
      continue
    fi
    printf '%s: %s\n' "$1" "$arg"
    : > "$dir/current"
    diff -U5 -- "$dir/$i" "$arg" | awk -v current_file="$dir/current" '
      function flush_deleted(    i) {
        if (count > 10) print "... " count - 10 " deleted lines omitted ..."
        for (i = (count > 10 ? count - 4 : 6); i <= count; i++) print tail[i % 5]
        count = 0
      }
      count && !/^-/ { flush_deleted() }
      NR <= 2 && /^(---|\+\+\+) / { next }
      /^@@ / {
        if (hunks++) print "--" > current_file
        old = -$2; current = +$3; next
      }
      /^-/ {
        if (!deleted++) print "Deleted:"
        line = "-" old++ ":" (/^-[[:space:]]*$/ ? "<blank>" : substr($0, 2))
        if (++count <= 5) print line
        else tail[count % 5] = line
        next
      }
      /^\+/ { print "+" current++ ":" substr($0, 2) > current_file; next }
      /^ / { old++; print " " current++ ":" substr($0, 2) > current_file; next }
      { print }
      END { flush_deleted(); if (deleted) print "Current:" }
    '
    cat "$dir/current"
  done >&2
  exit 0
)
