// Disposable two-laptop Git fixture for offline sync tests.
//
// Each laptop gets its own fake home, project root, Git identity and backup checkout.
// Both checkouts clone one local bare remote. Git runs with an environment built from
// scratch: no system or user config, no hooks, no templates, no credential prompts and
// only local file transport. Every commit uses a fixed date, so a fresh fixture always
// starts from the same commit. Nothing here touches the developer's home or the network.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** A synthetic agent file, with its live location and its backup copy under `data/<source>/`. */
export interface SeedFile {
  readonly source: string;
  readonly path: string;
  readonly live: { readonly base: 'home' | 'project'; readonly path: string };
  readonly content: string;
  readonly executable?: boolean;
}

export interface GitResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Laptop {
  readonly name: string;
  readonly home: string;
  readonly projectRoot: string;
  readonly checkout: string;
  /** The isolated environment Git runs with: only PATH is inherited. */
  readonly env: Readonly<NodeJS.ProcessEnv>;
  /** Where the agent itself keeps this file on this laptop. */
  livePath(file: SeedFile): string;
  /** The backed-up copy inside this laptop's checkout. */
  dataPath(file: SeedFile): string;
  /** Runs Git in the checkout and returns raw stdout. Throws on a non-zero exit. */
  git(args: readonly string[]): string;
  /** Runs Git in the checkout and reports the exit status instead of throwing. */
  tryGit(args: readonly string[]): GitResult;
}

export interface TwoLaptops {
  readonly root: string;
  readonly remote: string;
  readonly startCommit: string;
  readonly files: readonly SeedFile[];
  readonly a: Laptop;
  readonly b: Laptop;
  /** Removes every file the fixture created. Safe to call more than once. */
  cleanup(): void;
}

export interface TreeEntry {
  readonly mode: string;
  readonly blob: string;
}

export interface TwoLaptopsOptions {
  /** Directory that receives the fixture's temporary root. Defaults to the OS temp dir. */
  readonly parent?: string;
  /** Files seeded into the shared starting commit and both live homes. */
  readonly files?: readonly SeedFile[];
}

export const SYNTHETIC_FILES: readonly SeedFile[] = [
  {
    source: 'claude',
    path: 'CLAUDE.md',
    live: { base: 'home', path: '.claude/CLAUDE.md' },
    content: '# Synthetic global instructions\n\n- Prefer small, reviewed commits.\n',
  },
  {
    source: 'claude',
    path: 'projects/atlas/CLAUDE.md',
    live: { base: 'project', path: 'CLAUDE.md' },
    content: '# Atlas (synthetic project)\n\nRun the test suite before pushing.\n',
  },
  {
    source: 'claude',
    path: 'hooks/session-start.sh',
    live: { base: 'home', path: '.claude/hooks/session-start.sh' },
    content: '#!/bin/sh\necho "synthetic session start"\n',
    executable: true,
  },
  {
    source: 'codex',
    path: 'AGENTS.md',
    live: { base: 'home', path: '.codex/AGENTS.md' },
    content: '# Synthetic Codex guidance\n\nUse the repository formatter.\n',
  },
];

const FIXED_DATE = '2026-01-01T00:00:00+00:00';
const SOURCE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const LAYOUTS = [
  { name: 'a', label: 'Laptop A', project: 'code/atlas', checkout: '.aisyncing/backup' },
  { name: 'b', label: 'Laptop B', project: 'Projects/client work/atlas', checkout: 'sync/backup' },
] as const;
type Layout = (typeof LAYOUTS)[number];

/** Path of a seed file's backup copy inside the repository, as Git names it. */
export function gitPath(file: SeedFile): string {
  return `data/${file.source}/${file.path}`;
}

/** Permission bits of a file on disk, such as 0o755. */
export function fileMode(path: string): number {
  return statSync(path).mode & 0o777;
}

/** The bytes of a seed file's backup copy at a Git ref, read without touching the work tree. */
export function readAt(laptop: Laptop, ref: string, file: SeedFile): string {
  return laptop.git(['show', `${ref}:${gitPath(file)}`]);
}

/** The Git mode (100644 or 100755) and blob ID recorded for a seed file at a ref. */
export function treeEntry(laptop: Laptop, ref: string, file: SeedFile): TreeEntry {
  const match = /^(\d{6}) blob (\w+)\t/.exec(laptop.git(['ls-tree', ref, gitPath(file)]));
  if (match === null) throw new Error(`${gitPath(file)} is not a file at ${ref}`);
  return { mode: String(match[1]), blob: String(match[2]) };
}

/**
 * Test plumbing that stands in for the existing backup job: copy live files into the
 * checkout with their modes, then commit. Returns the new commit. It never pushes.
 */
export function simulateBackup(
  laptop: Laptop,
  files: readonly SeedFile[],
  message: string,
): string {
  for (const file of files) {
    copyFileSync(laptop.livePath(file), laptop.dataPath(file));
    chmodSync(laptop.dataPath(file), fileMode(laptop.livePath(file)));
  }
  laptop.git(['add', '--all']);
  laptop.git(['commit', '--quiet', '--message', message]);
  return laptop.git(['rev-parse', 'HEAD']).trim();
}

