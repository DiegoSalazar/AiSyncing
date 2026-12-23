#!/usr/bin/env bash
# E2E test suite for AiSyncing
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(dirname "$TESTS_DIR")"
PASS=0
FAIL=0

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'

assert_eq() {
  local desc="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    printf "${GREEN}PASS${NC}: %s\n" "$desc"
    PASS=$((PASS + 1))
  else
    printf "${RED}FAIL${NC}: %s\n" "$desc"
    echo "  Expected: $expected"
    echo "  Actual:   $actual"
    FAIL=$((FAIL + 1))
  fi
}

assert_contains() {
  local desc="$1" needle="$2" haystack="$3"
  if echo "$haystack" | grep -qF -- "$needle"; then
    printf "${GREEN}PASS${NC}: %s\n" "$desc"
    PASS=$((PASS + 1))
  else
    printf "${RED}FAIL${NC}: %s\n" "$desc"
    echo "  Expected to contain: $needle"
    FAIL=$((FAIL + 1))
  fi
}

assert_file_exists() {
  local desc="$1" path="$2"
  if [ -e "$path" ]; then
    printf "${GREEN}PASS${NC}: %s\n" "$desc"
    PASS=$((PASS + 1))
  else
    printf "${RED}FAIL${NC}: %s\n" "$desc"
    echo "  Not found: $path"
    FAIL=$((FAIL + 1))
  fi
}

assert_file_not_exists() {
  local desc="$1" path="$2"
  if [ ! -e "$path" ]; then
    printf "${GREEN}PASS${NC}: %s\n" "$desc"
    PASS=$((PASS + 1))
  else
    printf "${RED}FAIL${NC}: %s\n" "$desc"
    echo "  Should not exist: $path"
    FAIL=$((FAIL + 1))
  fi
}

# Run the real sync.sh against a scratch workspace (keeps coverage on sync.sh).
run_sync() {
  local workspace="$1"
  shift
  AISYNCING_REPO_DIR="$workspace" bash "$REPO_DIR/sync.sh" "$@"
}

WORK_DIR=$(mktemp -d)
trap '[ -n "${KEEP_WORK_DIR:-}" ] || rm -rf "$WORK_DIR"' EXIT

# --- Stub tools ---
# gitleaks and gh are replaced with small stubs so the suite runs offline and
# can force each outcome. The gitleaks stub flags any file containing
# FAKE_SECRET_; the gh stub reads STUB_GH_PRIVATE ("true" or "false").
STUB_BIN="$WORK_DIR/stub-bin"
mkdir -p "$STUB_BIN"
cat > "$STUB_BIN/gitleaks" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" = "dir" ] && [ "${2:-}" = "--help" ] && exit 0
if [ "$1" = git ]; then
  [ "$2" = --help ] && exit 0
  [ -z "$STUB_BLOCK_HISTORY" ] || exit 1
  exit 0
fi
for arg in "$@"; do
  if [ -d "$arg" ] && grep -rqF FAKE_SECRET_ "$arg"; then
    echo "leaks found: 1"
    exit 1
  fi
done
exit 0
STUB
cat > "$STUB_BIN/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >> "${STUB_GH_LOG:-/dev/null}"
case "$*" in
  "auth status") exit 0 ;;
  "api user --jq .login") echo "tester" ;;
  "config get git_protocol") echo "https" ;;
  repo\ view*isPrivate*) echo "${STUB_GH_PRIVATE:-true}" ;;
  repo\ view*) exit "${STUB_GH_REPO_MISSING:-0}" ;;
  repo\ create*) exit 0 ;;
  *) echo "gh stub: unexpected args: $*" >&2; exit 1 ;;
esac
STUB
chmod +x "$STUB_BIN/gitleaks" "$STUB_BIN/gh"
export PATH="$STUB_BIN:$PATH"
export GIT_TERMINAL_PROMPT=0

echo "=== AiSyncing Test Suite ==="
echo ""

# ============================================================
echo "--- 1. Filter Generation ---"
# ============================================================

# Extract generate_filter's Python code from sync.sh so tests stay in sync
# shellcheck disable=SC2016
FILTER_PY=$(sed -n '/^generate_filter()/,/^}/p' "$REPO_DIR/sync.sh" | sed -n '/python3 -c/,/" "\$1"/p' | sed '1s/.*python3 -c "//' | sed '$s/" "\$1"//')

run_filter() {
  python3 -c "$FILTER_PY" "$1"
}

# Simple file patterns
FILTER=$(run_filter '["CLAUDE.md", "config.json"]')
assert_contains "includes CLAUDE.md" "+ /CLAUDE.md" "$FILTER"
assert_contains "includes config.json" "+ /config.json" "$FILTER"
assert_contains "ends with exclude-all" "- *" "$FILTER"

# Nested glob pattern generates parent includes
FILTER=$(run_filter '["projects/*/memory/**"]')
assert_contains "parent: projects/" "+ /projects/" "$FILTER"
assert_contains "parent: projects/*/" "+ /projects/*/" "$FILTER"
assert_contains "parent: projects/*/memory/" "+ /projects/*/memory/" "$FILTER"
assert_contains "leaf: projects/*/memory/**" "+ /projects/*/memory/**" "$FILTER"

# Single-level glob
FILTER=$(run_filter '["agents/**"]')
assert_contains "parent: agents/" "+ /agents/" "$FILTER"
assert_contains "leaf: agents/**" "+ /agents/**" "$FILTER"

# No duplicate rules when patterns share parents
FILTER=$(run_filter '["agents/**", "agents/special.md"]')
AGENT_DIR_COUNT=$(echo "$FILTER" | grep -cx '+ /agents/' || true)
assert_eq "no duplicate parent rules" "1" "$AGENT_DIR_COUNT"

