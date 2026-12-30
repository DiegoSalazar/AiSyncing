# AiSyncing Core

A TypeScript prototype for continuing an agent task on another device, reviewing competing edits and recovering a project from a saved snapshot. Runs offline with synthetic data. Apart from hand-off setup, the existing CLI is independent of this package.

## Try it

Use the Node 24 version in `.nvmrc`. From this directory run

```sh
npm ci --ignore-scripts
npm run check
npm run demo
```

Two laptops start with the same memory. One changes the project to pnpm while the other chooses Bun. Both edits survive. A human resolves them and a replacement device imports the full history and previews a Claude Code handoff. A client project rejects the personal snapshot.

## Hand-off setup

`src/setup/` is the one part the CLI uses today: `aisync handoff setup`, `remove` and `app-text`. It edits real instruction files, with a preview and a backup, and imports no packages so it runs without `npm ci`. See [the plan](../docs/superpowers/plans/2026-12-29-handoff-setup.md).

## What's implemented

| API              | Contract                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Replica`        | One space and one project. Append records, inspect concurrent heads, resolve a reviewed set, export or import a complete snapshot.                                        |
| `planFile`       | Read-only three-way plan using a known baseline, content identifiers and executable bits. Missing and unavailable have different meanings.                                |
| `previewHandoff` | Parse a project-bound PR #5 Markdown note, validate timestamps and return untrusted content. No automatic pickup.                                                         |
| `previewServer`  | Preview one stdio launch entry from parsed server maps. Keep destination-only fields, reject unsupported fields on input and refuse a transport change. No files written. |

```ts
import { Replica } from './src/index.ts';

const db = new Replica({ space: 'personal', project: 'atlas' });
const key = { kind: 'memory', id: 'test-command' } as const;
const source = { device: 'laptop', agent: 'human' };
const initial = db.edit({ key, source, expected: [], value: 'npm test' });
db.edit({ key, source, expected: [initial.hash], value: 'pnpm test' });
```

A snapshot is plaintext and includes history, even after deletion. Digests detect corruption. Anyone who can rewrite the data can recompute them. Never send real credentials or production backups through this prototype. Use authenticated transports and independently encrypted storage before connecting live devices. No desktop files are touched by the demo.

Read [the architecture and acceptance tests](ARCHITECTURE.md) for the product boundaries and [the engineering standard](ENGINEERING.md) for the quality gate.
