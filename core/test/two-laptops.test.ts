import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createTwoLaptops,
  fileMode,
  gitPath,
  readAt,
  simulateBackup,
  SYNTHETIC_FILES,
  treeEntry,
  withTwoLaptops,
  type Laptop,
  type SeedFile,
  type TwoLaptops,
} from './support/two-laptops.ts';

function seed(source: string, path: string): SeedFile {
  const found = SYNTHETIC_FILES.find((f) => f.source === source && f.path === path);
  if (!found) throw new Error(`No synthetic file ${source}/${path}`);
  return found;
}
const globalInstructions = seed('claude', 'CLAUDE.md');
const projectNotes = seed('claude', 'projects/atlas/CLAUDE.md');
const hook = seed('claude', 'hooks/session-start.sh');
const codexGuide = seed('codex', 'AGENTS.md');

const head = (laptop: Laptop, ref = 'HEAD') => laptop.git(['rev-parse', ref]).trim();
const live = (laptop: Laptop, file: SeedFile) => readFileSync(laptop.livePath(file), 'utf8');
const snapshotLive = ({ files }: TwoLaptops, laptop: Laptop) =>
  files.map((file) => [live(laptop, file), fileMode(laptop.livePath(file))]);

function publishFromA(laptops: TwoLaptops): string {
  writeFileSync(laptops.a.livePath(globalInstructions), '# Synthetic\n\n- Changed on A.\n');
  const commit = simulateBackup(laptops.a, [globalInstructions], 'A updates instructions');
  laptops.a.git(['push', '--quiet', 'origin', 'main']);
  laptops.b.git(['fetch', '--quiet', 'origin']);
  return commit;
}

describe('fixture layout', () => {
  it('gives each laptop its own home, project root, checkout and identity', async () => {
    await withTwoLaptops(({ root, remote, startCommit, a, b }) => {
      expect(new Set([a.home, b.home, a.projectRoot, b.projectRoot]).size).toBe(4);
      expect(a.checkout.slice(a.home.length)).not.toBe(b.checkout.slice(b.home.length));
      expect(a.projectRoot.slice(a.home.length)).not.toBe(b.projectRoot.slice(b.home.length));
      for (const path of [remote, a.home, b.home, a.checkout, b.checkout]) {
        expect(path.startsWith(root + sep)).toBe(true);
      }
      for (const laptop of [a, b]) {
        expect(laptop.env.HOME).toBe(laptop.home);
        expect(laptop.env.HOME).not.toBe(process.env.HOME);
        expect(head(laptop)).toBe(startCommit);
        expect(laptop.git(['remote', 'get-url', 'origin']).trim()).toBe(remote);
      }
      expect(a.git(['config', 'user.email'])).not.toBe(b.git(['config', 'user.email']));
      expect(a.git(['-C', remote, 'rev-parse', '--is-bare-repository']).trim()).toBe('true');
    });
  });

  it('keeps live agent files apart from the checkout data tree', async () => {
    await withTwoLaptops(({ files, startCommit, a, b }) => {
      for (const laptop of [a, b]) {
        for (const file of files) {
          expect(laptop.livePath(file).startsWith(laptop.checkout + sep)).toBe(false);
          expect(live(laptop, file)).toBe(file.content);
          expect(readFileSync(laptop.dataPath(file), 'utf8')).toBe(file.content);
          expect(fileMode(laptop.livePath(file))).toBe(file.executable ? 0o755 : 0o644);
        }
      }
      expect(a.livePath(projectNotes).startsWith(a.projectRoot + sep)).toBe(true);
      expect(a.livePath(projectNotes)).not.toBe(b.livePath(projectNotes).replace(b.home, a.home));
      expect(treeEntry(a, startCommit, hook).mode).toBe('100755');
      expect(treeEntry(a, startCommit, codexGuide).mode).toBe('100644');
      const tracked = a.git(['ls-tree', '-r', '--name-only', startCommit]).trim().split('\n');
      expect(tracked.sort()).toEqual(files.map(gitPath).sort());
    });
  });
});

