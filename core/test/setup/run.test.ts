import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replaceText } from '../../src/setup/files.ts';
import { run, type Io } from '../../src/setup/run.ts';

const id = '0123456789abcdef0123456789abcdef';
const link = `https://app.notion.com/p/${id}`;
const links = ['--database', link, '--skill', link];
const install = ['setup', ...links, '--yes'];

let home: string;
let output: string;
let errors: string;
let io: Io;
let claude: string;
let codex: string;
let override: string;

const read = (path: string) => readFileSync(path, 'utf8');

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'aisync-home-'));
  mkdirSync(join(home, '.claude'));
  mkdirSync(join(home, '.codex'));
  claude = join(home, '.claude', 'CLAUDE.md');
  codex = join(home, '.codex', 'AGENTS.md');
  override = join(home, '.codex', 'AGENTS.override.md');
  output = '';
  errors = '';
  io = {
    env: {},
    home,
    now: () => new Date('2026-12-30T01:02:03.004Z'),
    out: (text) => (output += text),
    err: (text) => (errors += text),
    ask: null,
  };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('setup', () => {
  it('adds the block to both tools, backs up, and changes nothing the second time', async () => {
    writeFileSync(claude, '# Mine\n');
    chmodSync(claude, 0o640);
    expect(await run(install, io)).toBe(0);
    expect(read(claude)).toMatch(/^# Mine\n\n<!-- aisyncing:handoffs:start/);
    expect(read(codex)).toContain(link);
    expect(existsSync(override)).toBe(false);
    expect(statSync(claude).mode & 0o777).toBe(0o640);
    const backups = join(home, '.config/aisync/backups/2026-12-30T01-02-03-004Z');
    expect(readdirSync(backups)).toEqual(['CLAUDE.md']);
    expect(read(join(backups, 'CLAUDE.md'))).toBe('# Mine\n');
    expect(readdirSync(join(home, '.claude'))).toEqual(['CLAUDE.md']);

    output = '';
    expect(await run(install, io)).toBe(0);
    expect(output).toBe('Everything is up to date.\n');
  });

  it('previews without writing on a dry run', async () => {
    expect(await run(['setup', ...links, '--dry-run'], io)).toBe(0);
    expect(output).toContain(claude);
    expect(output).toContain('## Hand-offs between AI tools');
    expect(output).toContain('Nothing was changed');
    expect(existsSync(claude)).toBe(false);
  });

  it('writes only after a yes', async () => {
    const ask = vi.fn().mockResolvedValueOnce('').mockResolvedValueOnce('yes');
    expect(await run(['setup', ...links], { ...io, ask })).toBe(0);
    expect(existsSync(claude)).toBe(false);
    expect(await run(['setup', ...links], { ...io, ask })).toBe(0);
    expect(existsSync(claude)).toBe(true);
  });

  it('refuses to write when nobody can answer', async () => {
    expect(await run(['setup', ...links], io)).toBe(1);
    expect(errors).toContain('--yes');
    expect(existsSync(claude)).toBe(false);
  });
});

describe('which files setup picks', () => {
  it('uses the Codex override file only when it has content', async () => {
    writeFileSync(override, ' \n');
    await run(install, io);
    expect(read(override)).toBe(' \n');
    writeFileSync(override, 'Override\n');
    await run(install, io);
    expect(read(override)).toContain(link);
  });

  it('respects custom folders and skips tools that are not installed', async () => {
    const custom = join(home, 'custom');
    mkdirSync(custom);
    const env = { CLAUDE_CONFIG_DIR: custom, CODEX_HOME: join(home, 'missing') };
    expect(await run(install, { ...io, env })).toBe(0);
    expect(readdirSync(custom)).toEqual(['CLAUDE.md']);
    expect(existsSync(claude)).toBe(false);
    expect(existsSync(codex)).toBe(false);
  });

  it('stops when neither tool is installed', async () => {
    const env = { CLAUDE_CONFIG_DIR: join(home, 'a'), CODEX_HOME: join(home, 'b') };
    expect(await run(install, { ...io, env })).toBe(1);
    expect(errors).toContain('Neither Claude Code nor Codex');
  });
});

describe('files setup must not damage', () => {
  it('writes through a symlink and keeps the link', async () => {
    const dotfile = join(home, 'dotfiles.md');
    writeFileSync(dotfile, 'Linked\n');
    symlinkSync(dotfile, claude);
    expect(await run(install, io)).toBe(0);
    expect(lstatSync(claude).isSymbolicLink()).toBe(true);
    expect(read(dotfile)).toContain(link);
  });

  it('keeps an edit made while the preview was on screen', async () => {
    const ask = () => {
      writeFileSync(claude, 'Edited meanwhile\n');
      return Promise.resolve('y');
    };
    expect(await run(['setup', ...links], { ...io, ask })).toBe(1);
    expect(errors).toContain(`${claude}: It changed while you were reviewing`);
    expect(read(claude)).toBe('Edited meanwhile\n');
  });

  it('touches nothing when any file is unreadable as text', async () => {
    writeFileSync(codex, Buffer.from([0xff, 0xfe, 0x41]));
    expect(await run(install, io)).toBe(1);
    expect(errors).toContain(`${codex}: It could not be read as UTF-8`);
    expect(existsSync(claude)).toBe(false);
  });
});

describe('remove', () => {
  it('takes the block out of every file and restores the text', async () => {
    writeFileSync(claude, '# Mine\n');
    await run(install, io);
    writeFileSync(override, 'Override\n');
    await run(install, io);
    expect(await run(['remove', '--yes'], io)).toBe(0);
    expect([claude, codex, override].map(read)).toEqual(['# Mine\n', '', 'Override\n']);
    output = '';
    expect(await run(['remove', '--yes'], io)).toBe(0);
    expect(output).toContain('Nothing to remove');
  });

  it('previews first', async () => {
    await run(install, io);
    expect(await run(['remove', '--dry-run'], io)).toBe(0);
    expect(read(claude)).toContain(link);
  });
});

describe('arguments', () => {
  it('prints only the app text, ready to copy', async () => {
    expect(await run(['app-text', '--database', link], io)).toBe(0);
    expect(output).toMatch(/^Hand-offs between my AI tools/);
    expect(output).toContain(link);
  });

  it.each([[[]], [['--help']], [['setup', '--help']]])('shows usage for %j', async (args) => {
    expect(await run(args, io)).toBe(0);
    expect(output).toMatch(/^Usage:/);
  });

  it.each([
    [['setup'], '--database is needed'],
    [['setup', '--database', link], '--skill is needed'],
    [['setup', '--database', 'nope', '--skill', link], '--database: Not a link'],
    [['launch'], 'Unknown command: launch'],
    [['setup', 'twice'], 'Unexpected argument: twice'],
    [['setup', '--wat'], '--wat'],
  ])('explains %j', async (args, reason) => {
    expect(await run(args, io)).toBe(1);
    expect(errors).toContain(reason);
  });

  it('explains a failure that is not an Error object', async () => {
    const ask = vi.fn().mockRejectedValue('terminal gone');
    expect(await run(['setup', ...links], { ...io, ask })).toBe(1);
    expect(errors).toBe('Error: terminal gone\n');
  });
});

it('cleans up its temporary file when a write fails', () => {
  const missing = join(home, 'missing', 'CLAUDE.md');
  const change = { label: 'x', path: missing, before: null, after: 'text' };
  expect(() => replaceText(change, join(home, 'backups'))).toThrow('ENOENT');
  expect(existsSync(join(home, 'missing'))).toBe(false);
});
