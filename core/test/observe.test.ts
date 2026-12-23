import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inspectFile, nodeFileSystem, observeFile } from '../src/observe.ts';
import type { Eligibility, ObserverFileSystem } from '../src/observe.ts';

// Every tree is disposable and synthetic. Nothing outside the temporary directory is read.
let base = '';
let root = '';
const text = '# Synthetic notes\n';
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'aisync-observe-')));
  root = join(base, 'root');
  mkdirSync(join(root, 'docs', 'deep'), { recursive: true });
  writeFileSync(join(root, 'docs', 'notes.md'), text);
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const request = (path: string, eligibility: Eligibility = 'eligible', at = root) => ({
  root: at,
  path,
  eligibility,
});
const inspect = (path: string, fs?: ObserverFileSystem) => inspectFile(request(path), fs);
const faults = (overrides: Partial<ObserverFileSystem>) => ({ ...nodeFileSystem, ...overrides });
const failure = (code: string) => Object.assign(new Error(`synthetic ${code}`), { code });
const unavailable = (reason: string) => ({ value: 'unavailable', reason });
const notes = () => join(root, 'docs', 'notes.md');
const afterClose = (action: () => void) =>
  faults({
    close: (descriptor) => {
      nodeFileSystem.close(descriptor);
      action();
    },
  });

describe('present files', () => {
  it('hashes the exact raw bytes of text, binary and empty files', () => {
    const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i % 256);
    writeFileSync(join(root, 'blob.bin'), bytes);
    writeFileSync(join(root, 'empty'), '');
    const version = { blob: sha(text), executable: false };
    expect(inspect('docs/notes.md')).toEqual({ value: version, reason: 'present' });
    expect(observeFile(request('blob.bin'))).toEqual({ blob: sha(bytes), executable: false });
    expect(observeFile(request('empty'))).toEqual({ blob: sha(''), executable: false });
  });

  it('reports a mode-only change with the same blob, using only the owner execute bit', () => {
    chmodSync(notes(), 0o654);
    expect(observeFile(request('docs/notes.md'))).toEqual({ blob: sha(text), executable: false });
    chmodSync(notes(), 0o755);
    expect(observeFile(request('docs/notes.md'))).toEqual({ blob: sha(text), executable: true });
  });

  it('ignores timestamps', () => {
    const before = observeFile(request('docs/notes.md'));
    utimesSync(notes(), new Date(2001, 0, 1), new Date(2001, 0, 1));
    expect(observeFile(request('docs/notes.md'))).toEqual(before);
  });

  it('writes nothing to the observed file or its folder', () => {
    const stamp = (path: string) => {
      const { mode, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
      return [mode, mtimeNs, ctimeNs];
    };
    const before = [stamp(notes()), stamp(join(root, 'docs'))];
    inspect('docs/notes.md');
    expect([stamp(notes()), stamp(join(root, 'docs'))]).toEqual(before);
    expect(readFileSync(notes(), 'utf8')).toBe(text);
  });
});

describe('confirmed absence and unavailable sources', () => {
  it('reports a missing leaf or a missing parent beneath a verified root as absent', () => {
    expect(inspect('docs/missing.md')).toEqual({ value: null, reason: 'absent' });
    expect(inspect('docs/gone/deeper/missing.md')).toEqual({ value: null, reason: 'absent' });
  });

  it('refuses a symlink above the selected root', () => {
    const alias = join(base, 'alias');
    symlinkSync(root, alias);
    const at = join(alias, 'docs');
    expect(inspectFile(request('notes.md', 'eligible', at))).toEqual(
      unavailable('root-unavailable'),
    );
  });

  it('never reports deletion for a missing, file or symlinked root', () => {
    symlinkSync(root, join(base, 'link'));
    for (const at of [join(base, 'unmounted'), notes(), join(base, 'link')]) {
      const observed = inspectFile(request('docs/notes.md', 'eligible', at));
      expect(observed).toEqual(unavailable('root-unavailable'));
    }
  });

  it.each([
    ['a symlinked leaf', 'docs/link.md', 'notes.md', 'docs/link.md'],
    ['a dangling symlink', 'docs/dead.md', 'nowhere', 'docs/dead.md'],
    ['a symlinked parent', 'docs/out', '../../outside', 'docs/out/a.md'],
    ['a nested symlink', 'docs/deep/loop', '../..', 'docs/deep/loop/docs/notes.md'],
  ])('reports %s as a symlink', (_, link, target, path) => {
    symlinkSync(target, join(root, link));
    expect(inspect(path)).toEqual(unavailable('symlink'));
  });

  it('reports folders, files used as folders and FIFOs as not regular', () => {
    execFileSync('mkfifo', [join(root, 'pipe')]);
    for (const path of ['docs', 'docs/notes.md/child', 'pipe']) {
      expect(inspect(path)).toEqual(unavailable('not-regular'));
    }
  });
});