function relativeSegments(path: string): string[] {
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s.includes('\\'))) {
    throw new Error(`Unsafe relative path in seed file: ${JSON.stringify(path)}`);
  }
  return segments;
}

function checkSeed(file: SeedFile): SeedFile {
  if (!SOURCE_NAME.test(file.source)) {
    throw new Error(`Unsafe source name in seed file: ${JSON.stringify(file.source)}`);
  }
  relativeSegments(file.path);
  relativeSegments(file.live.path);
  return file;
}

function runGit(env: Readonly<NodeJS.ProcessEnv>, cwd: string, args: readonly string[]) {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function mustGit(env: Readonly<NodeJS.ProcessEnv>, cwd: string, args: readonly string[]) {
  const result = runGit(env, cwd, args);
  if (result.status !== 0) {
    const detail = result.stderr.trim();
    throw new Error(`git ${args.join(' ')} exited with ${String(result.status)}: ${detail}`);
  }
  return result.stdout;
}

function gitConfig(layout: Layout, hooks: string): string {
  return [
    '[user]',
    `\tname = ${layout.label}`,
    `\temail = laptop-${layout.name}@example.invalid`,
    '[init]\n\tdefaultBranch = main',
    `[core]\n\thooksPath = ${JSON.stringify(hooks)}\n\tautocrlf = false\n\tfileMode = true`,
    '[commit]\n\tgpgSign = false',
    '[credential]\n\thelper =',
    '[protocol]\n\tallow = never',
    '[protocol "file"]\n\tallow = always',
    '',
  ].join('\n');
}

function isolatedEnv(root: string, home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_TEMPLATE_DIR: join(home, '.git-template'),
    GIT_CEILING_DIRECTORIES: root,
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_DATE: FIXED_DATE,
    GIT_COMMITTER_DATE: FIXED_DATE,
    LANG: 'C',
    LC_ALL: 'C',
  };
}

function makeLaptop(root: string, layout: Layout): Laptop {
  const home = join(root, layout.name, 'home');
  const projectRoot = join(home, ...layout.project.split('/'));
  const checkout = join(home, ...layout.checkout.split('/'));
  const hooks = join(home, '.git-hooks-disabled');
  for (const dir of [projectRoot, hooks, join(home, '.git-template'), join(home, '.config')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(home, '.gitconfig'), gitConfig(layout, hooks));
  const env = isolatedEnv(root, home);
  return {
    name: layout.name,
    home,
    projectRoot,
    checkout,
    env,
    livePath: (file) =>
      join(file.live.base === 'home' ? home : projectRoot, ...file.live.path.split('/')),
    dataPath: (file) => join(checkout, 'data', file.source, ...file.path.split('/')),
    git: (args) => mustGit(env, checkout, args),
    tryGit: (args) => runGit(env, checkout, args),
  };
}

function writeSeed(path: string, file: SeedFile): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, file.content);
  chmodSync(path, file.executable === true ? 0o755 : 0o644);
}

function build(root: string, files: readonly SeedFile[]): TwoLaptops {
  const [a, b] = [makeLaptop(root, LAYOUTS[0]), makeLaptop(root, LAYOUTS[1])];
  const remote = join(root, 'remote.git');
  mustGit(a.env, root, ['init', '--bare', '--initial-branch=main', remote]);
  mustGit(a.env, root, ['clone', '--quiet', remote, a.checkout]);
  for (const file of files) writeSeed(a.dataPath(file), file);
  a.git(['add', '--all']);
  a.git(['commit', '--quiet', '--message', 'Seed synthetic agent files']);
  a.git(['push', '--quiet', 'origin', 'main']);
  mustGit(b.env, root, ['clone', '--quiet', remote, b.checkout]);
  for (const laptop of [a, b]) {
    for (const file of files) writeSeed(laptop.livePath(file), file);
  }
  const startCommit = a.git(['rev-parse', 'HEAD']).trim();
  const cleanup = () => {
    rmSync(root, { recursive: true, force: true });
  };
  return { root, remote, startCommit, files, a, b, cleanup };
}

/** Creates the fixture. The caller must call `cleanup`, or use `withTwoLaptops` instead. */
export function createTwoLaptops(options: TwoLaptopsOptions = {}): TwoLaptops {
  const files = (options.files ?? SYNTHETIC_FILES).map(checkSeed);
  const parent = options.parent ?? tmpdir();
  const root = realpathSync(mkdtempSync(join(parent, 'aisyncing-two-laptops-')));
  try {
    return build(root, files);
  } catch (error: unknown) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

/** Runs `test` against a fresh fixture and always removes it, even when `test` throws. */
export async function withTwoLaptops<T>(
  test: (laptops: TwoLaptops) => T | Promise<T>,
  options: TwoLaptopsOptions = {},
): Promise<T> {
  const laptops = createTwoLaptops(options);
  try {
    return await test(laptops);
  } finally {
    laptops.cleanup();
  }
}
