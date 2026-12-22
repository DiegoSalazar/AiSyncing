#!/usr/bin/env bash
# Syncs AI harness memories and config to a private GitHub repo.
set -euo pipefail

# AISYNCING_REPO_DIR lets tests (and coverage tools) run this script against a
# scratch workspace without copying it there.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="${AISYNCING_REPO_DIR:-$SCRIPT_DIR}"
CONFIG="$REPO_DIR/config.json"

# shellcheck source=lib/safety.sh
source "$SCRIPT_DIR/lib/safety.sh"

if [ ! -f "$CONFIG" ]; then
  echo "No config.json found. Run setup.sh first."
  exit 1
fi

# Read a config value by dot-separated path
read_config() {
  python3 -c "
import json, sys
with open(sys.argv[1]) as f:
    c = json.load(f)
keys = sys.argv[2].split('.')
v = c
for k in keys:
    v = v[k] if isinstance(v, dict) else v[int(k)]
if isinstance(v, bool):
    print('true' if v else 'false')
elif isinstance(v, (dict, list)):
    print(json.dumps(v))
else:
    print(v)
" "$CONFIG" "$1"
}

# Read an optional top-level config value, printing a default when it's absent
read_config_default() {
  python3 -c "
import json, sys
with open(sys.argv[1]) as f:
    c = json.load(f)
v = c.get(sys.argv[2], json.loads(sys.argv[3]))
print(('true' if v else 'false') if isinstance(v, bool) else v)
" "$CONFIG" "$1" "$2"
}

GIT_NAME="$(read_config git_user_name)"
GIT_EMAIL="$(read_config git_email)"
COMMITS_URL="$(read_config commits_url)"
SECRET_SCAN="$(read_config_default secret_scan true)"

# Ensure SSH agent is reachable in LaunchAgent context
if [ -z "${SSH_AUTH_SOCK:-}" ]; then
  _sock="$(launchctl getenv SSH_AUTH_SOCK 2>/dev/null || true)"
  [ -n "$_sock" ] && export SSH_AUTH_SOCK="$_sock"
fi

notify() {
  local title="$1" message="$2" url="${3:-}"
  if [ -d "$REPO_DIR/AiSyncing.app" ]; then
    open "$REPO_DIR/AiSyncing.app" --args "$title" "$message" "$url"
  else
    osascript -e "display notification \"$message\" with title \"$title\" sound name \"default\"" 2>/dev/null || true
  fi
}

# Generate rsync filter rules from an include list.
# Automatically adds parent directory includes for nested paths.
generate_filter() {
  python3 -c "
import json, sys
includes = json.loads(sys.argv[1])
seen = set()
rules = []
for pattern in includes:
    parts = pattern.rstrip('/').split('/')
    for i in range(1, len(parts)):
        parent = '/'.join(parts[:i])
        rule = '+ /' + parent + '/'
        if rule not in seen:
            rules.append(rule)
            seen.add(rule)
    rule = '+ /' + pattern
    if rule not in seen:
        rules.append(rule)
        seen.add(rule)
rules.append('- *')
print('\n'.join(rules))
" "$1"
}