describe('inputs skipped before filesystem access', () => {
  let calls = 0;
  const counted = faults({
    lstat: (path) => {
      calls += 1;
      return nodeFileSystem.lstat(path);
    },
  });
  beforeEach(() => {
    calls = 0;
  });

  it.each(['disabled', 'excluded'] as const)('skips %s inputs', (eligibility) => {
    const observed = inspectFile(request('docs/notes.md', eligibility), counted);
    expect([observed, calls]).toEqual([unavailable('ineligible'), 0]);
  });

  it.each([
    ['traversal', null, '../root/docs/notes.md'],
    ['an absolute path', null, '/etc/hosts'],
    ['an empty segment', null, 'docs//notes.md'],
    ['a dot segment', null, 'docs/./notes.md'],
    ['a trailing slash', null, 'docs/'],
    ['an empty path', null, ''],
    ['a NUL byte', null, 'docs/notes.md\0.txt'],
    ['a backslash', null, 'docs\\file.md'],
    ['unpaired surrogate', null, 'docs/\ud800.md'],
    ['a relative root', 'root', 'docs/notes.md'],
    ['a root with traversal', '/tmp/../tmp', 'notes.md'],
    ['the filesystem root', '/', 'etc/hosts'],
  ])('rejects %s', (_, at, path) => {
    const observed = inspectFile(request(path, 'eligible', at ?? root), counted);
    expect([observed, calls]).toEqual([unavailable('unsafe-path'), 0]);
  });

  it('rejects malformed requests', () => {
    const malformed = { ...request('a.md'), eligibility: 'yes' };
    expect(() => {
      Reflect.apply(inspectFile, undefined, [malformed]);
    }).toThrow();
  });
});

describe('fault injection', () => {
  it('reports permission failures on a parent or on open as inaccessible', () => {
    const lstat = (path: string) => {
      if (path.endsWith('/docs')) throw failure('EACCES');
      return nodeFileSystem.lstat(path);
    };
    const open = () => {
      throw failure('EACCES');
    };
    expect(inspect('docs/notes.md', faults({ lstat }))).toEqual(unavailable('inaccessible'));
    expect(inspect('docs/notes.md', faults({ open }))).toEqual(unavailable('inaccessible'));
  });

  it('reports a read failure as inaccessible and still closes the file', () => {
    let open = 0;
    const fs = faults({
      open: (path) => {
        open += 1;
        return nodeFileSystem.open(path);
      },
      read: () => {
        throw failure('EIO');
      },
      close: (descriptor) => {
        open -= 1;
        nodeFileSystem.close(descriptor);
      },
    });
    expect([inspect('docs/notes.md', fs), open]).toEqual([unavailable('inaccessible'), 0]);
  });
});

describe('read stability', () => {
  it('reports a concurrent edit during the read as unstable', () => {
    const fs = faults({
      read: (descriptor, buffer) => {
        const count = nodeFileSystem.read(descriptor, buffer);
        if (count > 0) writeFileSync(notes(), 'edited during the read\n');
        return count;
      },
    });
    expect(inspect('docs/notes.md', fs)).toEqual(unavailable('unstable'));
  });

  it('stops when more bytes arrive than the original size', () => {
    let reads = 0;
    const read = () => (++reads === 1 ? text.length + 1 : 0);
    expect(inspect('docs/notes.md', faults({ read }))).toEqual(unavailable('unstable'));
    expect(reads).toBe(1);
  });

  it('reports a short read as unstable', () => {
    expect(inspect('docs/notes.md', faults({ read: () => 0 }))).toEqual(unavailable('unstable'));
  });
});

describe('identity rechecks', () => {
  it('does not confirm absence if the file appears during inspection', () => {
    const target = join(root, 'created.md');
    const lstat = (path: string) => {
      try {
        return nodeFileSystem.lstat(path);
      } catch (error) {
        writeFileSync(target, text);
        throw error;
      }
    };
    expect(inspect('created.md', faults({ lstat }))).toEqual(unavailable('unstable'));
  });

  it('reports a file swapped between lstat and open as unstable', () => {
    const open = (path: string) => {
      renameSync(path, `${path}.old`);
      writeFileSync(path, text);
      return nodeFileSystem.open(path);
    };
    expect(inspect('docs/notes.md', faults({ open }))).toEqual(unavailable('unstable'));
  });

  it('reports a file replaced or deleted after the read as unstable, not absent', () => {
    // An atomic save: a new inode with the same bytes.
    const swap = afterClose(() => {
      writeFileSync(`${notes()}.new`, text);
      renameSync(`${notes()}.new`, notes());
    });
    expect(inspect('docs/notes.md', swap)).toEqual(unavailable('unstable'));
    const remove = afterClose(() => {
      rmSync(notes());
    });
    expect(inspect('docs/notes.md', remove)).toEqual(unavailable('unstable'));
  });
});

describe('parent identity rechecks', () => {
  it.each([
    ['present', 'docs/notes.md'],
    ['absent', 'docs/missing.md'],
    ['under a missing parent', 'docs/gone/missing.md'],
  ])('reports a parent swapped during a %s observation as unstable', (_, path) => {
    let swapped = false;
    const lstat = (target: string) => {
      const result = nodeFileSystem.lstat(target);
      if (target.endsWith('/docs') && !swapped) {
        swapped = true;
        renameSync(target, `${target}-old`);
        mkdirSync(target);
        writeFileSync(join(target, 'notes.md'), text);
      }
      return result;
    };
    expect(inspect(path, faults({ lstat }))).toEqual(unavailable('unstable'));
  });
});
