# shellcheck shell=bash
# Safety checks shared by setup.sh and sync.sh. Source this file; it defines
# functions only and changes nothing when loaded.
#
# Every function runs git in the current directory, so cd into the backup
# repo before calling them.

# Prints "owner/repo" for a GitHub remote URL, or nothing for any other remote.
github_slug() {
  local url="$1"
  if [[ "$url" =~ ^(git@github\.com:|ssh://git@github\.com/|https://github\.com/)([^/]+)/([^/]+)$ ]]; then
    local repo="${BASH_REMATCH[3]%.git}"
    echo "${BASH_REMATCH[2]}/$repo"
  fi
}

# Succeeds only if the backup repo is confirmed private on GitHub.
# Remotes that are not on GitHub (a local path, GitLab, ...) are skipped with a
# message, since there is no visibility API to ask.
check_repo_private() {
  local url="$1" slug visibility
  slug="$(github_slug "$url")"
  if [ -z "$slug" ]; then
    echo "Backup remote is not on GitHub ($url); skipping the private-repo check."
    return 0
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
