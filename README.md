<img src="banner.svg" alt="AiSyncing - backup your AI memories while you're not thinking about it" width="100%">

<p align="center">
  <a href="https://github.com/DiegoSalazar/AiSyncing/actions/workflows/test.yml"><img src="https://github.com/DiegoSalazar/AiSyncing/actions/workflows/test.yml/badge.svg" alt="CI"></a>
  <a href="https://codecov.io/gh/DiegoSalazar/AiSyncing"><img src="https://codecov.io/gh/DiegoSalazar/AiSyncing/graph/badge.svg" alt="Coverage"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey" alt="Platform: macOS">
  <img src="https://img.shields.io/badge/written%20in-bash-4EAA25?logo=gnubash&logoColor=white" alt="Written in bash">
  <img src="https://img.shields.io/badge/dependencies-none-brightgreen" alt="No dependencies">
</p>

<h3 align="center">Your AI assistants spent months learning how you work.<br>AiSyncing makes sure you never lose it.</h3>

<p align="center">
Daily, versioned, private backups of the memories, instructions, skills, agents and settings that<br>
<b>Claude Code</b>, <b>OpenAI Codex</b>, <b>Gemini CLI</b>, <b>Cursor</b> and <b>LM Studio</b> keep in hidden folders on your Mac.
</p>

---

## Connect your agents (preview)

Run these from a trusted checkout in a permanent location. The bridge is optional and independent of the daily backup installer. It uses Python 3.9+, Bash, Git and gitleaks. Leave the checkout in place while clients use it.

```bash
bash aisync discover
bash aisync setup --dry-run
bash aisync setup hermes openclaw     # or omit names for all detected clients
bash aisync doctor hermes openclaw
bash aisync pair                      # phone walkthrough for both gateways
```

Close clients before applying changes. Review the selection, confirm once, then reopen each client and allow the tools if prompted. Use Bash or the existing aisync symlink. For automation, pass explicit names and --yes. The installer configures existing clients. It does not install models, authenticate accounts or start gateways.

| Client name | Default user configuration | Registration |
|---|---|---|
| claude | ~/.claude.json | JSON merge for Claude Code |
| codex | ~/.codex/config.toml | codex mcp add |
| gemini | ~/.gemini/settings.json | JSON merge for Gemini CLI |
| cursor | ~/.cursor/mcp.json | JSON merge |
| lmstudio | ~/.lmstudio/mcp.json | JSON merge |
| hermes | ~/.hermes/config.yaml | hermes mcp add |
| openclaw | ~/.openclaw/openclaw.json | openclaw mcp add |

Discovery uses files, CLI names and macOS app locations. An old directory can match. Only use default user profiles. Native CLI versions need stdio MCP support and the CLI must be on PATH. JSON files must be strict JSON. For another stdio MCP client, use your absolute Python 3 executable with the absolute path to lib/bridge.py and a short ASCII letters-only client label as the two arguments.

### Try a handoff

1. Ask OpenClaw to use the aisyncing **suggest** tool to propose “My test color is violet.”
2. Run `bash aisync shared list`. Read the pending note, then run `bash aisync shared approve ID` with its ID.
3. Ask Hermes to use the aisyncing **search** tool for “violet”. Verify that the tool actually ran. Retire the test with `bash aisync shared retire ID`.

All connected clients share the same approved notes in ~/.aisyncing/shared on this host. Search matches substrings and returns up to 20 rows. The bridge neither imports native histories nor exposes your existing backup memories. It has no network listener. This separate store is outside daily backups. Tool calls are explicit, with no automatic prompt injection. Install gitleaks on the clients' PATH to enable suggestions. Review notes for sensitive data and untrusted instructions. A client with shell access under your account can independently access your files.

### Pair a phone

