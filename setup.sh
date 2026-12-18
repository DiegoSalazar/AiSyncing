#!/usr/bin/env bash
# Interactive setup: creates a private backup repo, writes config, and installs daily sync.
# Safe to re-run: an existing config.json is kept, and its values become the defaults.
# Set AISYNCING_SKIP_INSTALL=1 to skip building the notifier and installing the
# LaunchAgent (used by the test suite).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CONFIG="$SCRIPT_DIR/config.json"

# shellcheck source=lib/safety.sh
source "$SCRIPT_DIR/lib/safety.sh"

# Prints a top-level value from the existing config.json, or nothing.
existing_config() {
  [ -f "$CONFIG" ] || return 0
  python3 -c "
import json, sys
with open(sys.argv[1]) as f:
    v = json.load(f).get(sys.argv[2], '')
print(v)
" "$CONFIG" "$1" 2>/dev/null || true
}

echo "=== AI Syncing Setup ==="
echo ""
echo "Automatic daily backups of your AI tool memories, configs, and instruction files."
echo ""

# --- Prerequisites ---
for cmd in gh git python3 rsync gitleaks; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "Error: $cmd is required but not found."
    [ "$cmd" = "gitleaks" ] && echo "It checks each backup for secrets before it's pushed. Install it with: brew install gitleaks"
    exit 1
  fi
done

if [ -f "$CONFIG" ]; then
  echo "Found an existing config.json. Its values are the defaults below, and its sources are kept."
  echo ""
fi

if ! gh auth status &>/dev/null 2>&1; then
  echo "Error: Not authenticated with GitHub. Run: gh auth login"
  exit 1
fi

GH_USER=$(gh api user --jq .login)
echo "GitHub user: $GH_USER"

# --- Backup repo ---
echo ""
EXISTING_REPO_URL="$(existing_config backup_repo)"
DEFAULT_REPO_NAME="ai-backup"
if [ -n "$EXISTING_REPO_URL" ]; then
  DEFAULT_REPO_NAME="$(basename "$EXISTING_REPO_URL" .git)"
fi
read -rp "Backup repo name [$DEFAULT_REPO_NAME]: " REPO_NAME
REPO_NAME="${REPO_NAME:-$DEFAULT_REPO_NAME}"
FULL_REPO="$GH_USER/$REPO_NAME"

if gh repo view "$FULL_REPO" &>/dev/null 2>&1; then
  echo "Repo $FULL_REPO already exists."
else
  echo "Creating private repo $FULL_REPO..."
  gh repo create "$REPO_NAME" --private --description "AI harness memory and config backup (powered by AiSyncing)"
  echo "Created."
fi

GH_PROTOCOL=$(gh config get git_protocol 2>/dev/null || true)
# gh does not always persist git_protocol, and the daily LaunchAgent has no TTY
# to answer an HTTPS credential prompt. Fall back to SSH when a key exists.
if [ -z "$GH_PROTOCOL" ]; then
  if compgen -G "$HOME/.ssh/id_*" >/dev/null; then
    GH_PROTOCOL=ssh
  else
    GH_PROTOCOL=https
  fi
fi
if [ "$GH_PROTOCOL" = "ssh" ]; then
  REPO_URL="git@github.com:${FULL_REPO}.git"
else
  REPO_URL="https://github.com/${FULL_REPO}.git"
fi
COMMITS_URL="https://github.com/${FULL_REPO}/commits/main"

# Backups hold memories and config, so never push them to a public repo.
check_repo_private "$REPO_URL" || exit 1

# --- Git identity ---
echo ""
DEFAULT_NAME="$(existing_config git_user_name)"
DEFAULT_EMAIL="$(existing_config git_email)"
[ -n "$DEFAULT_NAME" ] || DEFAULT_NAME=$(git config --global user.name 2>/dev/null || echo "")
[ -n "$DEFAULT_EMAIL" ] || DEFAULT_EMAIL=$(git config --global user.email 2>/dev/null || echo "")

read -rp "Git name [$DEFAULT_NAME]: " GIT_NAME
GIT_NAME="${GIT_NAME:-$DEFAULT_NAME}"