# Deeply nested includes (LM Studio / Bionic source)
FILTER=$(run_filter '["apps/bionic/settings.json", "apps/bionic/.internal/skills/**"]')
assert_contains "lmstudio: parent apps/" "+ /apps/" "$FILTER"
assert_contains "lmstudio: parent apps/bionic/" "+ /apps/bionic/" "$FILTER"
assert_contains "lmstudio: settings leaf" "+ /apps/bionic/settings.json" "$FILTER"
assert_contains "lmstudio: skills leaf" "+ /apps/bionic/.internal/skills/**" "$FILTER"

# Codex memories_v2 is itself a git repo: back up its notes, never its .git
CODEX_SRC="$WORK_DIR/codex-src"
CODEX_DST="$WORK_DIR/codex-dst"
mkdir -p "$CODEX_SRC/memories_v2/.git" "$CODEX_SRC/memories_v2/extensions/ad_hoc" "$CODEX_DST"
echo "note" > "$CODEX_SRC/memories_v2/notes.md"
echo "ref: refs/heads/main" > "$CODEX_SRC/memories_v2/.git/HEAD"
echo "ext" > "$CODEX_SRC/memories_v2/extensions/ad_hoc/tip.md"
CODEX_FILTER_FILE="$WORK_DIR/codex.filter"
run_filter '["memories_v2/*.md", "memories_v2/extensions/**"]' > "$CODEX_FILTER_FILE"
rsync -a --filter="merge $CODEX_FILTER_FILE" "$CODEX_SRC/" "$CODEX_DST/"
assert_file_exists "codex: memories_v2 notes backed up" "$CODEX_DST/memories_v2/notes.md"
assert_file_exists "codex: memories_v2 extensions backed up" "$CODEX_DST/memories_v2/extensions/ad_hoc/tip.md"
assert_file_not_exists "codex: nested .git never backed up" "$CODEX_DST/memories_v2/.git"

echo ""

# ============================================================
echo "--- 2. Config Reading ---"
# ============================================================

TEST_CONFIG="$WORK_DIR/config.json"
cat > "$TEST_CONFIG" <<'CONF'
{
  "backup_repo": "git@github.com:test/repo.git",
  "commits_url": "https://github.com/test/repo/commits/main",
  "git_user_name": "Test User",
  "git_email": "test@example.com",
  "schedule_hour": 15,
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "~/.claude",
      "include": ["CLAUDE.md", "agents/**"]
    },
    "codex": {
      "enabled": false,
      "source_dir": "~/.codex",
      "include": ["AGENTS.md"]
    }
  }
}
CONF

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
" "$TEST_CONFIG" "$1"
}

assert_eq "reads string" "Test User" "$(read_config git_user_name)"
assert_eq "reads email" "test@example.com" "$(read_config git_email)"
assert_eq "reads int" "15" "$(read_config schedule_hour)"
assert_eq "reads nested bool true" "true" "$(read_config sources.claude.enabled)"
assert_eq "reads nested bool false" "false" "$(read_config sources.codex.enabled)"
# shellcheck disable=SC2088
assert_eq "reads nested string" "~/.claude" "$(read_config sources.claude.source_dir)"

echo ""

# ============================================================
echo "--- 3. E2E Single Source Sync ---"
# ============================================================

# Create fake AI tool directory
FAKE_CLAUDE="$WORK_DIR/fake-claude"
mkdir -p "$FAKE_CLAUDE/projects/proj1/memory"
mkdir -p "$FAKE_CLAUDE/agents"
mkdir -p "$FAKE_CLAUDE/cache"
echo "global instructions" > "$FAKE_CLAUDE/CLAUDE.md"
echo '{"key":"value"}' > "$FAKE_CLAUDE/config.json"
echo "memory content" > "$FAKE_CLAUDE/projects/proj1/memory/MEMORY.md"
echo "agent def" > "$FAKE_CLAUDE/agents/helper.md"
echo "should be excluded" > "$FAKE_CLAUDE/cache/temp.dat"
echo "also excluded" > "$FAKE_CLAUDE/history.jsonl"

# Create bare git remote
BARE_REPO="$WORK_DIR/remote.git"
git init --bare "$BARE_REPO" -b main >/dev/null 2>&1

# Create sync workspace
SYNC_DIR="$WORK_DIR/workspace"
mkdir -p "$SYNC_DIR"
git -C "$SYNC_DIR" init -b main >/dev/null 2>&1
git -C "$SYNC_DIR" remote add origin "$BARE_REPO"

cat > "$SYNC_DIR/config.json" <<CONF
{
  "backup_repo": "$BARE_REPO",
  "commits_url": "https://example.com/commits",
  "git_user_name": "Test Bot",
  "git_email": "bot@test.com",
  "schedule_hour": 15,
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "$FAKE_CLAUDE",
      "include": [
        "CLAUDE.md",
        "config.json",
        "projects/*/memory/**",
        "agents/**"
      ]
    }
  }
}
CONF

run_sync "$SYNC_DIR" > "$WORK_DIR/sync1.log" 2>&1

# Included files synced
assert_file_exists "syncs CLAUDE.md" "$SYNC_DIR/data/claude/CLAUDE.md"
assert_file_exists "syncs config.json" "$SYNC_DIR/data/claude/config.json"
assert_file_exists "syncs nested memory" "$SYNC_DIR/data/claude/projects/proj1/memory/MEMORY.md"
assert_file_exists "syncs agents" "$SYNC_DIR/data/claude/agents/helper.md"

# Excluded files not synced
assert_file_not_exists "excludes cache/" "$SYNC_DIR/data/claude/cache"
assert_file_not_exists "excludes history.jsonl" "$SYNC_DIR/data/claude/history.jsonl"

# Git commit created with source label
COMMIT_MSG=$(git -C "$SYNC_DIR" log -1 --pretty=%s 2>/dev/null)
assert_contains "commit has sync( prefix" "sync(" "$COMMIT_MSG"
assert_contains "commit has source name" "claude" "$COMMIT_MSG"