Start on the phone with [Hermes Mobile](https://hermesagent.com/docs/user-guide/mobile) or [OpenClaw for iOS](https://docs.openclaw.ai/ios). Keep the gateway host awake. The phone uses the host's tools through the official app. No AiSyncing app is required.

- **Hermes**. Run `bash aisync pair hermes` on the host for the authenticated HTTPS connection steps.
- **OpenClaw**. Run `bash aisync pair openclaw --qr` in a private terminal on the gateway host. Scan the native pairing code in the app. Keep it out of logs and screenshots. Approve only the expected device.
- Repeat the violet search from your phone. No public port or tunnel is opened by AiSyncing.

### Maintenance and rollback

Run `bash aisync status` to inspect registrations. Doctor checks the local handshake, search, scanner availability and saved config state. It cannot confirm that each app authorized the tools. Repeat setup after installing another client. Use `bash aisync repair cursor` if the file reverted to its exact original state.

Each client has an independent snapshot in ~/.aisyncing/CLIENT.json. The folder is private (0700), and snapshots are owner-only (0600). **Snapshots may include credentials and are not encrypted.** Keep the directory out of shared folders and source control. The before field holds base64 of the original file or null for a missing file.

Use `bash aisync uninstall hermes openclaw` to undo selected registrations or omit names to undo all managed registrations. Do this before moving the checkout. Unchanged configs are restored byte for byte. For JSON clients, unrelated later edits are retained if the managed entry still matches. Other conflicting changes stop restoration for that client. Inspect the snapshot and remove only the aisyncing entry manually in that case. Successful removals delete their snapshots. Shared notes, native CLI side effects and daily backup scheduling are separate.

## Offline sync prototype

The [TypeScript core](core/README.md) demonstrates an offline edit conflict, explicit resolution, a fresh-device restore and a scoped handoff. Run `npm ci --ignore-scripts` and `npm run demo` inside `core/` with Node 24. The demo uses synthetic data. It does not change the daily backup or install any agents.

See the [architecture](core/ARCHITECTURE.md) for the proposed device, mobile, MCP, recovery and self-hosted services.

## Why this exists

Every AI coding tool now keeps state that gets more valuable with use:

- `CLAUDE.md` / `AGENTS.md` / `GEMINI.md` instruction files you have tuned for months
- per-project **memories** the assistant wrote about your codebase and preferences
- custom **skills, agents, slash commands and hooks**
- MCP server lists and settings

All of it lives in dotfolders like `~/.claude` and `~/.codex`. None of it is in your repos, few people back it up on purpose, and a laptop swap, a bad `rm -rf` or a tool update can wipe it. AiSyncing copies exactly those files to a **private GitHub repo** once a day, so you get:

| | What you get |
|---|---|
| 🕰️ **History** | Every day is a commit. `git log -p data/claude/CLAUDE.md` shows how your instructions changed and when. |
| 🔐 **Default-deny allow list** | Only the files you list are copied. Credentials, chat history and caches stay on your machine. |
| 🧰 **Every tool in one place** | One backup repo, one folder per tool, commit messages that say which tools changed: `sync(claude,codex): …` |
| 💤 **Nothing to remember** | A LaunchAgent runs it on schedule. A native notification tells you it worked; click it to see the commit. |
| 🚚 **Restore in one command** | New Mac? Clone, `rsync` back, done. A round-trip script proves restore is byte-for-byte. |
| 🪶 **No runtime to install** | Bash, `rsync`, `git` and `python3`, which macOS already has, plus `gitleaks` for the secret scan. No daemon, no account, no telemetry. |

### Where it's going

The goal is agent omnipresence: start a task in one AI tool, pick it up in another, on any of your computers, without re-explaining anything. Hop from Claude Code to Codex when you hit a limit, or from your desktop to your laptop, and carry on where you left off. That covers short-term hand-offs (the goal, plan, todos, branch and last decisions of what you're doing now) and long-term memory that every tool starts with. Today AiSyncing does the foundation, safe automatic backups of each tool's memory and config to a private repo you own, plus a first cut of [hand-offs](#hand-offs-between-ai-tools) for tools that can run a command.

### Compared with what you might already do

| | AiSyncing | Time Machine | Hand-kept dotfiles repo | iCloud/Dropbox symlink |
|---|:---:|:---:|:---:|:---:|
| Off-machine by default | ✅ | ❌ needs a drive | ✅ | ✅ |
| Readable per-file history and diffs | ✅ | ❌ | ✅ if you commit | ❌ |
| Runs without you thinking about it | ✅ | ✅ | ❌ | ✅ |
| Copies only what you choose | ✅ | ❌ whole disk | ✅ | ❌ whole folder |
| Safe with tools that rewrite their own files | ✅ copies, never links | ✅ | ⚠️ symlinks break | ⚠️ sync conflicts |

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
    GH --> ACT["GitHub Action<br/>rebuilds the index README"]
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

**Never copied by default:** login tokens and credential files, chat transcripts, caches, logs and databases. To back one up you have to add it on purpose.

## Quick start

**Requirements:** macOS, the [GitHub CLI](https://cli.github.com/) signed in (`brew install gh && gh auth login`), [gitleaks](https://github.com/gitleaks/gitleaks) (`brew install gitleaks`), and Xcode Command Line Tools for the notification helper (`xcode-select --install`). `git`, `python3` and `rsync` come with macOS.

```bash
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

Setup is safe to run again. If `config.json` exists, its values become the defaults, and your sources, include lists and other settings are kept. Built-in tools it doesn't list yet are added, and the previous file is saved as `config.json.bak`.

## Hand-offs between AI tools

`aisync` saves a short note about what you're doing in one AI tool, and loads it in another, on this computer or any other that syncs the same backup repo. Notes live in `handoffs/` in your private backup repo, next to `data/`.

```bash
ln -s ~/AiSyncing/aisync /usr/local/bin/aisync   # once, so every tool can run it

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

Not yet: chat apps (ChatGPT, Gemini, Claude) reach hand-offs through an MCP connector in a later step, and session-end hooks that capture a note automatically are still to come.

## Configuration

Everything is in `config.json`, which `setup.sh` creates. `config.example.json` shows the full schema.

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

Backups can include settings files that hold API keys or tokens, so every sync checks two things before it pushes:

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

Use `--local` for a memory that must stay on this device. These records live under the backup repository’s Git metadata and are excluded from backup and recovery. An initialized backup repository is required.

This is the first slice of the M3 merge rules. Importing each tool's own memory files, finding near-duplicates and contradictions, and writing memories back into each tool come next.

See [agent plugins and connectors](plugins/README.md) to build installable native/portable packages or generate a hosted MCP connector for an existing authenticated endpoint.

## Notifications

Each sync shows a native macOS banner, and clicking it opens your backup's commit history. The helper is a small Swift app (`notifier.swift`) that setup compiles into `AiSyncing.app`. It runs in the background with no Dock icon. The first time, macOS asks whether to allow notifications from "AI Syncing". If the app isn't built, AiSyncing falls back to `osascript` banners, which can't be clicked.

## Restore

```bash
git clone git@github.com:you/ai-backup.git ~/AiSyncing
rsync -av ~/AiSyncing/data/claude/ ~/.claude/
rsync -av ~/AiSyncing/data/codex/  ~/.codex/
rsync -av ~/AiSyncing/data/gemini/ ~/.gemini/
rsync -av ~/AiSyncing/data/cursor/ ~/.cursor/
bash ~/AiSyncing/setup.sh   # turn the daily sync back on
```

Before you rely on it, run `bash scripts/test-restore.sh`. It backs up `~/.claude` into a temp folder, restores into a second one, and checks that every file comes back byte-for-byte. Your real files aren't touched.

## Quality

- **End-to-end tests** (`tests/run.sh`) build real git remotes in temp folders and run the real `sync.sh` against them. They cover:
  - filter generation and config reading
  - one tool and several tools at once
  - doing nothing when nothing changed, and removing files you deleted
  - disabled and missing tools
  - a missing config
  - backup repos created in the GitHub UI, and retrying a push that failed earlier
  - a commit the README workflow made on the backup repo since the last sync
  - the secret scan, the private-repo check, and running setup again over a custom config
- **CI** runs [ShellCheck](https://www.shellcheck.net/) on every script, then the test suite on **macOS and Ubuntu**.
- **Coverage** is measured with [kcov](https://github.com/SimonKagstrom/kcov) and reported to Codecov. Each CI run also shows a per-script table in its job summary.
- **Staying current**: a weekly Action checks each tool's official docs for changes and opens an issue when a default list may need updating.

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

## Contributing

Issues and PRs are welcome, especially default allow lists for tools not listed yet. Run `bash tests/run.sh` and `shellcheck *.sh lib/*.sh scripts/*.sh tests/*.sh` before you open a PR.

## License

[MIT](LICENSE)