describe('git isolation', () => {
  it('reads Git config only from files inside the fixture', async () => {
    await withTwoLaptops(({ root, a }) => {
      const listing = a.git(['config', '--list', '--show-origin']).trim().split('\n');
      const origins = listing.map((line) => line.split('\t')[0] ?? '');
      expect(origins.length).toBeGreaterThan(0);
      for (const origin of origins) {
        expect(origin === 'file:.git/config' || origin.startsWith(`file:${root}${sep}`)).toBe(true);
      }
    });
  });

  it('refuses network transports and reports failing commands', async () => {
    await withTwoLaptops(({ a }) => {
      for (const url of ['https://example.invalid/r.git', 'ssh://example.invalid/r.git']) {
        const result = a.tryGit(['ls-remote', url]);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toMatch(/transport '(https|ssh)' not allowed/);
      }
      expect(() => a.git(['rev-parse', 'no-such-ref'])).toThrow(/exited with 128/);
    });
  });

  it('copies no template hooks and never runs a planted hook', async () => {
    await withTwoLaptops(({ a }) => {
      const hooks = join(a.checkout, '.git', 'hooks');
      expect(existsSync(hooks)).toBe(false);
      mkdirSync(hooks);
      const marker = join(a.home, 'hook-ran');
      writeFileSync(join(hooks, 'pre-commit'), `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
      chmodSync(join(hooks, 'pre-commit'), 0o755);
      a.git(['commit', '--quiet', '--allow-empty', '--message', 'Hooks stay disabled']);
      expect(existsSync(marker)).toBe(false);
    });
  });
});

describe('a backup reaching the second laptop', () => {
  it('lets B inspect the fetched bytes while its live copy is unchanged', async () => {
    await withTwoLaptops((laptops) => {
      const { a, b, startCommit } = laptops;
      const liveBefore = snapshotLive(laptops, b);
      const published = publishFromA(laptops);
      expect(head(b, 'origin/main')).toBe(published);
      expect(readAt(b, 'origin/main', globalInstructions)).toBe(live(a, globalInstructions));
      expect(b.git(['rev-list', '--count', 'HEAD..origin/main']).trim()).toBe('1');
      // Characterization: the backup succeeded, yet nothing on B has picked it up.
      expect(head(b)).toBe(startCommit);
      expect(readFileSync(b.dataPath(globalInstructions), 'utf8')).toBe(globalInstructions.content);
      expect(snapshotLive(laptops, b)).toEqual(liveBefore);
    });
  });
});

describe('offline edits on both laptops', () => {
  it('rejects the stale push and keeps both versions recoverable', async () => {
    await withTwoLaptops(({ a, b, remote, startCommit }) => {
      writeFileSync(a.livePath(codexGuide), 'A version\n');
      const fromA = simulateBackup(a, [codexGuide], 'A edits Codex guidance offline');
      writeFileSync(b.livePath(codexGuide), 'B version\n');
      chmodSync(b.livePath(hook), 0o644);
      const fromB = simulateBackup(b, [codexGuide, hook], 'B edits guidance and hook mode');

      a.git(['push', '--quiet', 'origin', 'main']);
      const stale = b.tryGit(['push', 'origin', 'main']);
      expect(stale.status).not.toBe(0);
      expect(stale.stderr).toMatch(/rejected/);
      expect(a.git(['-C', remote, 'rev-parse', 'main']).trim()).toBe(fromA);
      expect([head(b), live(b, codexGuide), live(a, codexGuide)]).toEqual([
        fromB,
        'B version\n',
        'A version\n',
      ]);

      b.git(['fetch', '--quiet', 'origin']);
      expect(readAt(b, 'origin/main', codexGuide)).toBe('A version\n');
      expect(readAt(b, 'HEAD', codexGuide)).toBe('B version\n');
      expect(treeEntry(b, 'HEAD', hook).mode).toBe('100644');
      expect(b.git(['merge-base', 'HEAD', 'origin/main']).trim()).toBe(startCommit);
    });
  });

  it('records a mode-only change without changing the bytes', async () => {
    await withTwoLaptops(({ b }) => {
      chmodSync(b.livePath(hook), 0o644);
      simulateBackup(b, [hook], 'B drops the executable bit');
      const [before, after] = [treeEntry(b, 'HEAD~1', hook), treeEntry(b, 'HEAD', hook)];
      expect([before.mode, after.mode]).toEqual(['100755', '100644']);
      expect(after.blob).toBe(before.blob);
      expect(b.git(['diff', '--raw', 'HEAD~1', 'HEAD']).trim()).toMatch(/^:100755 100644 /);
      expect(() => treeEntry(b, 'HEAD', { ...hook, path: 'missing.sh' })).toThrow(/not a file/);
    });
  });
});

describe('repeatability and cleanup', () => {
  it('produces identical commits on every run', async () => {
    const run = () =>
      withTwoLaptops((laptops) => ({
        root: laptops.root,
        start: laptops.startCommit,
        tree: laptops.a.git(['ls-tree', '-r', 'HEAD']),
        published: publishFromA(laptops),
      }));
    const [first, second] = [await run(), await run()];
    expect(second.root).not.toBe(first.root);
    expect({ ...second, root: '' }).toEqual({ ...first, root: '' });
  });

  const failure = new Error('synthetic failure');
  const thrower = (): number => {
    throw failure;
  };
  it.each([
    { name: 'returns', outcome: (): number => 42, settled: 42 },
    { name: 'throws', outcome: thrower, settled: failure },
    { name: 'rejects', outcome: () => Promise.reject(failure), settled: failure },
  ])('removes the fixture when the test $name', async ({ outcome, settled }) => {
    let root = '';
    const result = await withTwoLaptops((laptops) => {
      root = laptops.root;
      return outcome();
    }).catch((error: unknown) => error);
    expect(result).toBe(settled);
    expect(root).not.toBe('');
    expect(existsSync(root)).toBe(false);
  });

  it('allows repeated cleanup and stops Git once the fixture is gone', () => {
    const laptops = createTwoLaptops();
    laptops.cleanup();
    laptops.cleanup();
    expect(existsSync(laptops.root)).toBe(false);
    expect(() => laptops.a.tryGit(['status'])).toThrow(/ENOENT/);
    expect(() => laptops.b.git(['status'])).toThrow(/ENOENT/);
  });
});

describe('seed validation', () => {
  it('seeds caller-supplied files instead of the defaults', async () => {
    const live = { base: 'home', path: '.gemini/GEMINI.md' } as const;
    const note: SeedFile = { source: 'gemini', path: 'GEMINI.md', live, content: 'synthetic\n' };
    await withTwoLaptops(
      ({ b, startCommit }) => {
        expect(b.git(['ls-tree', '-r', '--name-only', startCommit]).trim()).toBe(gitPath(note));
        expect(readFileSync(b.livePath(note), 'utf8')).toBe(note.content);
      },
      { files: [note] },
    );
  });

  const inParent = (check: (parent: string) => void) => {
    const parent = mkdtempSync(join(tmpdir(), 'aisyncing-two-laptops-parent-'));
    try {
      check(parent);
      expect(readdirSync(parent)).toEqual([]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  };
  const file = (overrides: Partial<SeedFile>): SeedFile => ({ ...codexGuide, ...overrides });

  it.each([
    file({ path: '../escape.md' }),
    file({ path: '/etc/escape.md' }),
    file({ path: 'a//b.md' }),
    file({ path: './a.md' }),
    file({ path: 'a\\b.md' }),
    file({ live: { base: 'home', path: '../../outside' } }),
    file({ source: 'Bad Source' }),
  ])('rejects unsafe seed %# before creating anything', (bad) => {
    inParent((parent) => {
      expect(() => createTwoLaptops({ parent, files: [bad] })).toThrow(/Unsafe/);
    });
  });

  it('removes a half-built fixture when seeding fails', () => {
    inParent((parent) => {
      const clash = [file({ path: 'notes' }), file({ path: 'notes/inner.md' })];
      expect(() => createTwoLaptops({ parent, files: clash })).toThrow();
    });
  });
});
