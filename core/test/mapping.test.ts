import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mapPaths, resolveKey, type FileKey, type RootMapping } from '../src/mapping.ts';

// Synthetic homes only. No path here exists on any real machine.
const atlasA: RootMapping = {
  space: 'personal',
  project: 'atlas',
  source: 'repo',
  root: '/home/ada/code/atlas',
};
const atlasB: RootMapping = { ...atlasA, root: '/Users/grace.h/Projects/My Atlas (2026)' };
const workA: RootMapping = { ...atlasA, space: 'work', root: '/home/ada/work/atlas' };
const workB: RootMapping = { ...workA, root: '/Users/grace.h/Clients/atlas' };
const claudeA: RootMapping = { ...atlasA, source: 'claude', root: '/home/ada/.claude/atlas' };
const laptopA = [atlasA, workA, claudeA];
const laptopB = [atlasB, workB];

const key = (base: RootMapping, path: string): FileKey => ({
  space: base.space,
  project: base.project,
  source: base.source,
  path,
});

describe('mapPaths', () => {
  it('maps the same project under two different homes to the same key', () => {
    const [onA] = mapPaths(laptopA, ['/home/ada/code/atlas/docs/notes.md']);
    const [onB] = mapPaths(laptopB, ['/Users/grace.h/Projects/My Atlas (2026)/docs/notes.md']);
    const expected = key(atlasA, 'docs/notes.md');
    expect(onA).toEqual({
      status: 'mapped',
      input: '/home/ada/code/atlas/docs/notes.md',
      key: expected,
    });
    expect(onB).toMatchObject({ status: 'mapped', key: expected });
  });

  it('keeps work, personal and source keys apart for identical relative paths', () => {
    const results = mapPaths(laptopA, [
      '/home/ada/code/atlas/AGENTS.md',
      '/home/ada/work/atlas/AGENTS.md',
      '/home/ada/.claude/atlas/AGENTS.md',
    ]);
    const keys = results.map((r) => (r.status === 'mapped' ? JSON.stringify(r.key) : r.reason));
    expect(new Set(keys).size).toBe(3);
    expect(results.map((r) => r.status)).toEqual(['mapped', 'mapped', 'mapped']);
    expect(results[1]).toMatchObject({ key: { space: 'work', path: 'AGENTS.md' } });
    expect(results[2]).toMatchObject({ key: { source: 'claude', path: 'AGENTS.md' } });
  });

  it('preserves the original spelling of safe paths with spaces and punctuation', () => {
    const input = "/home/ada/code/atlas/Notes & Plans/ünïcödé, it's (v2) #1.md";
    expect(mapPaths(laptopA, [input])).toEqual([
      { status: 'mapped', input, key: key(atlasA, "Notes & Plans/ünïcödé, it's (v2) #1.md") },
    ]);
  });
});

describe('mapPaths rejects unsafe and unmapped input', () => {
  it.each([
    ['relative input', 'home/ada/code/atlas/a.md'],
    ['traversal', '/home/ada/code/atlas/../work/atlas/a.md'],
    ['current directory segment', '/home/ada/code/atlas/./a.md'],
    ['empty segment', '/home/ada/code/atlas//a.md'],
    ['trailing slash', '/home/ada/code/atlas/docs/'],
    ['backslash', '/home/ada/code/atlas/docs\\a.md'],
    ['line break', '/home/ada/code/atlas/a\nb.md'],
    ['escape character', '/home/ada/code/atlas/\u001b[31ma.md'],
    ['delete character', '/home/ada/code/atlas/a\u007f.md'],
    ['empty string', ''],
    ['unpaired surrogate', '/home/ada/code/atlas/\ud800.md'],
  ])('blocks %s as unsafe', (_, input) => {
    expect(mapPaths(laptopA, [input])).toEqual([{ status: 'blocked', input, reason: 'unsafe' }]);
  });

  it.each([
    ['a prefix lookalike', '/home/ada/code/atlas2/a.md'],
    ['a path outside every root', '/home/ada/notes.md'],
    ['the root directory itself', '/home/ada/code/atlas'],
    ['a parent of the root', '/home/ada/code'],
  ])('reports %s as unmapped', (_, input) => {
    expect(mapPaths(laptopA, [input])).toEqual([{ status: 'blocked', input, reason: 'unmapped' }]);
  });

  it('never uses a basename alone', () => {
    const results = mapPaths(laptopA, ['/tmp/atlas/a.md', '/srv/home/ada/code/atlas/a.md']);
    expect(results.map((r) => r.status === 'blocked' && r.reason)).toEqual([
      'unmapped',
      'unmapped',
    ]);
  });
});

