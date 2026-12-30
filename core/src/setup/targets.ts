import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readText } from './files.ts';

export type Environment = Readonly<Record<string, string | undefined>>;

export interface Target {
  tool: string;
  label: string;
  path: string;
}

function folder(custom: string | undefined, home: string, fallback: string): string {
  return custom === undefined || custom === '' ? join(home, fallback) : custom;
}

// Every global instruction file setup may have written to, for tools that are installed.
export function removeTargets(env: Environment, home: string): Target[] {
  const claude = folder(env.CLAUDE_CONFIG_DIR, home, '.claude');
  const codex = folder(env.CODEX_HOME, home, '.codex');
  const all = [
    { dir: claude, tool: 'Claude Code', name: 'CLAUDE.md' },
    { dir: codex, tool: 'Codex', name: 'AGENTS.md' },
    { dir: codex, tool: 'Codex', name: 'AGENTS.override.md' },
  ];
  return all
    .filter(({ dir }) => existsSync(dir))
    .map(({ dir, tool, name }) => ({ tool, label: name, path: join(dir, name) }));
}

// The file each tool actually reads. Codex ignores AGENTS.md when the override has content.
export function setupTargets(env: Environment, home: string): Target[] {
  const targets = removeTargets(env, home);
  const override = targets.find(({ label }) => label === 'AGENTS.override.md');
  const overridden = override !== undefined && (readText(override.path) ?? '').trim() !== '';
  const unused = overridden ? 'AGENTS.md' : 'AGENTS.override.md';
  return targets.filter(({ label }) => label !== unused);
}
