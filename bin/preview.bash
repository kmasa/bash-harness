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

# Both callers supply the local array files. Keep the original stdin for ed.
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
    printf '%s: %s\n' "$1" "$arg"
    diff -U5 -- "$dir/$i" "$arg" | awk '
      NR <= 2 && /^(---|\+\+\+) / { next }
      /^@@ / {
        if (hunks++) print "--"
        old = -$2; current = +$3; next
      }
      /^-/ { print "-" old++ ":" substr($0, 2); next }
      /^\+/ { print "+" current++ ":" substr($0, 2); next }
      /^ / { old++; print " " current++ ":" substr($0, 2); next }
      { print }
    '
  done >&2
  exit 0
)
