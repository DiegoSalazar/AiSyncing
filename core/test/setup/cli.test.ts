import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const link = `https://app.notion.com/p/${'a'.repeat(32)}`;
const setup = ['setup', '--database', link, '--skill', link];
const originalArgs = process.argv;
const originalTty = process.stdin.isTTY;
let home: string;
let written: string;
// undefined closes the prompt without an answer.
let reply: string | undefined;

class FakePrompt extends EventEmitter {
  question(_: string, answer: (text: string) => void): void {
    if (reply === undefined) this.close();
    else answer(reply);
  }
  close(): void {
    this.emit('close');
  }
}
vi.mock('node:readline', () => ({ createInterface: () => new FakePrompt() }));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'aisync-cli-'));
  mkdirSync(join(home, '.claude'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', '');
  vi.stubEnv('CODEX_HOME', '');
  vi.resetModules();
  written = '';
  const capture = (text: string | Uint8Array) => {
    written += String(text);
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(capture);
  vi.spyOn(process.stderr, 'write').mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.argv = originalArgs;
  process.stdin.isTTY = originalTty;
  process.exitCode = undefined;
  rmSync(home, { recursive: true, force: true });
});

async function start(args: string[], tty: boolean): Promise<void> {
  process.argv = ['node', 'cli.ts', ...args];
  process.stdin.isTTY = tty;
  await import('../../src/setup/cli.ts');
}

it('asks on a terminal and writes after a yes', async () => {
  reply = 'y';
  await start(setup, true);
  expect(process.exitCode).toBe(0);
  expect(readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8')).toContain(link);
});

it('treats a closed prompt as no', async () => {
  reply = undefined;
  await start(setup, true);
  expect(written).toContain('Nothing was changed.');
});

it('fails with a message when there is no terminal', async () => {
  await start(setup, false);
  expect(process.exitCode).toBe(1);
  expect(written).toContain('Add --yes');
});
