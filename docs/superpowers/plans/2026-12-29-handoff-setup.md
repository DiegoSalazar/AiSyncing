# Hand-off setup, slice 1

**Goal:** `aisync handoff setup --database <link> --skill <link>` teaches Claude Code and Codex to use an existing Notion Hand-offs database, and `aisync handoff app-text` prints the same instructions for ChatGPT and Claude account settings.

**Spec:** [Installer design](https://app.notion.com/p/446a5270e0748136a8cfc0abe5b44427) (Notion), slice 1. Notion sign-in, finding or creating the database, and changes to the session-start hook are later slices.

**Architecture:** Pure text functions decide the new file contents. A small file layer reads, backs up and atomically replaces. `aisync` (bash) passes `handoff setup`, `remove` and `app-text` to the TypeScript in `core/`.

## Constraints

- `core/ENGINEERING.md` applies: strict types, 100% coverage per file, complexity 8.
- No runtime packages, so the command runs from a fresh clone without `npm ci`. Node 22.18+ can run the TypeScript directly.
- Global files only: `${CLAUDE_CONFIG_DIR:-~/.claude}/CLAUDE.md`, and `${CODEX_HOME:-~/.codex}/AGENTS.md`, or `AGENTS.override.md` when it isn't empty, since Codex then ignores `AGENTS.md`.
- Only text between the two markers changes. Nothing is written before a yes or `--yes`.
- App text stays under 1,500 characters, the reported ChatGPT limit on Free and Go.

## Files and interfaces

| File in `core/src/setup/` | Provides |
| --- | --- |
| `text.ts` | `notionLink(raw): string`, `blockText(links): string`, `appText(database): string` |
| `block.ts` | `upsertBlock(text, block): string`, `removeBlock(text): string` |
| `files.ts` | `readText(path): string \| null`, `replaceText(change, backupDir): string \| null` |
| `targets.ts` | `setupTargets(env, home)`, `removeTargets(env, home)` |
| `run.ts` | `run(args, io): Promise<number>` |
| `cli.ts` | Process entry point |

## Tasks

- [x] 1. Links and text: accept Notion page links only, and rebuild them from the page id so no other text reaches an instruction file.
- [x] 2. Block: add, update, leave alone when current, remove. Refuse missing, doubled or reversed markers.
- [x] 3. Files and targets: backups, atomic replace, permissions, override file, custom folders.
- [x] 4. Command: preview, `--dry-run`, confirm, `--yes`, second run writes nothing, `remove`, `app-text`.
- [x] 5. `aisync` wiring, README, and shell tests against a fake home.

## Review focus

Each has a test in the task that owns it.

1. Instruction files that are symlinks into a dotfiles repo: write through the link, keep the link.
2. A file edited while the preview is on screen: stop, don't overwrite the edit.
3. Windows line endings, or no final newline: the person's own text is untouched.
4. A file that isn't valid UTF-8: refuse instead of damaging it.
5. No terminal to answer the question: change nothing and say to use `--yes`.