# Sync each enabled source
SOURCES=$(python3 -c "
import json, sys, os
with open(sys.argv[1]) as f:
    c = json.load(f)
for name, src in c.get('sources', {}).items():
    if src.get('enabled', False):
        d = os.path.expanduser(src['source_dir'])
        inc = json.dumps(src.get('include', []))
        print(name + '|' + d + '|' + inc)
" "$CONFIG")

SYNCED=0
SYNCED_NAMES=()

while IFS='|' read -r name source_dir includes_json; do
  [ -z "$name" ] && continue

  if [ ! -d "$source_dir" ]; then
    echo "Skipping $name: $source_dir not found"
    continue
  fi

  dest="$REPO_DIR/data/$name"
  mkdir -p "$dest"

  # Generate filter from include list
  filter_rules="$(generate_filter "$includes_json")"
  filter_file="$(mktemp)"
  echo "$filter_rules" > "$filter_file"

  echo "Syncing $name..."
  if rsync -av --delete --filter="merge $filter_file" "$source_dir/" "$dest/"; then
    SYNCED=$((SYNCED + 1))
    SYNCED_NAMES+=("$name")
  else
    echo "Warning: rsync failed for $name"
  fi

  rm -f "$filter_file"
done <<< "$SOURCES"

if [ "$SYNCED" -eq 0 ]; then
  notify "AI Syncing" "No sources synced - check config.json"
  exit 1
fi

SOURCES_LABEL=$(IFS=,; echo "${SYNCED_NAMES[*]}")

cd "$REPO_DIR"

git config --local user.email "$GIT_EMAIL"
git config --local user.name "$GIT_NAME"

BRANCH="$(git symbolic-ref --quiet --short HEAD 2>/dev/null || echo main)"

# Fetch first. "No file changes" does not mean "nothing to push": a previous
# run may have failed to push, and returning early here would strand those
# commits forever while reporting "already up to date".
if git remote get-url origin >/dev/null 2>&1; then
  git fetch --quiet origin "$BRANCH" 2>/dev/null || true
fi

fail() {
  echo "$1" >&2
  notify "AI Syncing Failed" "$1"
  exit 1
}

# Scan before anything is committed, so a secret never enters history.
SCANNED=false
scan_once() {
  [ "$SECRET_SCAN" = "true" ] || return 0
  [ "$SCANNED" = "true" ] && return 0
  scan_for_secrets "$REPO_DIR/data" || fail "Sync blocked: possible secret in backup - see log"
  # Shared memories (memory.sh) are committed too; scan them the same way.
  scan_for_secrets "$REPO_DIR/memory" || fail "Sync blocked: possible secret in memory - see log"
  SCANNED=true
}

COMMITTED=false
if ! git diff --quiet || ! git diff --cached --quiet || [ -n "$(git ls-files --others --exclude-standard)" ]; then
  scan_once
  git add -A
  COMMIT_MSG="sync($SOURCES_LABEL): $(date '+%Y-%m-%d %H:%M:%S')"
  git commit --quiet -m "$COMMIT_MSG"
  COMMITTED=true
fi

AHEAD=1
BEHIND=0
if git rev-parse --verify --quiet "origin/$BRANCH" >/dev/null; then
  AHEAD="$(git rev-list --count "origin/$BRANCH..HEAD")"
  BEHIND="$(git rev-list --count "HEAD..origin/$BRANCH")"
fi

if [ "$COMMITTED" = false ] && [ "$AHEAD" -eq 0 ]; then
  if [ "$BEHIND" -gt 0 ]; then
    git merge --ff-only "origin/$BRANCH" >/dev/null 2>&1 || true
  fi
  notify "AI Syncing" "Nothing changed - already up to date" "$COMMITS_URL"
  echo "Nothing changed."
  exit 0
fi

# A backup repo created in the GitHub UI starts with its own commit, so the two
# histories are unrelated and a plain push can never fast-forward. Merge it,
# keeping local content on conflict: the local copy is the backup.
if [ "$AHEAD" -gt 0 ] && git rev-parse --verify --quiet "origin/$BRANCH" >/dev/null; then
  if ! git merge-base --is-ancestor "origin/$BRANCH" HEAD 2>/dev/null; then
    echo "Remote has commits we do not have; merging before push..."
    if ! git merge --allow-unrelated-histories -X ours --no-edit "origin/$BRANCH"; then
      git merge --abort 2>/dev/null || true
      notify "AI Syncing Failed" "Cannot merge origin/$BRANCH - resolve manually"
      echo "Error: could not merge origin/$BRANCH automatically." >&2
      echo "Resolve it, then re-run: bash $0" >&2
      exit 1
    fi
  fi
fi

# Commits left from an earlier failed push are scanned too, and nothing goes
# to a repo that isn't confirmed private.
scan_once
check_repo_private "$(git config --get remote.origin.url)" ||
  fail "Sync blocked: backup repo is not confirmed private - see log"

if git push -u origin "$BRANCH"; then
  notify "AI Syncing" "Pushed: ${COMMIT_MSG:-up to date}" "$COMMITS_URL"
else
  notify "AI Syncing Failed" "Push failed - check connection or logs"
  echo "Error: push was rejected. Check remote access and branch protection." >&2
  exit 1
fi

echo "Done."
