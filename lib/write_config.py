"""Writes config.json for setup.sh.

Usage: write_config.py CONFIG REPO_URL COMMITS_URL NAME EMAIL HOUR \
           CLAUDE CODEX GEMINI CURSOR LMSTUDIO

The last five are "true" or "false": whether each built-in tool was detected.

A new config gets the built-in sources. An existing config is kept: its
sources, include lists, enabled flags and any other keys stay as they are.
Only the setup answers (repo, identity, schedule) are updated, and built-in
tools the file doesn't list yet are added.
"""
import json
import os
import sys


def default_sources(claude, codex, gemini, cursor, lmstudio):
    return {
        "claude": {
            "enabled": claude,
            "source_dir": "~/.claude",
            "include": [
                "CLAUDE.md",
                "config.json",
                "settings.json",
                "remote-settings.json",
                "package.json",
                "projects/*/memory/**",
                "agents/**",
                "commands/**",
                "hooks/**",
                "skills/**",
            ],
        },
        "codex": {
            "enabled": codex,
            "source_dir": "~/.codex",
            "include": [
                "AGENTS.md",
                "AGENTS.override.md",
                "config.toml",
                "*.config.toml",
                "memories/**",
                "memories_v2/*.md",
                "memories_v2/extensions/**",
            ],
        },
        "gemini": {
            "enabled": gemini,
            "source_dir": "~/.gemini",
            "include": ["GEMINI.md", "settings.json", "commands/**", "extensions/**"],
        },
        "cursor": {
            "enabled": cursor,
            "source_dir": "~/.cursor",
            "include": ["rules/**", "mcp.json", "permissions.json"],
        },
        "lmstudio": {
            "enabled": lmstudio,
            "source_dir": "~/.lmstudio",
            "include": [
                "apps/bionic/settings.json",
                "apps/bionic/projects/*/project.json",
                "apps/bionic/.internal/skills/**",
                "config-presets/**",
            ],
        },
    }


def main(argv):
    (path, repo_url, commits_url, name, email, hour,
     claude, codex, gemini, cursor, lmstudio) = argv
    detected = [flag == "true" for flag in (claude, codex, gemini, cursor, lmstudio)]

    if os.path.exists(path):
        with open(path) as f:
            config = json.load(f)
        kept = True
    else:
        config = {"secret_scan": True}
        kept = False

    config.update({
        "backup_repo": repo_url,
        "commits_url": commits_url,
        "git_user_name": name,
        "git_email": email,
        "schedule_hour": int(hour),
    })

    sources = config.setdefault("sources", {})
    added = []
    for key, value in default_sources(*detected).items():
        if key not in sources:
            sources[key] = value
            added.append(key)

    with open(path, "w") as f:
        json.dump(config, f, indent=2)
        f.write("\n")

    if kept:
        print("Kept your existing config.json (previous copy in config.json.bak).")
        if added:
            print("Added newly supported tools: " + ", ".join(added))
    else:
        print("Config written to config.json")


if __name__ == "__main__":
    main(sys.argv[1:])