read -rp "Git email [$DEFAULT_EMAIL]: " GIT_EMAIL
GIT_EMAIL="${GIT_EMAIL:-$DEFAULT_EMAIL}"

# --- Detect AI tools ---
echo ""
echo "Detecting installed AI tools..."

CLAUDE_ENABLED=false
CODEX_ENABLED=false
GEMINI_ENABLED=false
CURSOR_ENABLED=false
LMSTUDIO_ENABLED=false

[ -d "$HOME/.claude" ] && CLAUDE_ENABLED=true
[ -d "$HOME/.codex" ]  && CODEX_ENABLED=true
[ -d "$HOME/.gemini" ] && GEMINI_ENABLED=true
[ -d "$HOME/.cursor" ] && CURSOR_ENABLED=true
[ -d "$HOME/.lmstudio/apps/bionic" ] && LMSTUDIO_ENABLED=true

echo ""
printf "  %s Claude Code  (~/.claude)\n" "$([ "$CLAUDE_ENABLED" = true ] && echo '[x]' || echo '[ ]')"
printf "  %s OpenAI Codex (~/.codex)\n"  "$([ "$CODEX_ENABLED"  = true ] && echo '[x]' || echo '[ ]')"
printf "  %s Gemini CLI   (~/.gemini)\n" "$([ "$GEMINI_ENABLED" = true ] && echo '[x]' || echo '[ ]')"
printf "  %s Cursor       (~/.cursor)\n" "$([ "$CURSOR_ENABLED" = true ] && echo '[x]' || echo '[ ]')"
printf "  %s LM Studio    (~/.lmstudio)\n" "$([ "$LMSTUDIO_ENABLED" = true ] && echo '[x]' || echo '[ ]')"
echo ""

# --- Schedule ---
DEFAULT_HOUR="$(existing_config schedule_hour)"
DEFAULT_HOUR="${DEFAULT_HOUR:-15}"
read -rp "Daily sync hour (0-23) [$DEFAULT_HOUR]: " SCHEDULE_HOUR
SCHEDULE_HOUR="${SCHEDULE_HOUR:-$DEFAULT_HOUR}"
if ! [[ "$SCHEDULE_HOUR" =~ ^([0-9]|1[0-9]|2[0-3])$ ]]; then
  echo "Error: sync hour must be a number from 0 to 23."
  exit 1
fi

# --- Write config ---
# On a re-run the existing config.json wins: its sources, include lists and any
# other keys are kept, built-in tools it doesn't list yet are added, and only
# the answers above are updated. The old file is saved as config.json.bak.
[ -f "$CONFIG" ] && cp "$CONFIG" "$CONFIG.bak"
python3 "$SCRIPT_DIR/lib/write_config.py" "$CONFIG" "$REPO_URL" "$COMMITS_URL" \
  "$GIT_NAME" "$GIT_EMAIL" "$SCHEDULE_HOUR" \
  "$CLAUDE_ENABLED" "$CODEX_ENABLED" "$GEMINI_ENABLED" "$CURSOR_ENABLED" "$LMSTUDIO_ENABLED"

# --- Build notification helper (macOS) ---
if [ "$(uname)" = "Darwin" ] && [ -z "${AISYNCING_SKIP_INSTALL:-}" ]; then
  echo ""
  echo "Building notification helper..."
  APP_DIR="$SCRIPT_DIR/AiSyncing.app"
  mkdir -p "$APP_DIR/Contents/MacOS"

  cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key>
    <string>com.aisyncing.notifier</string>
    <key>CFBundleName</key>
    <string>AI Syncing</string>
    <key>CFBundleExecutable</key>
    <string>AiSyncing</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleVersion</key>
    <string>1.0</string>
    <key>LSUIElement</key>
    <true/>
