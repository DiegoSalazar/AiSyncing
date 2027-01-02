#!/usr/bin/env bash
# Shared memory across AI tools, stored as one Markdown file per memory in the
# AISynced repo. Memories cascade, most specific first: inside a git repo a
# session reads that project's memories, then yours; anywhere else, only yours.
#
# Usage:
#   memory.sh add "text" [--kind fact] [--tool manual] [--origin PATH]
#                        [--dir FOLDER] [--scope global|project:<id>]
#                        [--valid-until YYYY-MM-DD] [--local]
#   memory.sh list [--dir FOLDER] [--pending]
#   memory.sh where [--dir FOLDER]
#   memory.sh approve|retire|show <id>
#
# New memories from AI tools land as pending until you approve them. Ones you
# add yourself (--tool manual, the default) are active at once. An exact
# duplicate is folded into the existing memory as a sighting.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="${AISYNCING_REPO_DIR:-$SCRIPT_DIR}"

# shellcheck source=lib/safety.sh
source "$SCRIPT_DIR/lib/safety.sh"

memory_py() {
  python3 "$SCRIPT_DIR/lib/memory.py" --store "$REPO_DIR" "$@"
}

# Honors "secret_scan": false in config.json, like sync.sh does.
secret_scan_enabled() {
  [ "${AISYNCING_REQUIRE_SECRET_SCAN:-}" != 1 ] || { echo true; return; }
  local config="$REPO_DIR/config.json"
  [ -f "$config" ] || { echo true; return; }
  python3 -c "
import json, sys
with open(sys.argv[1]) as f:
    v = json.load(f).get('secret_scan', True)
if not isinstance(v, bool):
    sys.exit('Invalid secret_scan value')
print('true' if v else 'false')
" "$config"
}

# Scans the memory's text before anything is written, so a token never lands
# in the store, the git history or a search index.
check_text_for_secrets() {
  local text="$1" tmp status=0
  local scanning
  scanning="$(secret_scan_enabled)" || return 3
  [ "$scanning" = "false" ] && return 0
  if ! command -v gitleaks >/dev/null 2>&1; then
    echo "Error: gitleaks is not installed, so this memory can't be checked for secrets. Not saved." >&2
    echo "Install it with: brew install gitleaks (or set \"secret_scan\": false in config.json)" >&2
    return 3
  fi
  tmp="$(mktemp -d)"
  printf '%s\n' "$text" > "$tmp/memory.txt"
  scan_for_secrets "$tmp" > "$tmp/scan.log" 2>&1 || status=$?
  rm -rf "$tmp"
  if [ "$status" -ne 0 ]; then
    echo "Error: this memory looks like it contains a secret, so it was not saved." >&2
    echo "Save a reference instead (for example env:OPENAI_API_KEY)." >&2
    return 3
  fi
}

command="${1:-}"
case "$command" in
  add)
    [ $# -ge 2 ] || { echo "Usage: memory.sh add \"text\" [options]" >&2; exit 2; }
    # Options can precede the text. Check every argument, including provenance.
    check_text_for_secrets "$(printf '%s\n' "$@")" || exit $?
    memory_py "$@"
    ;;
  list | where | approve | retire | show)
    memory_py "$@"
    ;;
  "" | -h | --help | help)
    sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  *)
    echo "Unknown command: $command (try: memory.sh help)" >&2
    exit 2
    ;;
esac