# Pushed to remote
REMOTE_COMMITS=$(git -C "$BARE_REPO" log --oneline 2>/dev/null | wc -l | tr -d ' ')
assert_eq "pushed to remote" "1" "$REMOTE_COMMITS"

echo ""

# ============================================================
echo "--- 4. Multi-Source Sync ---"
# ============================================================

# Create second fake source
FAKE_CODEX="$WORK_DIR/fake-codex"
mkdir -p "$FAKE_CODEX/memory"
echo "codex instructions" > "$FAKE_CODEX/AGENTS.md"
echo "codex memory" > "$FAKE_CODEX/memory/context.md"
echo "should be excluded" > "$FAKE_CODEX/cache.db"

cat > "$SYNC_DIR/config.json" <<CONF
{
  "backup_repo": "$BARE_REPO",
  "commits_url": "https://example.com/commits",
  "git_user_name": "Test Bot",
  "git_email": "bot@test.com",
  "schedule_hour": 15,
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "$FAKE_CLAUDE",
      "include": ["CLAUDE.md", "config.json", "projects/*/memory/**", "agents/**"]
    },
    "codex": {
      "enabled": true,
      "source_dir": "$FAKE_CODEX",
      "include": ["AGENTS.md", "memory/**"]
    }
  }
}
CONF

run_sync "$SYNC_DIR" > "$WORK_DIR/sync2.log" 2>&1

assert_file_exists "multi: claude data present" "$SYNC_DIR/data/claude/CLAUDE.md"
assert_file_exists "multi: codex AGENTS.md synced" "$SYNC_DIR/data/codex/AGENTS.md"
assert_file_exists "multi: codex memory synced" "$SYNC_DIR/data/codex/memory/context.md"
assert_file_not_exists "multi: codex cache excluded" "$SYNC_DIR/data/codex/cache.db"

COMMIT_MSG=$(git -C "$SYNC_DIR" log -1 --pretty=%s 2>/dev/null)
assert_contains "multi: commit has claude" "claude" "$COMMIT_MSG"
assert_contains "multi: commit has codex" "codex" "$COMMIT_MSG"

echo ""

# ============================================================
echo "--- 5. Idempotent (no changes = no commit) ---"
# ============================================================

BEFORE=$(git -C "$BARE_REPO" log --oneline 2>/dev/null | wc -l | tr -d ' ')
run_sync "$SYNC_DIR" > "$WORK_DIR/sync3.log" 2>&1
AFTER=$(git -C "$BARE_REPO" log --oneline 2>/dev/null | wc -l | tr -d ' ')

assert_eq "no changes = no new commit" "$BEFORE" "$AFTER"
assert_contains "logs nothing changed" "Nothing changed" "$(cat "$WORK_DIR/sync3.log")"

echo ""

# ============================================================
echo "--- 6. Disabled Source Skipped ---"
# ============================================================

FAKE_GEMINI="$WORK_DIR/fake-gemini"
mkdir -p "$FAKE_GEMINI"
echo "gemini config" > "$FAKE_GEMINI/GEMINI.md"

cat > "$SYNC_DIR/config.json" <<CONF
{
  "backup_repo": "$BARE_REPO",
  "commits_url": "https://example.com/commits",
  "git_user_name": "Test Bot",
  "git_email": "bot@test.com",
  "schedule_hour": 15,
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "$FAKE_CLAUDE",
      "include": ["CLAUDE.md"]
    },
    "gemini": {
      "enabled": false,
      "source_dir": "$FAKE_GEMINI",
      "include": ["GEMINI.md"]
    }
  }
}
CONF

run_sync "$SYNC_DIR" > "$WORK_DIR/sync4.log" 2>&1
assert_file_not_exists "disabled source not synced" "$SYNC_DIR/data/gemini"

echo ""

# ============================================================
echo "--- 7. Missing Source Dir Skipped Gracefully ---"
# ============================================================

cat > "$SYNC_DIR/config.json" <<CONF
{
  "backup_repo": "$BARE_REPO",
  "commits_url": "https://example.com/commits",
  "git_user_name": "Test Bot",
  "git_email": "bot@test.com",
  "schedule_hour": 15,
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "$FAKE_CLAUDE",
      "include": ["CLAUDE.md"]
    },
    "ghost": {
      "enabled": true,
      "source_dir": "/tmp/aisyncing-does-not-exist",
      "include": ["*.md"]
    }
  }
}
CONF

run_sync "$SYNC_DIR" > "$WORK_DIR/sync5.log" 2>&1
assert_contains "logs skip for missing dir" "Skipping ghost" "$(cat "$WORK_DIR/sync5.log")"
assert_file_exists "existing source still syncs" "$SYNC_DIR/data/claude/CLAUDE.md"

echo ""

# ============================================================
echo "--- 8. Source Changes Detected ---"
# ============================================================

echo "updated content" > "$FAKE_CLAUDE/CLAUDE.md"
run_sync "$SYNC_DIR" > "$WORK_DIR/sync6.log" 2>&1

SYNCED_CONTENT=$(cat "$SYNC_DIR/data/claude/CLAUDE.md")
assert_eq "picks up file changes" "updated content" "$SYNCED_CONTENT"

echo ""

# ============================================================
echo "--- 9. Deleted Files Removed from Backup ---"
# ============================================================

# Restore full include list so rsync manages agents/ and can detect deletions
cat > "$SYNC_DIR/config.json" <<CONF
{
  "backup_repo": "$BARE_REPO",
  "commits_url": "https://example.com/commits",
  "git_user_name": "Test Bot",
  "git_email": "bot@test.com",
  "schedule_hour": 15,
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "$FAKE_CLAUDE",
      "include": ["CLAUDE.md", "config.json", "projects/*/memory/**", "agents/**"]
    }
  }
}
CONF

