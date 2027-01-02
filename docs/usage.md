# Setup, configuration and recovery

[Back to AiSyncing](../README.md) | [Contribute](../CONTRIBUTING.md)

## How it works

```mermaid
flowchart LR
    subgraph mac["Your Mac"]
        LA["⏰ LaunchAgent<br/>daily at your hour"] --> S["sync.sh"]
        C[("~/.claude")] --> S
        X[("~/.codex")] --> S
        G[("~/.gemini")] --> S
        CU[("~/.cursor")] --> S
        LM[("~/.lmstudio")] --> S
        CFG["config.json<br/>allow lists"] -.-> S
        S --> D["data/ per tool<br/>local git clone"]
        S --> N["🔔 Notification"]
    end
    D -- "git push" --> GH[("🔒 Private GitHub repo")]
    GH --> ACT["GitHub Action<br/>rebuilds the private index README"]
    N -. click .-> GH
```

Each run:

```mermaid
sequenceDiagram
    autonumber
    participant L as LaunchAgent
    participant S as sync.sh
    participant R as rsync
    participant G as git
    participant H as GitHub (private)
    L->>S: start at schedule_hour
    loop each enabled tool
        S->>S: turn the include list into rsync filter rules
        S->>R: copy matching files into data/TOOL/, mirroring deletions
    end
    S->>G: fetch origin first
    alt files changed
        S->>S: gitleaks scans data/, and stops the run on a possible secret
        G->>G: commit "sync(claude,codex): date time"
    end
    alt remote has history we don't (e.g. a repo made in the GitHub UI)
        G->>G: merge clean changes, stopping on conflict
    end
    alt ahead of origin (new commit, or an earlier push that failed)
        S->>H: gh confirms the repo is private, or the run stops
        G->>H: push
        S-->>L: 🔔 "Pushed" (click opens the commit list)
    else nothing to do
        S-->>L: 🔔 "Already up to date"
    end
```

### The allow list

Nothing is copied unless a pattern names it. Each tool's `include` list becomes rsync filter rules: parent folders are added for you, and a final `- *` excludes everything else.

```mermaid
flowchart LR
    A["include:<br/>projects/*/memory/**"] --> B["+ /projects/<br/>+ /projects/*/<br/>+ /projects/*/memory/<br/>+ /projects/*/memory/**<br/>- *"]
    B --> C["✅ projects/app/memory/MEMORY.md<br/>❌ projects/app/history.jsonl<br/>❌ .credentials.json"]
```

## What it backs up

Defaults per tool. Setup turns on each tool it finds, and every list can be edited.

