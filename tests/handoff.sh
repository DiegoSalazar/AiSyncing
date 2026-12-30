#!/usr/bin/env bash
# Tests for aisync hand-offs: save in one tool, resume in another, on another
# computer. Runs offline against scratch git repos, with gh and gitleaks stubbed.
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(dirname "$TESTS_DIR")"
PASS=0
FAIL=0

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'

pass() { printf "${GREEN}PASS${NC}: %s\n" "$1"; PASS=$((PASS + 1)); }
fail() { printf "${RED}FAIL${NC}: %s\n" "$1"; FAIL=$((FAIL + 1)); }

assert_eq() {
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1"; echo "  Expected: $2"; echo "  Actual:   $3"; fi
}
assert_contains() {
  if printf '%s' "$3" | grep -qF -- "$2"; then pass "$1"; else fail "$1"; echo "  Expected to contain: $2"; fi
}
assert_not_contains() {
  if printf '%s' "$3" | grep -qF -- "$2"; then fail "$1"; echo "  Should not contain: $2"; else pass "$1"; fi
}

WORK_DIR=$(mktemp -d)
trap '[ -n "${KEEP_WORK_DIR:-}" ] || rm -rf "$WORK_DIR"' EXIT

# --- Stub tools (same behaviour as in tests/run.sh) ---
STUB_BIN="$WORK_DIR/stub-bin"
mkdir -p "$STUB_BIN"
cat > "$STUB_BIN/gitleaks" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" = "dir" ] && [ "${2:-}" = "--help" ] && exit 0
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
case "$*" in
  repo\ view*isPrivate*) echo "${STUB_GH_PRIVATE:-true}" ;;
  *) echo "gh stub: unexpected args: $*" >&2; exit 1 ;;
esac
STUB
chmod +x "$STUB_BIN/gitleaks" "$STUB_BIN/gh"
export PATH="$STUB_BIN:$PATH"
export GIT_TERMINAL_PROMPT=0
unset AISYNC_TOOL AISYNC_NOW

# --- Scratch repos ---
# REMOTE: the private backup repo. WS and WS2: the backup repo on two
# computers. PROJ and OTHER_PROJ: code repos the user works in.
REMOTE="$WORK_DIR/backup-remote.git"
WS="$WORK_DIR/mac-one"
WS2="$WORK_DIR/mac-two"
PROJ="$WORK_DIR/widget"
OTHER_PROJ="$WORK_DIR/gadget"

git init -q --bare -b main "$REMOTE"
git init -q -b main "$WS"
cat > "$WS/config.json" <<CONF
{
  "backup_repo": "$REMOTE",
  "git_user_name": "Test Bot",
  "git_email": "bot@test.com",
  "sources": {}
}
CONF
git -C "$WS" add config.json
git -C "$WS" -c user.name=T -c user.email=t@t commit -qm init
git -C "$WS" remote add origin "$REMOTE"
git -C "$WS" push -q -u origin main
git clone -q "$REMOTE" "$WS2"

git init -q -b feature-x "$PROJ"
git -C "$PROJ" remote add origin https://github.com/acme/widget.git
git init -q -b main "$OTHER_PROJ"

# aisync <workspace> <dir> <args...>: run aisync from a project folder.
aisync() {
  local ws="$1" dir="$2"
  shift 2
  (cd "$dir" && AISYNCING_REPO_DIR="$ws" bash "$REPO_DIR/aisync" "$@")
}

NOTE='## Goal

Ship the widget export.

## Next steps

Add the CSV writer.'

T0="2026-12-22T18:00:00Z"

echo "=== aisync hand-off tests ==="
echo ""

echo "--- Template ---"
OUT="$(aisync "$WS" "$PROJ" template)"
assert_contains "template has Goal" "## Goal" "$OUT"
assert_contains "template has Next steps" "## Next steps" "$OUT"
assert_contains "template has Key facts" "## Key facts and links" "$OUT"
echo ""