rm -f "$FAKE_CLAUDE/agents/helper.md"
run_sync "$SYNC_DIR" > "$WORK_DIR/sync7.log" 2>&1

assert_file_not_exists "deleted file removed from backup" "$SYNC_DIR/data/claude/agents/helper.md"

echo ""

# ============================================================
echo "--- 10. No Config = Exit with Error ---"
# ============================================================

NO_CONFIG_DIR="$WORK_DIR/no-config"
mkdir -p "$NO_CONFIG_DIR"

OUTPUT=$(run_sync "$NO_CONFIG_DIR" 2>&1 || true)
assert_contains "missing config error" "No config.json found" "$OUTPUT"

echo ""

# ============================================================
echo "--- 11. Existing Remote With Unrelated History ---"
# ============================================================

# Simulates a backup repo created in the GitHub UI: it already has a commit, so
# the two histories are unrelated and a plain push can never fast-forward.
EXISTING_BARE="$WORK_DIR/remote-existing.git"
git init --quiet --bare "$EXISTING_BARE" -b main >/dev/null 2>&1
SEED_DIR="$WORK_DIR/seed"
git clone --quiet "$EXISTING_BARE" "$SEED_DIR" >/dev/null 2>&1
echo "# AISynced" > "$SEED_DIR/README.md"
git -C "$SEED_DIR" add README.md
git -C "$SEED_DIR" -c user.email=seed@test -c user.name=seed commit --quiet -m "Initial commit"
git -C "$SEED_DIR" push --quiet origin main >/dev/null 2>&1

WS2="$WORK_DIR/ws-existing"
mkdir -p "$WS2"
git -C "$WS2" init --quiet -b main >/dev/null 2>&1
git -C "$WS2" remote add origin "$EXISTING_BARE"

cat > "$WS2/config.json" <<CONF
{
  "backup_repo": "$EXISTING_BARE",
  "commits_url": "https://example.com/commits",
  "git_user_name": "Test Bot",
  "git_email": "bot@test.com",
  "schedule_hour": 15,
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "$FAKE_CLAUDE",
      "include": ["CLAUDE.md"]
    }
  }
}
CONF

run_sync "$WS2" > "$WORK_DIR/sync8.log" 2>&1 || true

REMOTE_TREE=$(git -C "$EXISTING_BARE" ls-tree -r --name-only main 2>/dev/null || true)
assert_contains "unrelated history: backup data pushed" "data/claude/CLAUDE.md" "$REMOTE_TREE"
assert_contains "unrelated history: remote README preserved" "README.md" "$REMOTE_TREE"
assert_contains "unrelated history: merge logged" "merging before push" "$(cat "$WORK_DIR/sync8.log")"

echo ""

# ============================================================
echo "--- 12. Unpushed Commits Push Even With No File Changes ---"
# ============================================================

# The old early-exit on "nothing changed" stranded commits from a failed push
# forever while reporting "already up to date".
BEFORE=$(git -C "$EXISTING_BARE" log --oneline main 2>/dev/null | wc -l | tr -d ' ')
git -C "$WS2" -c user.email=test@test -c user.name=test commit --quiet --allow-empty \
  -m "manual commit that never got pushed"
run_sync "$WS2" > "$WORK_DIR/sync9.log" 2>&1 || true
AFTER=$(git -C "$EXISTING_BARE" log --oneline main 2>/dev/null | wc -l | tr -d ' ')

assert_eq "ahead-only: pushed without file changes" "$((BEFORE + 1))" "$AFTER"

# And the still-idempotent case must keep working
BEFORE=$(git -C "$EXISTING_BARE" log --oneline main 2>/dev/null | wc -l | tr -d ' ')
run_sync "$WS2" > "$WORK_DIR/sync10.log" 2>&1 || true
AFTER=$(git -C "$EXISTING_BARE" log --oneline main 2>/dev/null | wc -l | tr -d ' ')
assert_eq "ahead-only: in-sync run stays quiet" "$BEFORE" "$AFTER"
assert_contains "ahead-only: reports nothing changed" "Nothing changed" "$(cat "$WORK_DIR/sync10.log")"

echo ""

# ============================================================
# Helpers for the M0 tests below
# ============================================================

# new_workspace <name>: fresh bare remote + sync workspace with one claude
# source. Sets WS (workspace), WS_REMOTE (bare repo) and WS_SRC (source dir).
new_workspace() {
  local name="$1"
  WS="$WORK_DIR/$name"
  WS_REMOTE="$WORK_DIR/$name-remote.git"
  WS_SRC="$WORK_DIR/$name-src"
  mkdir -p "$WS" "$WS_SRC"
  echo "instructions" > "$WS_SRC/CLAUDE.md"
  git init --bare "$WS_REMOTE" -b main >/dev/null 2>&1
  git -C "$WS" init -b main >/dev/null 2>&1
  git -C "$WS" remote add origin "$WS_REMOTE"
  write_ws_config ""
}

# write_ws_config <extra top-level JSON lines>
write_ws_config() {
  cat > "$WS/config.json" <<CONF
{
  "backup_repo": "$WS_REMOTE",
  "commits_url": "https://example.com/commits",
  "git_user_name": "Test Bot",
  "git_email": "bot@test.com",
  "schedule_hour": 15,
  $1
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "$WS_SRC",
      "include": ["CLAUDE.md"]
    }
  }
}
CONF
}

remote_count() {
  git -C "$1" rev-list --count main 2>/dev/null || echo 0
}

echo ""

# ============================================================
echo "--- 13. Push Succeeds After Remote Gets a New Commit ---"
# ============================================================
# The README workflow commits to the backup repo after each push. The next
# sync used to be rejected because sync.sh never pulled first.

new_workspace "rebase"
run_sync "$WS" > "$WORK_DIR/rebase1.log" 2>&1