describe('mapPaths with duplicate and overlapping roots', () => {
  it('collapses identical duplicate mappings', () => {
    const [result] = mapPaths([atlasA, { ...atlasA }], ['/home/ada/code/atlas/a.md']);
    expect(result).toMatchObject({ status: 'mapped', key: key(atlasA, 'a.md') });
  });

  it.each([
    ['one root mapped to two projects', [atlasA, { ...atlasA, project: 'zephyr' }]],
    ['one root mapped to two spaces', [atlasA, { ...atlasA, space: 'work' }]],
    ['one project source in two roots', [atlasA, { ...atlasA, root: '/home/ada/other' }]],
    ['nested roots', [atlasA, { ...claudeA, root: '/home/ada/code/atlas/.claude' }]],
  ])('blocks %s as ambiguous without choosing a winner', (_, roots) => {
    const input = '/home/ada/code/atlas/.claude/a.md';
    expect(mapPaths(roots, [input])).toEqual([{ status: 'blocked', input, reason: 'ambiguous' }]);
  });
});

describe('scope isolation on the destination', () => {
  it.each([
    ['', 'notes.md'],
    ['/Work', 'Work/a.md'],
    ['/Work', 'work/a.md'],
    ['/Work', 'Work'],
    ['/café', 'cafe\u0301/a.md'],
  ])('blocks competing root %s for %s in both directions', (suffix, path) => {
    const roots = [atlasA, { ...workA, root: atlasA.root + suffix }];
    const blocked = { status: 'blocked', reason: 'ambiguous' };
    const input = atlasA.root + '/' + path;
    expect(mapPaths(roots, [input])).toEqual([{ ...blocked, input }]);
    expect(resolveKey(key(atlasA, path), roots)).toEqual(blocked);
  });
});

describe('mapPaths collisions', () => {
  it.each([
    ['case', 'README.md', 'readme.md'],
    ['Unicode normalization', 'caf\u00e9.md', 'cafe\u0301.md'],
    ['case and normalization together', 'CAF\u00c9.md', 'cafe\u0301.md'],
    ['a special case fold', 'stra\u00dfe.md', 'STRASSE.md'],
    ['a directory prefix', 'Docs/a.md', 'docs/b.md'],
    ['a file used as a directory', 'docs', 'docs/b.md'],
  ])('blocks every path in a %s collision', (_, one, two) => {
    const inputs = [`${atlasA.root}/${one}`, `${atlasA.root}/${two}`, `${atlasA.root}/other.md`];
    const results = mapPaths(laptopA, inputs);
    expect(results.map((r) => (r.status === 'blocked' ? r.reason : r.status))).toEqual([
      'collision',
      'collision',
      'mapped',
    ]);
  });

  it('allows the same folded name in different spaces and sources', () => {
    const results = mapPaths(laptopA, [
      '/home/ada/code/atlas/README.md',
      '/home/ada/work/atlas/readme.md',
      '/home/ada/.claude/atlas/Readme.md',
    ]);
    expect(results.every((r) => r.status === 'mapped')).toBe(true);
  });

  it('treats a repeated input as the same file, not a collision', () => {
    const input = '/home/ada/code/atlas/a.md';
    const results = mapPaths(laptopA, [input, input]);
    expect(results).toEqual([results[0], results[0]]);
    expect(results[0]?.status).toBe('mapped');
  });
});