</dict>
</plist>
PLIST

  swiftc -o "$APP_DIR/Contents/MacOS/AiSyncing" "$SCRIPT_DIR/notifier.swift" \
    -framework Cocoa -framework UserNotifications
  codesign --force --sign - "$APP_DIR"
  echo "Built AiSyncing.app"

  # --- Install LaunchAgent ---
  echo ""
  PLIST_LABEL="com.aisyncing.daily"
  PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_LABEL.plist"

  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${PLIST_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>/bin/bash</string>
        <string>${SCRIPT_DIR}/sync.sh</string>
    </array>
    <key>StartCalendarInterval</key>
    <dict>
        <key>Hour</key>
        <integer>${SCHEDULE_HOUR}</integer>
        <key>Minute</key>
        <integer>0</integer>
    </dict>
    <key>EnvironmentVariables</key>
    <dict>
        <key>HOME</key>
        <string>${HOME}</string>
        <key>PATH</key>
        <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    </dict>
    <key>StandardOutPath</key>
    <string>${HOME}/Library/Logs/ai-syncing.log</string>
    <key>StandardErrorPath</key>
    <string>${HOME}/Library/Logs/ai-syncing.log</string>
    <key>RunAtLoad</key>
    <false/>
</dict>
</plist>
PLIST

  launchctl bootout "gui/$(id -u)/$PLIST_LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
  echo "LaunchAgent installed (daily at ${SCHEDULE_HOUR}:00)"
fi

# --- Configure git remote ---
echo ""
echo "Configuring git remote..."

CURRENT_ORIGIN=$(git -C "$SCRIPT_DIR" remote get-url origin 2>/dev/null || echo "")

# If origin points to the AiSyncing template, save it as upstream for updates
if [[ "$CURRENT_ORIGIN" == *"AiSyncing"* ]] && [[ "$CURRENT_ORIGIN" != "$REPO_URL" ]]; then
  git -C "$SCRIPT_DIR" remote rename origin upstream 2>/dev/null || true
  echo "Template saved as 'upstream' remote (for future updates)."
fi

if git -C "$SCRIPT_DIR" remote get-url origin &>/dev/null 2>&1; then
  git -C "$SCRIPT_DIR" remote set-url origin "$REPO_URL"
else
  git -C "$SCRIPT_DIR" remote add origin "$REPO_URL"
fi
echo "Remote origin: $REPO_URL"

# --- Reconcile with the remote, then run the first backup ---
echo ""
git -C "$SCRIPT_DIR" config --local user.email "$GIT_EMAIL"
git -C "$SCRIPT_DIR" config --local user.name "$GIT_NAME"

# Track the backup repo, not the template repo this was cloned from.
git -C "$SCRIPT_DIR" fetch --quiet origin main 2>/dev/null || true

if git -C "$SCRIPT_DIR" rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
  git -C "$SCRIPT_DIR" branch --set-upstream-to=origin/main main >/dev/null 2>&1 || true

  # A repo created in the GitHub UI has its own initial commit, so the histories
  # are unrelated and a plain push can never fast-forward. Merge it, keeping
  # local content on conflict: the local copy is the backup.
  if ! git -C "$SCRIPT_DIR" merge-base --is-ancestor origin/main HEAD 2>/dev/null; then
    echo "Existing history on origin/main; merging (local content wins)..."
    if ! git -C "$SCRIPT_DIR" merge --allow-unrelated-histories -X ours --no-edit origin/main; then
      git -C "$SCRIPT_DIR" merge --abort 2>/dev/null || true
      echo "Error: could not merge origin/main automatically." >&2
      echo "Resolve it, then run: bash $SCRIPT_DIR/sync.sh" >&2
      exit 1
    fi
  fi
fi

# Run the first backup for real: rsync every source, commit, and push.
echo ""
if ! bash "$SCRIPT_DIR/sync.sh"; then
  echo ""
  echo "The initial backup did not complete. Fix the error above, then run:"
  echo "  bash $SCRIPT_DIR/sync.sh"
fi

echo ""
echo "=== Setup complete ==="
echo ""
echo "Backup repo:  https://github.com/$FULL_REPO"
echo "Daily sync:   ${SCHEDULE_HOUR}:00"
echo "Manual sync:  bash $SCRIPT_DIR/sync.sh"
echo "Logs:         ~/Library/Logs/ai-syncing.log"
if [ "$(uname)" = "Darwin" ]; then
  echo ""
  echo "On first notification, macOS will ask to allow notifications from AI Syncing."
fi
