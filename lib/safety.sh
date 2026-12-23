# shellcheck shell=bash
# Safety checks shared by setup.sh and sync.sh. Source this file; it defines
# functions only and changes nothing when loaded.
#
# Every function runs git in the current directory, so cd into the backup
# repo before calling them.

# Prints "owner/repo" for a GitHub remote URL, or nothing for any other remote.
github_slug() {
  local url="$1"
  if [[ "$url" =~ ^(git@github\.com:|ssh://git@github\.com/|https://github\.com/)([a-zA-Z0-9_.-]+)/([a-zA-Z0-9_.-]+)/?$ ]]; then
    local repo="${BASH_REMATCH[3]%.git}"
    echo "${BASH_REMATCH[2]}/$repo"
  fi
}

# Succeeds only if the backup repo is confirmed private on GitHub.
# Absolute local directories are supported for offline backups and tests.
check_repo_private() {
  local url="$1" slug visibility
  slug="$(github_slug "$url")"
  if [ -z "$slug" ]; then
    if [[ "$url" == /* && -d "$url" ]]; then return 0; fi
    echo "Error: expected a private GitHub repo or an absolute local directory." >&2
    return 1
  fi
  if ! visibility="$(gh repo view "$slug" --json isPrivate -q .isPrivate 2>/dev/null)"; then
    echo "Error: could not confirm that $slug is private (is gh installed and logged in?). Not pushing."
    return 1
  fi
  if [ "$visibility" != "true" ]; then
    echo "Error: $slug is public. AiSyncing only pushes backups to a private repo."
    echo "Make it private with: gh repo edit $slug --visibility private --accept-visibility-change-consequences"
    return 1
  fi
  return 0
}

# Scans a directory for secrets with gitleaks. Fails if gitleaks finds
# something, fails to run, or is not installed.
scan_for_secrets() {
  local dir="$1"
  [ -d "$dir" ] || return 0
  if ! command -v gitleaks >/dev/null 2>&1; then
    echo "Error: gitleaks is not installed, so the backup can't be checked for secrets."
    echo "Install it with: brew install gitleaks"
    return 1
  fi
  # gitleaks 8.19 replaced "detect --no-git" with "dir"; support both.
  if gitleaks dir --help >/dev/null 2>&1; then
    gitleaks dir "$dir" --redact --no-banner
  else
    gitleaks detect --no-git --source "$dir" --redact --no-banner
  fi || {
    echo "Error: gitleaks reported possible secrets in $dir (see above). Not committing or pushing."
    echo "Remove the secret from the source file, or drop that file from the source's include list in config.json."
    return 1
  }
}

# Check both configured and effective destinations. Git can push somewhere
# different from its fetch URL via pushurl, pushInsteadOf or multiple URLs.
check_backup_destinations() {
  local configured actual
  configured="$(git config --get remote.origin.url)" || return 1
  check_repo_private "$configured" || return 1
  actual="$(git remote get-url --push --all origin)" || return 1
  if [[ "$actual" == *$'\n'* ]]; then
    echo "Error: multiple backup push destinations are not supported." >&2
    return 1
  fi
  [ "$actual" = "$configured" ] || check_repo_private "$actual"
}

# The working tree may be clean even though a previously unpushed commit
# contains a secret. Check the range that will be sent, including merge diffs.
scan_outgoing() {
  local branch="$1" tip="$2" range="$2"
  if git rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null; then
    range="refs/remotes/origin/$branch..$tip"
  fi
  if gitleaks git --help >/dev/null 2>&1; then
    gitleaks git --log-opts="-m $range" --redact --no-banner .
  else
    gitleaks detect --log-opts="-m $range" --redact --no-banner --source .
  fi
}
