<img src="banner.svg" alt="AiSyncing: keep your AI agent context across tools and devices" width="100%">

<h1 align="center">AiSyncing</h1>

<p align="center"><strong>Own your AI agents' memory, skills, instructions and context.</strong></p>

<p align="center">
  <a href="https://github.com/DiegoSalazar/AiSyncing/actions/workflows/test.yml?query=branch%3Amain"><img src="https://github.com/DiegoSalazar/AiSyncing/actions/workflows/test.yml/badge.svg?branch=main" alt="CLI CI: lint, tests and coverage"></a>
  <a href="https://github.com/DiegoSalazar/AiSyncing/actions/workflows/quality.yml?query=branch%3Amain"><img src="https://github.com/DiegoSalazar/AiSyncing/actions/workflows/quality.yml/badge.svg?branch=main" alt="Core quality: lint, static analysis, tests and coverage"></a>
  <a href="https://app.codecov.io/gh/DiegoSalazar/AiSyncing"><img src="https://codecov.io/gh/DiegoSalazar/AiSyncing/branch/main/graph/badge.svg?flag=core" alt="TypeScript core coverage"></a>
  <a href="https://app.codecov.io/gh/DiegoSalazar/AiSyncing"><img src="https://codecov.io/gh/DiegoSalazar/AiSyncing/branch/main/graph/badge.svg?flag=cli" alt="Legacy CLI coverage"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey" alt="macOS scheduled backups">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#supported-agents">Supported agents</a> ·
  <a href="#hand-offs-between-ai-tools">Handoffs</a> ·
  <a href="docs/usage.md">Documentation</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

Your AI tools accumulate valuable context as you work. AiSyncing gives you a private, versioned backup of that context and a way to pick up work in another agent or on another computer. Keep using the agents you already like.

## What you can do today

- **Back up and recover:** automatically copy allow-listed configuration, memory, skills and instructions to a private GitHub repository you control.
- **Hand off tasks:** save a scoped note with goals, decisions and next steps, then resume it with another agent using the CLI.
- **Share reviewed memories:** propose facts and preferences, approve them locally and organize them by project.
- **Customize sources:** add another harness with a folder and an explicit include list.

The roadmap includes [continuous cross-harness handoffs](https://github.com/DiegoSalazar/AiSyncing/issues/22), [native plugins and hosted connectors](https://github.com/DiegoSalazar/AiSyncing/pull/23), secure mobile handoff and self-hosted services. Those are in active development. Today the backup, CLI and local memory preview are available; automatic native chat-session replication is not.

## Quick start

For scheduled backups on macOS, install Git, Python 3, rsync, the [GitHub CLI](https://cli.github.com/), [gitleaks](https://github.com/gitleaks/gitleaks) and Xcode Command Line Tools. With Homebrew, install any missing CLI dependencies:

```bash
brew install gh gitleaks
gh auth login
# If you chose HTTPS for Git:
gh auth setup-git

git clone https://github.com/DiegoSalazar/AiSyncing.git ~/AiSyncing
cd ~/AiSyncing
bash setup.sh
```

Setup asks for a private backup repository, Git identity and a daily schedule; it detects your installed harnesses, writes the allow list and installs a macOS LaunchAgent. It runs an initial sync. Review the chosen repository and [configuration](docs/usage.md#configuration) before storing sensitive context.

To sync on demand:

```bash
bash ~/AiSyncing/sync.sh
```

Setup changes the checkout's `origin` to your private backup repo and keeps the public project as `upstream`. Use a separate checkout for contributing code. See [installation, recovery, updates and uninstall](docs/usage.md).

**Try the offline prototype first:** no accounts, agent profiles or real memory required.

```bash
git clone https://github.com/DiegoSalazar/AiSyncing.git
cd AiSyncing/core
# Node 24 (see .nvmrc)
npm ci --ignore-scripts
npm run demo
```

The demo simulates conflicting offline edits, review, fresh-device restore and a scoped handoff with synthetic data.

## Supported agents

Built-in backup allow lists in [config.example.json](config.example.json):

| Agent | Selected context |
| --- | --- |
| Claude Code | Instructions, project memory, skills, agents, hooks and settings |
| OpenAI Codex | AGENTS files, selected memories and config |
| Gemini CLI | Instructions, commands, extensions and settings |
| Cursor | Rules, MCP and permissions configuration |
| LM Studio / Bionic | Selected project config, presets and skills |
| Other agents | [Custom sources](docs/usage.md#adding-a-custom-ai-tool) |

Automatic scheduling targets macOS. The backup and handoff scripts are exercised on macOS and Linux. Windows-native installation and seamless mobile handoff are not verified.

## Hand-offs between AI tools

Use the CLI from your configured backup checkout (or add that checkout to your PATH):

```bash
export PATH="$HOME/AiSyncing:$PATH"
aisync template > note.md
# Fill in the goal, decisions and next steps.
aisync handoff --from claude-code < note.md
aisync resume --by codex
aisync handoffs
```

Handoffs are Markdown notes scoped to the current project by default. The recipient can read the latest note and mark it picked up. See [handoff commands and session-start hooks](docs/usage.md#hand-offs-between-ai-tools) and [shared memory](docs/usage.md#shared-memory-preview).

## How it works

```mermaid
flowchart LR
    A["Agent files<br/>memory, skills, instructions"] --> B["Local allow list"]
    B --> C["Versioned backup<br/>data / handoffs / memory"]
    C --> D["Secret scan +<br/>private repo verification"]
    D --> E[("Your private Git repo")]
    E --> F["Restore on another computer"]
```

AiSyncing copies selected files, preserves history and refuses to push to a GitHub repository that it cannot confirm is private. It excludes known credential files and chat histories by default. Included settings or notes may still contain secrets. Inspect the allow list, keep the scanner enabled and review the [security model](docs/usage.md#safety-checks). Never put real backup data in an upstream issue or PR.

## Quality and contributing

GitHub Actions run shell and Python static analysis, macOS/Linux CLI integration tests, native Swift type checking on macOS, TypeScript formatting, strict type checking, linting, tests, coverage, build and dependency audit. The TypeScript core enforces **100% per-file line, branch, function and statement coverage** as a test gate; legacy CLI coverage is reported separately. CI summaries and downloadable coverage reports are available under [Actions](https://github.com/DiegoSalazar/AiSyncing/actions). Coverage badges populate after successful Codecov uploads.

- [Contributor guide](CONTRIBUTING.md): local checks, test fixtures and PR workflow.
- [Architecture and engineering contract](core/ARCHITECTURE.md), [quality standards](core/ENGINEERING.md).
- [Issues](https://github.com/DiegoSalazar/AiSyncing/issues): suggest another harness, report a compatibility problem, or pick a task.
- [Security reporting](SECURITY.md).

If AiSyncing is useful to you, star the repo and let us know which agent you want supported next.

[MIT license](LICENSE).