# Simulate the update-readme workflow committing on the remote
OTHER="$WORK_DIR/rebase-other"
git clone -q "$WS_REMOTE" "$OTHER"
echo "generated index" > "$OTHER/README.md"
git -C "$OTHER" add README.md
git -C "$OTHER" -c user.name=Bot -c user.email=bot@x commit -qm "docs: auto-update README from synced data"
git -C "$OTHER" push -q origin main

echo "changed after workflow" > "$WS_SRC/CLAUDE.md"
STATUS=0
run_sync "$WS" > "$WORK_DIR/rebase2.log" 2>&1 || STATUS=$?
assert_eq "second sync exits 0" "0" "$STATUS"
assert_contains "remote keeps the workflow commit" "auto-update README" "$(git -C "$WS_REMOTE" log --pretty=%s main)"
assert_eq "remote has the new sync content" "changed after workflow" "$(git -C "$WS_REMOTE" show main:data/claude/CLAUDE.md)"
assert_eq "workflow's README pulled locally" "generated index" "$(cat "$WS/README.md")"

echo ""

# ============================================================
echo "--- 14. Secret Scan Blocks Commit and Push ---"
# ============================================================

new_workspace "secrets"
run_sync "$WS" > "$WORK_DIR/secrets1.log" 2>&1
BEFORE_LOCAL=$(git -C "$WS" rev-list --count HEAD)
BEFORE_REMOTE=$(remote_count "$WS_REMOTE")

echo "api_key = FAKE_SECRET_abc123" >> "$WS_SRC/CLAUDE.md"
STATUS=0
run_sync "$WS" > "$WORK_DIR/secrets2.log" 2>&1 || STATUS=$?
assert_eq "sync fails when a secret is found" "1" "$STATUS"
assert_eq "no local commit with the secret" "$BEFORE_LOCAL" "$(git -C "$WS" rev-list --count HEAD)"
assert_eq "nothing pushed" "$BEFORE_REMOTE" "$(remote_count "$WS_REMOTE")"
assert_contains "explains the block" "possible secrets" "$(cat "$WORK_DIR/secrets2.log")"

echo "instructions, no secret" > "$WS_SRC/CLAUDE.md"
STATUS=0
run_sync "$WS" > "$WORK_DIR/secrets3.log" 2>&1 || STATUS=$?
assert_eq "sync recovers once the secret is gone" "0" "$STATUS"
assert_eq "clean change pushed" "$((BEFORE_REMOTE + 1))" "$(remote_count "$WS_REMOTE")"

echo ""

# ============================================================
echo "--- 15. Missing gitleaks Blocks Push; secret_scan false Opts Out ---"
# ============================================================

# A PATH with the tools sync.sh needs, and no gitleaks
MINI_BIN="$WORK_DIR/mini-bin"
mkdir -p "$MINI_BIN"
for tool in bash sh env git python3 rsync mktemp rm mkdir cat date dirname sed grep tr wc cp ls; do
  # Look tools up in the system dirs so wrappers earlier on PATH aren't linked
  resolved="$(PATH=/usr/bin:/bin:/usr/local/bin command -v "$tool" || command -v "$tool")"
  ln -sf "$resolved" "$MINI_BIN/$tool"
done

new_workspace "noleaks"
STATUS=0
PATH="$MINI_BIN" run_sync "$WS" > "$WORK_DIR/noleaks1.log" 2>&1 || STATUS=$?
assert_eq "sync fails without gitleaks" "1" "$STATUS"
assert_eq "nothing pushed without gitleaks" "0" "$(remote_count "$WS_REMOTE")"
assert_contains "says how to install gitleaks" "brew install gitleaks" "$(cat "$WORK_DIR/noleaks1.log")"

write_ws_config '"secret_scan": false,'
STATUS=0
PATH="$MINI_BIN" run_sync "$WS" > "$WORK_DIR/noleaks2.log" 2>&1 || STATUS=$?
assert_eq "secret_scan false skips the scan" "0" "$STATUS"
assert_eq "pushed with scan off" "1" "$(remote_count "$WS_REMOTE")"

echo ""

# ============================================================
echo "--- 16. Private-Repo Check Before Push ---"
# ============================================================
# The remote looks like a GitHub URL; git maps it to a local bare repo, and
# the gh stub answers whether it's private.

new_workspace "visibility"
GH_URL="https://github.com/tester/ai-backup.git"
git -C "$WS" remote set-url origin "$GH_URL"
git -C "$WS" config "url.$WS_REMOTE.insteadOf" "$GH_URL"

STATUS=0
STUB_GH_PRIVATE=false run_sync "$WS" > "$WORK_DIR/vis1.log" 2>&1 || STATUS=$?
assert_eq "sync fails when repo is public" "1" "$STATUS"
assert_eq "nothing pushed to a public repo" "0" "$(remote_count "$WS_REMOTE")"
assert_contains "names the public repo" "tester/ai-backup is public" "$(cat "$WORK_DIR/vis1.log")"

STATUS=0
STUB_GH_PRIVATE=true run_sync "$WS" > "$WORK_DIR/vis2.log" 2>&1 || STATUS=$?
assert_eq "sync succeeds when repo is private" "0" "$STATUS"
assert_eq "held commit pushed once private" "1" "$(remote_count "$WS_REMOTE")"

echo ""

# ============================================================
echo "--- 17. Setup Keeps an Existing config.json ---"
# ============================================================

FAKE_HOME="$WORK_DIR/setup-home"
mkdir -p "$FAKE_HOME/.claude" "$FAKE_HOME/.codex"

# new_setup_dir <name>: copy of the template with origin on the AiSyncing repo
new_setup_dir() {
  SD="$WORK_DIR/$1"
  SD_REMOTE="$WORK_DIR/$1-remote.git"
  mkdir -p "$SD"
  cp "$REPO_DIR/setup.sh" "$REPO_DIR/sync.sh" "$SD/"
  cp -R "$REPO_DIR/lib" "$SD/"
  git init --bare "$SD_REMOTE" -b main >/dev/null 2>&1
  git -C "$SD" init -b main >/dev/null 2>&1
  git -C "$SD" add -A
  git -C "$SD" -c user.name=T -c user.email=t@x commit -qm "template"
  git -C "$SD" remote add origin "https://github.com/DiegoSalazar/AiSyncing.git"
  git -C "$SD" config "url.$SD_REMOTE.insteadOf" "https://github.com/tester/ai-backup.git"
}