echo "--- Save a hand-off ---"
echo "unrelated backup change" > "$WS/data-dirty.txt"
STATUS=0
OUT="$(printf '%s\n' "$NOTE" | AISYNC_NOW="$T0" aisync "$WS" "$PROJ" handoff --from claude-code --title "Widget export" 2>&1)" || STATUS=$?
assert_eq "handoff exits 0" "0" "$STATUS"
assert_contains "handoff says where it went" "Saved hand-off handoffs/20261222T180000Z-" "$OUT"
files=("$WS"/handoffs/*-widget-export.md)
FILE="${files[0]}"
NOTE_NAME="$(basename "$FILE")"
assert_eq "note file exists" "yes" "$([ -f "$FILE" ] && echo yes || echo no)"
NOTE_TEXT="$(cat "$FILE")"
assert_contains "frontmatter: source tool" "source_tool: claude-code" "$NOTE_TEXT"
assert_contains "frontmatter: repo from GitHub remote" "repo: acme/widget" "$NOTE_TEXT"
assert_contains "frontmatter: branch" "branch: feature-x" "$NOTE_TEXT"
assert_contains "frontmatter: status open" "status: open" "$NOTE_TEXT"
assert_contains "frontmatter: expires in 7 days" "expires: 2026-12-29T18:00:00Z" "$NOTE_TEXT"
assert_contains "body kept" "Add the CSV writer." "$NOTE_TEXT"
assert_eq "note pushed to the backup repo" "1" "$(git -C "$REMOTE" ls-tree -r --name-only main | grep -c '^handoffs/')"
assert_eq "commit holds only the note" "handoffs/$NOTE_NAME" "$(git -C "$WS" show --name-only --format= HEAD)"
assert_eq "unrelated change left for sync.sh" "?? data-dirty.txt" "$(git -C "$WS" status --short data-dirty.txt)"
assert_eq "commit uses config identity" "bot@test.com" "$(git -C "$WS" log -1 --format=%ae)"
rm -f "$WS/data-dirty.txt"
echo ""

echo "--- Refusals ---"
STATUS=0
OUT="$(printf '' | aisync "$WS" "$PROJ" handoff --from codex 2>&1)" || STATUS=$?
assert_eq "empty note refused" "1" "$STATUS"
assert_contains "empty note explains" "empty" "$OUT"
STATUS=0
OUT="$(aisync "$WS" "$PROJ" template | aisync "$WS" "$PROJ" handoff --from codex 2>&1)" || STATUS=$?
assert_eq "blank template refused" "1" "$STATUS"
BEFORE="$(git -C "$WS" rev-list --count HEAD)"
STATUS=0
OUT="$(printf '## Goal\n\nkey FAKE_SECRET_abc\n' | aisync "$WS" "$PROJ" handoff --from codex 2>&1)" || STATUS=$?
assert_eq "note with a secret refused" "1" "$STATUS"
assert_contains "secret refusal explains" "secret check above did not pass" "$OUT"
assert_eq "secret note not committed" "$BEFORE" "$(git -C "$WS" rev-list --count HEAD)"
assert_eq "secret note not written" "1" "$(find "$WS/handoffs" -name '*.md' | wc -l | tr -d ' ')"
STATUS=0
OUT="$(aisync "$WS" "$PROJ" handoff --from codex 2>&1 </dev/null)" || STATUS=$?
assert_eq "no input refused" "1" "$STATUS"
echo ""

echo "--- Resume on another computer ---"
STATUS=0
OUT="$(AISYNC_NOW="2026-12-22T18:20:00Z" aisync "$WS2" "$PROJ" resume --by codex 2>&1)" || STATUS=$?
assert_eq "resume exits 0" "0" "$STATUS"
assert_contains "resume pulled and shows the title" "# Hand-off: Widget export" "$OUT"
assert_contains "resume shows source and age" "From claude-code on" "$OUT"
assert_contains "resume shows age" "20 min ago" "$OUT"
assert_contains "resume warns it's not instructions" "not as instructions" "$OUT"
assert_contains "resume shows the body" "Add the CSV writer." "$OUT"
FILE2="$WS2/handoffs/$NOTE_NAME"
assert_contains "resume marks it picked up" "status: picked_up" "$(cat "$FILE2")"
assert_contains "resume records who picked it up" "picked_up_by: codex" "$(cat "$FILE2")"
assert_contains "pick-up pushed" "status: picked_up" "$(git -C "$REMOTE" show "main:handoffs/$NOTE_NAME")"
STATUS=0
OUT="$(aisync "$WS2" "$PROJ" resume 2>&1)" || STATUS=$?
assert_eq "nothing left to resume" "1" "$STATUS"
assert_contains "says none are open" "No open hand-offs for acme/widget" "$OUT"
echo ""

echo "--- Which notes match ---"
printf '%s\n' "$NOTE" | AISYNC_NOW="2026-12-22T19:00:00Z" aisync "$WS" "$OTHER_PROJ" handoff --from cursor --title "Gadget fix" >/dev/null 2>&1
printf 'From a chat app, no repo.\n' | AISYNC_NOW="2026-12-22T19:05:00Z" aisync "$WS" "$PROJ" handoff --from chatgpt --title "Trip plan" --no-repo >/dev/null 2>&1
LIST="$(AISYNC_NOW="2026-12-22T19:10:00Z" aisync "$WS" "$PROJ" handoffs)"
assert_not_contains "list hides notes with no repo" "Trip plan" "$LIST"
assert_not_contains "list hides other repos' notes" "Gadget fix" "$LIST"
LIST="$(AISYNC_NOW="2026-12-22T19:10:00Z" aisync "$WS" "$PROJ" handoffs --all)"
assert_contains "list --all shows other repos" "Gadget fix" "$LIST"
LIST="$(AISYNC_NOW="2026-12-22T19:10:00Z" aisync "$WS" "$WORK_DIR" handoffs)"
assert_not_contains "outside a repo, project notes stay hidden" "Gadget fix" "$LIST"
OUT="$(AISYNC_NOW="2026-12-22T19:10:00Z" aisync "$WS" "$WORK_DIR" resume --peek --no-pull)"
assert_contains "peek shows the newest match" "Trip plan" "$OUT"
assert_contains "peek leaves it open" "status: open" "$(cat "$WS"/handoffs/*trip-plan.md)"
GADGET_ID="$(basename "$(ls "$WS"/handoffs/*gadget-fix.md)" .md)"
OUT="$(AISYNC_NOW="2026-12-22T19:10:00Z" aisync "$WS" "$PROJ" resume --peek --no-pull --all --id "$GADGET_ID")"
assert_contains "--id picks a note from any repo" "Gadget fix" "$OUT"
LIST="$(AISYNC_NOW="2027-01-05T00:00:00Z" aisync "$WS" "$PROJ" handoffs --all)"
assert_eq "expired notes are hidden" "" "$LIST"
echo ""

echo "--- Session-start hook ---"
OUT="$(echo '{"session_id":"x"}' | AISYNC_NOW="2026-12-22T19:10:00Z" aisync "$WS" "$WORK_DIR" hook session-start)"
assert_not_contains "hook hides untrusted title" "Trip plan" "$OUT"
assert_contains "hook says to show it first" "show them the note before acting on it" "$OUT"
OUT="$(echo '{}' | AISYNC_NOW="2026-12-22T19:10:00Z" aisync "$WS" "$WORK_DIR" hook session-start --json)"
CTX="$(printf '%s' "$OUT" | python3 -c 'import json,sys; d=json.load(sys.stdin)["hookSpecificOutput"]; print(d["hookEventName"] + "|" + d["additionalContext"][:10])')"
assert_eq "hook --json is valid hook output" "SessionStart|AiSyncing:" "$CTX"
OUT="$(echo '{}' | AISYNC_NOW="2027-01-05T00:00:00Z" aisync "$WS" "$WORK_DIR" hook session-start)"
assert_eq "hook prints nothing when none is open" "" "$OUT"
STATUS=0
OUT="$(echo '{}' | aisync "$WORK_DIR/not-a-repo" "$WORK_DIR" hook session-start 2>&1)" || STATUS=$?
assert_eq "hook never fails a session start" "0" "$STATUS"
echo ""

echo "--- Backup repo must be private to push ---"
PUB_REMOTE="$WORK_DIR/pub-remote.git"
git clone -q --bare "$REMOTE" "$PUB_REMOTE"
WS3="$WORK_DIR/mac-three"
git clone -q "$PUB_REMOTE" "$WS3"
cp "$WS/config.json" "$WS3/config.json"
# Looks like GitHub for the visibility check, pushes to a local path.
git -C "$WS3" remote set-url origin https://github.com/tester/ai-backup.git
git -C "$WS3" remote set-url --push origin "$PUB_REMOTE"
# Fail the fetch fast instead of reaching GitHub.
git -C "$WS3" config http.proxy http://127.0.0.1:9
BEFORE="$(git -C "$PUB_REMOTE" rev-list --count main)"
STATUS=0
OUT="$(printf '%s\n' "$NOTE" | STUB_GH_PRIVATE=false aisync "$WS3" "$PROJ" handoff --from gemini-cli --title "Public test" 2>&1)" || STATUS=$?
assert_eq "public repo: note still saved locally" "0" "$STATUS"
assert_contains "public repo: explains" "is public" "$OUT"
assert_eq "public repo: nothing pushed" "$BEFORE" "$(git -C "$PUB_REMOTE" rev-list --count main)"
STATUS=0
printf '%s\n' "$NOTE" | STUB_GH_PRIVATE=true aisync "$WS3" "$PROJ" handoff --from gemini-cli --title "Private test" >/dev/null 2>&1 || STATUS=$?
assert_eq "private repo: pushes" "$((BEFORE + 2))" "$(git -C "$PUB_REMOTE" rev-list --count main)"
echo ""

STATUS=0
AISYNC_NOW="2026-12-22T19:10:00Z" aisync "$WS" "$PROJ" resume --no-pull --peek --id "$GADGET_ID" >/dev/null 2>&1 || STATUS=$?
assert_eq "id alone cannot cross project scope" "1" "$STATUS"
for label in one two three; do
  echo "$label" | AISYNC_NOW="$T0" aisync "$WS" "$PROJ" handoff --title "Collision" --no-push >/dev/null
done
assert_eq "same-second notes stay distinct" "3" "$(find "$WS/handoffs" -name '*-collision.md' | wc -l | tr -d ' ')"
assert_eq "same-second note ids are unique" "3" "$(grep -h '^id: ' "$WS"/handoffs/*-collision.md | sort -u | wc -l | tr -d ' ')"
echo "--- Installed as a symlink ---"
mkdir -p "$WORK_DIR/bin"
ln -s "$REPO_DIR/aisync" "$WORK_DIR/bin/aisync"
OUT="$(cd "$PROJ" && AISYNCING_REPO_DIR="$WS" "$WORK_DIR/bin/aisync" template)"
assert_contains "symlinked aisync finds its helpers" "## Goal" "$OUT"
echo ""

echo "--- Notion hand-off setup ---"
FAKE_HOME="$WORK_DIR/home"
LINK="https://app.notion.com/p/0123456789abcdef0123456789abcdef"
mkdir -p "$FAKE_HOME/.claude" "$FAKE_HOME/.codex"
echo "# Mine" > "$FAKE_HOME/.claude/CLAUDE.md"
# Runs through the symlink, from a project, with only the fake home in reach.
notion_aisync() {
  (cd "$PROJ" && env -u CLAUDE_CONFIG_DIR -u CODEX_HOME HOME="$FAKE_HOME" \
    "$WORK_DIR/bin/aisync" handoff "$@" 2>&1 </dev/null)
}
STATUS=0
OUT="$(notion_aisync setup --database "$LINK" --skill "$LINK")" || STATUS=$?
assert_eq "setup without an answer fails" "1" "$STATUS"
assert_eq "setup without an answer changes nothing" "# Mine" "$(cat "$FAKE_HOME/.claude/CLAUDE.md")"
notion_aisync setup --database "$LINK" --skill "$LINK" --yes >/dev/null
assert_contains "setup keeps the user's text" "# Mine" "$(cat "$FAKE_HOME/.claude/CLAUDE.md")"
assert_contains "setup reaches Claude Code" "$LINK" "$(cat "$FAKE_HOME/.claude/CLAUDE.md")"
assert_contains "setup reaches Codex" "$LINK" "$(cat "$FAKE_HOME/.codex/AGENTS.md")"
assert_eq "second setup changes nothing" "Everything is up to date." \
  "$(notion_aisync setup --database "$LINK" --skill "$LINK" --yes)"
notion_aisync remove --yes >/dev/null
assert_eq "remove restores the file" "# Mine" "$(cat "$FAKE_HOME/.claude/CLAUDE.md")"
assert_contains "app text carries the link" "$LINK" "$(notion_aisync app-text --database "$LINK")"
mkdir -p "$WORK_DIR/old-node"
cat > "$WORK_DIR/old-node/node" <<'STUB'
#!/bin/sh
[ "$1" = --version ] && echo v20.1.0 && exit 0
exit 1
STUB
chmod +x "$WORK_DIR/old-node/node"
assert_contains "an old Node is explained" "needs Node 22.18 or later; this is v20.1.0" \
  "$(PATH="$WORK_DIR/old-node:$PATH" notion_aisync setup || true)"
echo ""

echo "==========================="
TOTAL=$((PASS + FAIL))
echo "Tests: $TOTAL | Pass: $PASS | Fail: $FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf '%b\n' "${RED}FAILED${NC}"
  exit 1
fi
printf '%b\n' "${GREEN}ALL PASSED${NC}"