describe('mapPaths input handling', () => {
  it('returns an empty batch for no candidates and leaves inputs unchanged', () => {
    const roots = structuredClone(laptopA);
    const paths = ['/home/ada/code/atlas/a.md'];
    expect(mapPaths(roots, [])).toEqual([]);
    mapPaths(roots, paths);
    expect(roots).toEqual(laptopA);
    expect(paths).toEqual(['/home/ada/code/atlas/a.md']);
  });

  it.each([
    ['a relative root', { ...atlasA, root: 'code/atlas' }],
    ['a root with traversal', { ...atlasA, root: '/home/ada/../ada/code/atlas' }],
    ['a root with a trailing slash', { ...atlasA, root: '/home/ada/code/atlas/' }],
    ['the filesystem root', { ...atlasA, root: '/' }],
    ['an invalid space', { ...atlasA, space: '../work' }],
    ['an unknown field', { ...atlasA, extra: true }],
  ])('rejects %s in the configuration', (_, root) => {
    expect(() => mapPaths([root], [])).toThrow();
  });

  it('rejects candidates that are not strings', () => {
    expect(() => {
      Reflect.apply(mapPaths, undefined, [laptopA, [42]]);
    }).toThrow();
  });
});

describe('resolveKey', () => {
  it('resolves a key against the other device root', () => {
    expect(resolveKey(key(atlasA, 'docs/notes.md'), laptopB)).toEqual({
      status: 'resolved',
      path: '/Users/grace.h/Projects/My Atlas (2026)/docs/notes.md',
    });
    expect(resolveKey(key(workA, 'AGENTS.md'), laptopB)).toEqual({
      status: 'resolved',
      path: '/Users/grace.h/Clients/atlas/AGENTS.md',
    });
  });

  it('reports a source the device has not selected as unmapped', () => {
    expect(resolveKey(key(claudeA, 'a.md'), laptopB)).toEqual({
      status: 'blocked',
      reason: 'unmapped',
    });
  });

  it('reports a project source with two roots as ambiguous', () => {
    const roots = [atlasB, { ...atlasB, root: '/Users/grace.h/old/atlas' }];
    expect(resolveKey(key(atlasA, 'a.md'), roots)).toEqual({
      status: 'blocked',
      reason: 'ambiguous',
    });
  });

  it.each(['/etc/passwd', '../outside.md', 'docs/../../x', 'a//b', '', 'a/', 'a\\b', 'a\tb'])(
    'blocks the unsafe relative path %j',
    (path) => {
      expect(resolveKey(key(atlasA, path), laptopB)).toEqual({
        status: 'blocked',
        reason: 'unsafe',
      });
    },
  );

  it('rejects malformed keys', () => {
    const bad = { ...key(atlasA, 'a.md'), space: '' };
    expect(() => resolveKey(bad, laptopB)).toThrow();
    expect(() => resolveKey({ ...key(atlasA, 'a.md'), root: '/' } as FileKey, laptopB)).toThrow();
  });
});

describe('invariants', () => {
  const segment = fc
    .string({ minLength: 1, maxLength: 8 })
    .filter((s) => !/[/\\\p{Cc}]/u.test(s) && s !== '.' && s !== '..');
  const relativePath = fc.array(segment, { minLength: 1, maxLength: 4 }).map((s) => s.join('/'));

  it('round trips between devices', async () => {
    await fc.assert(
      fc.property(relativePath, (path) => {
        const [onA] = mapPaths(laptopA, [`${atlasA.root}/${path}`]);
        if (onA?.status !== 'mapped') throw new Error('expected a mapping');
        const onB = resolveKey(onA.key, laptopB);
        if (onB.status !== 'resolved') throw new Error('expected a resolution');
        const [back] = mapPaths(laptopB, [onB.path]);
        expect(back).toMatchObject({ status: 'mapped', key: onA.key });
      }),
    );
  });

  it('gives the same result for each path whatever the input order', async () => {
    await fc.assert(
      fc.property(fc.uniqueArray(relativePath, { maxLength: 6 }), (paths) => {
        const inputs = paths.map((p) => `${atlasA.root}/${p}`);
        const forward = mapPaths(laptopA, inputs);
        const backward = mapPaths(laptopA, [...inputs].reverse());
        expect(backward).toEqual([...forward].reverse());
      }),
    );
  });
});