run_setup() {
  # Four prompts: repo name, git name, git email, schedule hour (Enter = default)
  printf '%s\n' "$@" | HOME="$FAKE_HOME" AISYNCING_SKIP_INSTALL=1 bash "$SD/setup.sh"
}

# Fresh setup writes valid JSON, even with a quote in the name
new_setup_dir "setup-fresh"
STATUS=0
run_setup "" 'Dee "D" Salazar' "dee@example.com" "9" > "$WORK_DIR/setup1.log" 2>&1 || STATUS=$?
assert_eq "fresh setup exits 0" "0" "$STATUS"
read_sd() { python3 -c "import json,sys; c=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))" "$SD/config.json" "$1"; }
assert_eq "fresh: name with quotes kept" 'Dee "D" Salazar' "$(read_sd 'c["git_user_name"]')"
assert_eq "fresh: schedule from prompt" "9" "$(read_sd 'c["schedule_hour"]')"
assert_eq "fresh: detected claude enabled" "True" "$(read_sd 'c["sources"]["claude"]["enabled"]')"
assert_eq "fresh: undetected gemini disabled" "False" "$(read_sd 'c["sources"]["gemini"]["enabled"]')"
assert_contains "fresh: first backup pushed" "sync(" "$(git -C "$SD_REMOTE" log -1 --pretty=%s main 2>&1)"

# Re-running setup keeps custom sources, include lists and extra keys
new_setup_dir "setup-rerun"
cat > "$SD/config.json" <<'CONF'
{
  "backup_repo": "https://github.com/tester/ai-backup.git",
  "commits_url": "https://github.com/tester/ai-backup/commits/main",
  "git_user_name": "Custom Name",
  "git_email": "custom@example.com",
  "schedule_hour": 7,
  "secret_scan": true,
  "custom_key": "keep me",
  "sources": {
    "claude": {
      "enabled": false,
      "source_dir": "~/.claude",
      "include": ["CLAUDE.md", "my-custom-dir/**"]
    },
    "windsurf": {
      "enabled": true,
      "source_dir": "~/.codeium/windsurf",
      "include": ["memories/**"]
    }
  }
}
CONF
STATUS=0
run_setup "" "" "" "" > "$WORK_DIR/setup2.log" 2>&1 || STATUS=$?
assert_eq "re-run setup exits 0" "0" "$STATUS"
# shellcheck disable=SC2088
assert_eq "rerun: custom source kept" "~/.codeium/windsurf" "$(read_sd 'c["sources"]["windsurf"]["source_dir"]')"
assert_eq "rerun: custom include list kept" '["CLAUDE.md", "my-custom-dir/**"]' "$(read_sd 'json.dumps(c["sources"]["claude"]["include"])')"
assert_eq "rerun: disabled source stays disabled" "False" "$(read_sd 'c["sources"]["claude"]["enabled"]')"
assert_eq "rerun: extra key kept" "keep me" "$(read_sd 'c["custom_key"]')"
assert_eq "rerun: git email default from config" "custom@example.com" "$(read_sd 'c["git_email"]')"
assert_eq "rerun: schedule default from config" "7" "$(read_sd 'c["schedule_hour"]')"
assert_eq "rerun: new built-in tool added" "True" "$(read_sd 'c["sources"]["codex"]["enabled"]')"
assert_file_exists "rerun: previous config backed up" "$SD/config.json.bak"
assert_contains "rerun: says config was kept" "Kept your existing config.json" "$(cat "$WORK_DIR/setup2.log")"

# Setup refuses a public backup repo
new_setup_dir "setup-public"
STATUS=0
STUB_GH_PRIVATE=false run_setup "" "N" "n@example.com" "" > "$WORK_DIR/setup3.log" 2>&1 || STATUS=$?
assert_eq "setup fails on a public repo" "1" "$STATUS"
assert_eq "setup pushed nothing to a public repo" "0" "$(remote_count "$SD_REMOTE")"

echo ""

# ============================================================
echo "--- 18. Shared Memory: Cascade, Duplicates, Review ---"
# ============================================================

MEM_STORE="$WORK_DIR/mem-store"
MEM_HOME="$WORK_DIR/mem-home"
mkdir -p "$MEM_STORE" "$MEM_HOME"
export AISYNC_MACHINE_ID="m-test01"

mem() {
  AISYNCING_REPO_DIR="$MEM_STORE" bash "$REPO_DIR/memory.sh" "$@"
}

# Two project repos with remotes written in different URL forms
make_repo() {
  local dir="$1" remote="$2"
  mkdir -p "$dir"
  git -C "$dir" init -b main >/dev/null 2>&1
  [ -n "$remote" ] && git -C "$dir" remote add origin "$remote"
  return 0
}
PROJ_A="$WORK_DIR/proj-a"
PROJ_B="$WORK_DIR/proj-b"
make_repo "$PROJ_A" "git@github.com:Diego/Proj-A.git"
make_repo "$PROJ_B" "https://github.com/diego/proj-b"
mkdir -p "$PROJ_A/src/deep"

# Level is decided by where the session runs
WHERE_HOME=$(mem where --dir "$MEM_HOME")
assert_contains "where: outside a repo is level you" "level: you" "$WHERE_HOME"
assert_contains "where: outside a repo reads only global" "reads: global" "$WHERE_HOME"
WHERE_A=$(mem where --dir "$PROJ_A/src/deep")
assert_contains "where: subfolder of a repo is level project" "level: project" "$WHERE_A"
assert_contains "where: ssh remote normalized to repo id" "repo_id: github.com-diego-proj-a" "$WHERE_A"
assert_contains "where: project reads project then global" "reads: project:github.com-diego-proj-a > global" "$WHERE_A"
assert_contains "where: https remote normalized the same way" "repo_id: github.com-diego-proj-b" "$(mem where --dir "$PROJ_B")"