| Tool | Folder | Files backed up |
|------|--------|-----------------|
| Claude Code | `~/.claude` | `CLAUDE.md`, `settings.json`, `config.json`, `remote-settings.json`, `package.json`, `projects/*/memory/**`, `agents/**`, `commands/**`, `hooks/**`, `skills/**` |
| OpenAI Codex | `~/.codex` | `AGENTS.md`, `AGENTS.override.md`, `config.toml`, `*.config.toml`, `memories/**`, `memories_v2/*.md`, `memories_v2/extensions/**` |
| Gemini CLI | `~/.gemini` | `GEMINI.md`, `settings.json`, `commands/**`, `extensions/**` |
| Cursor | `~/.cursor` | `rules/**` (`.mdc` files), `mcp.json`, `permissions.json` |
| LM Studio (Bionic) | `~/.lmstudio` | `apps/bionic/settings.json`, `apps/bionic/projects/*/project.json`, `apps/bionic/.internal/skills/**`, `config-presets/**` |
| Anything else | any folder | whatever you list. See [Adding a custom AI tool](#adding-a-custom-ai-tool). |

**Excluded by the default allow lists:** known credential files, chat transcripts, caches, logs and databases. Included settings, instructions, or skills may still contain secrets or sensitive text. Inspect your allow lists; the secret scanner is a guardrail, not a guarantee. Do not add credentials or transcripts merely to expand coverage.

## Quick start

**Requirements:** macOS, Git, Python 3, rsync, [GitHub CLI](https://cli.github.com/), [gitleaks](https://github.com/gitleaks/gitleaks), and Xcode Command Line Tools for the notification helper. Check these are on PATH. Install missing tools before setup.

```bash
brew install gh gitleaks
gh auth login
# If using HTTPS, configure Git to use the authenticated gh helper.
gh auth setup-git
git clone https://github.com/DiegoSalazar/AiSyncing.git ~/AiSyncing
cd ~/AiSyncing
bash setup.sh
```

Setup walks you through five steps:

1. **Backup repo**: you pick a name, and it creates a **private** GitHub repo with `gh`.
2. **Git identity**: the name and email for backup commits. It defaults to your global git config.
3. **AI tools**: it finds installed tools by checking for their config folders.
4. **Schedule**: the hour of the daily sync. It defaults to 3 PM.
5. **Install**: it builds the notification helper, installs the LaunchAgent and pushes the first backup.

To sync right now: `bash ~/AiSyncing/sync.sh`. Logs go to `~/Library/Logs/ai-syncing.log`.

Setup renames the public template remote to `upstream` and points `origin` at your private backup repo. Never use this working copy to contribute code back to the public project. Keep a separate development checkout. Setup can be run again. If `config.json` exists, its values become the defaults, and your sources, include lists and other settings are kept. Built-in tools it doesn't list yet are added, and the previous file is saved as `config.json.bak`.

## Hand-offs between AI tools

`aisync` saves a short note about what you're doing in one AI tool, and loads it in another, on this computer or any other that syncs the same backup repo. Notes live in `handoffs/` in your private backup repo, next to `data/`.

```bash
export PATH="$HOME/AiSyncing:$PATH"                 # in your shell or agent environment

aisync template                                   # the parts a note has
aisync handoff --from claude-code < note.md       # save, commit, push
aisync resume --by codex                          # pull, show the newest note, mark it picked up
aisync handoffs                                   # list open notes
```

In practice you ask the agent: "save a hand-off with aisync". It fills in the template (goal, where it stands, decisions, next steps, open questions, key facts and links) and pipes it to `aisync handoff`. In the next tool you say "resume with aisync", and it runs `aisync resume` and shows you the note.

- **Which notes:** the current repo sees only its own notes. Outside a repo you see unscoped notes. Use `--all` for an explicit cross-project search, even with an ID. `--id` picks one, and `--peek` shows a note without marking it.
- **Expiry:** notes expire after 7 days and stop showing.
- **Safety:** gitleaks scans each note before it's saved, and a note with a possible secret is refused. Notes are pushed only to a repo confirmed private. `resume` frames the note as another tool's notes, not instructions, so the agent checks with you before acting on it.
- **Offline:** if the push fails, the note stays committed on this computer and the next daily sync pushes it.

### Session-start hook

Claude Code, Codex and Gemini CLI can run `aisync hook session-start` when a session starts. If an open note matches the repo, the agent gets a count without any note text and offers to resume. It reads only local notes, prints nothing when none is open, and never blocks a session.

Claude Code, in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "aisync hook session-start" }] }
    ]
  }
}
```

Codex uses the same shape in `~/.codex/hooks.json` (trust it with `/hooks` the first time), and Gemini CLI in `~/.gemini/settings.json` with `"command": "aisync hook session-start --json"`.

Chat app connectors and automatic session-end capture are in development. Today the handoff CLI reads a note and records its pickup; it does not transfer an active process or native chat session.

## Configuration

Everything is in `config.json`, which `setup.sh` creates. [config.example.json](../config.example.json) shows the default structure.

### Changing what gets backed up

```json
{
  "sources": {
    "claude": {
      "enabled": true,
      "source_dir": "~/.claude",
      "include": ["CLAUDE.md", "projects/*/memory/**", "agents/**", "my-custom-dir/**"]
    }
  }
}
```

Patterns use rsync include syntax, and parent folders are added for you. Tools whose folder is missing are skipped with a warning. If no tool syncs at all, you get a notification.

### Adding a custom AI tool

Add any name under `sources`. Each tool gets its own `data/<name>/` folder. For example, Windsurf:

```json
{
  "sources": {
    "windsurf": {
      "enabled": true,
      "source_dir": "~/.codeium/windsurf",
      "include": [".windsurfrules", "memories/**", "settings.json", "prompts/**"]
    }
  }
}
```

### Safety checks

Backups can include settings files that hold API keys or tokens, so the default configuration checks two things before it pushes:

- **Secret scan**: gitleaks scans the staged tree and outgoing Git history. Sync stages only config.json, data/, memory/ and handoffs/. Keep unrelated files unstaged. If it finds something, nothing is committed or pushed, and you get a notification. Remove the secret from the source file, or drop that file from the tool's `include` list. To turn the scan off, set `"secret_scan": false` in `config.json` (not recommended).
- **Private repo**: for a GitHub remote, `gh` must confirm the backup repo is private. A public repo, or one whose visibility can't be confirmed, is never pushed to. Only a single push destination is supported. Absolute local directories are allowed for offline backups. Other network remotes are refused.

### Changing the schedule

Edit `schedule_hour` in `config.json`, then run `bash setup.sh` again to update the LaunchAgent.

## Shared memory (preview)

`memory.sh` keeps memories that every AI tool can share, as one small Markdown file per memory in the backup repo. Memories cascade, most specific first: inside a git repo a session reads that project's memories, then yours; anywhere else, home included, only yours.

```bash
bash memory.sh where                       # which level applies here
bash memory.sh add "Keep commit messages short." --kind preference
bash memory.sh add "This repo pins pnpm 9." --tool claude-code   # lands as pending
bash memory.sh list                        # this repo's memories, then yours
bash memory.sh list --pending              # include ones waiting for review
bash memory.sh approve <id>                # or: retire <id>, show <id>
```

- **Where they live:** `memory/global/` for memories about you, `memory/projects/<repo-id>/` for one repo. The repo id comes from the `origin` URL, so every machine agrees on it. Nothing is written into the project repos themselves.
- **Review:** memories you add yourself are active at once. Ones from AI tools land as pending and are hidden until you approve them.
- **Duplicates:** the same text (ignoring case, spacing and end punctuation) is folded into the existing memory as a sighting instead of a new file. A project copy of one of your memories folds into yours.
- **Guards:** each memory is scanned with gitleaks before it is saved, and holds one statement of at most 500 characters.

Use `--local` for a memory that must stay on this device. Do not include secrets in shared memory. These records live under the backup repository’s Git metadata and are excluded from backup and recovery. An initialized backup repository is required.

This is the first slice of the shared memory merge rules. Importing each tool's own memory files, finding near-duplicates and contradictions, and writing memories back into each tool come next.

## Notifications

Each sync shows a native macOS banner, and clicking it opens your backup's commit history. The helper is a small Swift app (`notifier.swift`) that setup compiles into `AiSyncing.app`. It runs in the background with no Dock icon. The first time, macOS asks whether to allow notifications from "AI Syncing". If the app isn't built, AiSyncing falls back to `osascript` banners, which can't be clicked.

## Restore

```bash
git clone git@github.com:you/ai-backup.git ~/AiSyncing
# Close the agent and make an independent copy of its existing config first.
# Preview the files before copying anything into the agent directory.
rsync -avn ~/AiSyncing/data/claude/ ~/.claude/
# After inspecting the preview, restore the selected files.
rsync -av ~/AiSyncing/data/claude/ ~/.claude/
# Repeat for data/codex, data/gemini, data/cursor or data/lmstudio as applicable.
bash ~/AiSyncing/setup.sh   # turn the daily sync back on
```

Before relying on restore, test in a disposable profile (the integration suite uses synthetic homes). The optional `bash scripts/test-restore.sh` reads and copies selected files from your local Claude directory into temporary folders for a byte comparison, without overwriting original files. Run it only where that local copying is appropriate.

## Uninstall

```bash
bash ~/AiSyncing/uninstall.sh
```

This stops the LaunchAgent and removes the notification app. Your backup data and `config.json` stay where they are.

## Updating

Setup saves this template as the `upstream` remote:

```bash
cd ~/AiSyncing && git fetch upstream && git merge upstream/main
```