# Nested repo is its own project
make_repo "$PROJ_A/vendor/inner" "https://github.com/other/inner.git"
assert_contains "where: nested repo wins over outer repo" "repo_id: github.com-other-inner" "$(mem where --dir "$PROJ_A/vendor/inner")"

# Repo with no remote falls back to its first commit
NOREMOTE="$WORK_DIR/proj-noremote"
make_repo "$NOREMOTE" ""
git -C "$NOREMOTE" -c user.name=T -c user.email=t@example.com commit --allow-empty -m init >/dev/null 2>&1
FIRST=$(git -C "$NOREMOTE" rev-list --max-parents=0 HEAD | cut -c1-12)
assert_contains "where: no remote uses first commit" "repo_id: root-$FIRST" "$(mem where --dir "$NOREMOTE")"

# Adding: yours are active at once, AI tools' wait for review
OUT=$(mem add "Keep commit messages short." --kind preference --dir "$MEM_HOME")
assert_contains "add: manual memory at home is active" "global active" "$OUT"
GLOBAL_ID=$(echo "$OUT" | awk '{print $2}')
assert_file_exists "add: stored under memory/global" "$MEM_STORE/memory/global/$GLOBAL_ID.md"
assert_eq "add: id is a 26-char ULID" "26" "${#GLOBAL_ID}"
assert_contains "add: trust you" "trust: you" "$(cat "$MEM_STORE/memory/global/$GLOBAL_ID.md")"

OUT=$(mem add "Run tests with pnpm test, never npm test." --tool claude-code --origin "projects/x/memory/feedback_tests.md" --dir "$PROJ_A")
assert_contains "add: AI tool memory in a repo is pending" "project:github.com-diego-proj-a pending" "$OUT"
PNPM_ID=$(echo "$OUT" | awk '{print $2}')
PNPM_FILE="$MEM_STORE/memory/projects/github.com-diego-proj-a/$PNPM_ID.md"
assert_file_exists "add: stored under memory/projects/<repo-id>" "$PNPM_FILE"
assert_contains "add: provenance tool" "source_tool: claude-code" "$(cat "$PNPM_FILE")"
assert_contains "add: provenance machine" "source_machine: m-test01" "$(cat "$PNPM_FILE")"
assert_contains "add: trust local" "trust: local" "$(cat "$PNPM_FILE")"

OUT=$(mem add "Prefers dark mode." --tool chatgpt --dir "$MEM_HOME")
assert_contains "add: cloud memory is pending" "global pending" "$OUT"
CLOUD_FILE="$MEM_STORE/memory/global/$(echo "$OUT" | awk '{print $2}').md"
assert_contains "add: trust cloud" "trust: cloud" "$(cat "$CLOUD_FILE")"

# Exact duplicates fold instead of adding a file
OUT=$(mem add "run tests with   pnpm test, never npm test" --tool codex --dir "$PROJ_A")
assert_contains "dup: same text from another tool folds" "folded $PNPM_ID" "$OUT"
assert_eq "dup: still one project memory" "1" "$(find "$MEM_STORE/memory/projects/github.com-diego-proj-a" -name '*.md' | wc -l | tr -d ' ')"
assert_contains "dup: sighting recorded" "  - codex@m-test01" "$(cat "$PNPM_FILE")"
assert_contains "dup: still pending, agreement adds no trust" "status: pending" "$(cat "$PNPM_FILE")"

OUT=$(mem add "Keep commit messages short" --tool cursor --dir "$PROJ_B")
assert_contains "dup: project copy of your memory folds into yours" "folded $GLOBAL_ID global" "$OUT"
assert_file_not_exists "dup: no project folder created for the copy" "$MEM_STORE/memory/projects/github.com-diego-proj-b"

# Reading: most specific first, approved only by default
mem add "Use Tailwind for styling." --dir "$PROJ_A" >/dev/null
LIST_A=$(mem list --dir "$PROJ_A")
assert_eq "list: project memory comes first" "project" "$(echo "$LIST_A" | head -1 | cut -f1)"
assert_eq "list: your memory comes after" "you" "$(echo "$LIST_A" | tail -1 | cut -f1)"
assert_eq "list: pending hidden by default" "0" "$(echo "$LIST_A" | grep -c pnpm || true)"
assert_contains "list --pending shows pending, labeled" "[pending]" "$(mem list --dir "$PROJ_A" --pending)"
assert_eq "list: home never sees project memories" "0" "$(mem list --dir "$MEM_HOME" --pending | grep -c '^project' || true)"
assert_eq "list: other repo never sees proj-a" "0" "$(mem list --dir "$PROJ_B" --pending | grep -c -e Tailwind -e pnpm || true)"

# Review: approve and retire
mem approve "$PNPM_ID" >/dev/null
assert_contains "approve: becomes active" "status: active" "$(cat "$PNPM_FILE")"
assert_contains "approve: trust becomes you" "trust: you" "$(cat "$PNPM_FILE")"
assert_contains "approve: now listed" "pnpm test" "$(mem list --dir "$PROJ_A")"
mem retire "$PNPM_ID" >/dev/null
assert_eq "retire: no longer listed" "0" "$(mem list --dir "$PROJ_A" --pending | grep -c pnpm || true)"
OUT=$(mem add "Run tests with pnpm test, never npm test." --tool codex --dir "$PROJ_A")
assert_contains "retire: same text later is a new pending memory" "pending" "$OUT"

# Expired memories drop out
mem add "Node 18 until the upgrade." --valid-until 2000-01-01 --dir "$PROJ_A" >/dev/null
assert_eq "valid_until: expired memory hidden" "0" "$(mem list --dir "$PROJ_A" | grep -c 'Node 18' || true)"

# Guards
STATUS=0
mem add "token is FAKE_SECRET_abc123" --dir "$MEM_HOME" > "$WORK_DIR/mem-secret.log" 2>&1 || STATUS=$?
assert_eq "secret: add refused" "3" "$STATUS"
assert_eq "secret: nothing written" "0" "$(grep -rl FAKE_SECRET_ "$MEM_STORE/memory" | wc -l | tr -d ' ')"
STATUS=0
mem add "$(printf 'x%.0s' $(seq 1 501))" --dir "$MEM_HOME" > /dev/null 2>&1 || STATUS=$?
assert_eq "size: over 500 characters refused" "2" "$STATUS"
STATUS=0
mem add "A rule" --kind gossip --dir "$MEM_HOME" > /dev/null 2>&1 || STATUS=$?
assert_eq "kind: unknown kind refused" "2" "$STATUS"

# A file left with git conflict markers is skipped, not shown
CONFLICT="$MEM_STORE/memory/global/01CONFLICT0000000000000000.md"
printf -- '---\nid: 01CONFLICT0000000000000000\nscope: global\nstatus: active\n---\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> other\n' > "$CONFLICT"
assert_eq "conflict: file with markers left out" "0" "$(mem list --dir "$MEM_HOME" | grep -c CONFLICT || true)"
rm -f "$CONFLICT"

# sync.sh scans memory/ before committing
new_workspace "mem-sync"
run_sync "$WS" > "$WORK_DIR/memsync1.log" 2>&1
mkdir -p "$WS/memory/global"
echo "key FAKE_SECRET_zzz" > "$WS/memory/global/01HANDEDIT00000000000000000.md"
STATUS=0
run_sync "$WS" > "$WORK_DIR/memsync2.log" 2>&1 || STATUS=$?
assert_eq "sync: secret in memory/ blocks the sync" "1" "$STATUS"
assert_contains "sync: says it was memory" "possible secret in memory" "$(cat "$WORK_DIR/memsync2.log")"

unset AISYNC_MACHINE_ID
echo ""

# ============================================================
STATUS=0
mem add --tool codex "FAKE_SECRET_late" --dir "$MEM_HOME" >/dev/null 2>&1 || STATUS=$?
assert_eq "option order cannot skip secret check" "3" "$STATUS"
STATUS=0
mem add "invalid scope" --scope project:../other >/dev/null 2>&1 || STATUS=$?
assert_eq "reject invalid scope" "2" "$STATUS"
new_workspace "private-memory"
MEM_STORE="$WS"
LOCAL_ID=$(mem add "Private local note" --scope global --local | awk '{print $2}')
assert_contains "local memory available" "Private local note" "$(mem list --dir "$MEM_HOME")"
assert_contains "local record inspectable" "sync: local" "$(mem show "$LOCAL_ID")"
run_sync "$WS" > "$WORK_DIR/local.log" 2>&1
assert_eq "local memory never enters the remote tree" "" "$(git -C "$WS_REMOTE" ls-tree -r --name-only main -- memory/)"
mem retire "$LOCAL_ID" >/dev/null
assert_eq "retired local memory hidden" "" "$(mem list --dir "$MEM_HOME")"

# Protect retries, alternate push destinations and unrelated private files.
new_workspace "guardrails"
echo "stay here" > "$WS/private.txt"
echo "stay here" > "$WS/config.json.bak"
STATUS=0
STUB_BLOCK_HISTORY=yes run_sync "$WS" > "$WORK_DIR/history.log" 2>&1 || STATUS=$?
assert_eq "history scan failure stops push" "1" "$STATUS"
assert_eq "history scan failure leaves remote empty" "0" "$(remote_count "$WS_REMOTE")"
assert_eq "unrelated files and old config are never staged" "" "$(git -C "$WS" ls-files -- private.txt config.json.bak)"
git -C "$WS" remote set-url --push origin https://github.com/tester/alternate.git
git -C "$WS" config http.proxy http://127.0.0.1:9
STATUS=0
STUB_GH_PRIVATE=false run_sync "$WS" > "$WORK_DIR/pushurl.log" 2>&1 || STATUS=$?
assert_eq "alternate public push URL rejected" "1" "$STATUS"
assert_contains "checks effective push URL" "tester/alternate is public" "$(cat "$WORK_DIR/pushurl.log")"

new_workspace "conflict"
run_sync "$WS" > "$WORK_DIR/first.log" 2>&1
git clone -q "$WS_REMOTE" "$WORK_DIR/second"
echo "edited elsewhere" > "$WORK_DIR/second/data/claude/CLAUDE.md"
git -C "$WORK_DIR/second" -c user.name=Bot -c user.email=bot@x commit -qam "second laptop"
git -C "$WORK_DIR/second" push -q origin main
echo "edited here" > "$WS_SRC/CLAUDE.md"
STATUS=0
run_sync "$WS" > "$WORK_DIR/conflict.log" 2>&1 || STATUS=$?
assert_eq "conflict requires manual review" "1" "$STATUS"
assert_eq "remote edit survives" "edited elsewhere" "$(git -C "$WS_REMOTE" show main:data/claude/CLAUDE.md)"
assert_eq "local edit survives" "edited here" "$(git -C "$WS" show HEAD:data/claude/CLAUDE.md)"

# Summary
# ============================================================
echo "==========================="
TOTAL=$((PASS + FAIL))
echo "Tests: $TOTAL | Pass: $PASS | Fail: $FAIL"

if [ "$FAIL" -gt 0 ]; then
  printf '%b\n' "${RED}FAILED${NC}"
  exit 1
else
  printf '%b\n' "${GREEN}ALL PASSED${NC}"
  exit 0
fi
