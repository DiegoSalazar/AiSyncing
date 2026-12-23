import { createHash } from 'node:crypto';
import { it, expect } from 'vitest';
import * as fc from 'fast-check';
import { Replica, type Revision, type Snapshot, type Key } from '../src/index.ts';

const scope = { space: 'work', project: 'atlas' };
const key: Key = { kind: 'memory', id: 'runner' };
const source = { device: 'mac', agent: 'cli' };
function fresh(device: string, value: string | null): Replica {
  const node = new Replica(scope);
  node.edit({ source: { ...source, device }, key, value, expected: [] });
  return node;
}
function joined(...items: Replica[]): Replica {
  const node = new Replica(scope);
  for (const item of items) node.merge(item.snapshot());
  return node;
}
function heads(node: Replica): string[] {
  return node.heads(key).map((r) => r.hash);
}
function sum(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function revision(node: Replica): Revision {
  const first = node.heads(key).at(0);
  if (!first) throw new Error('missing fixture');
  return first;
}
function bundle(revisions: Revision[]): Snapshot {
  const data = { version: 1 as const, scope, revisions };
  return { ...data, digest: sum(data) };
}
function rehash(item: Revision, parents: string[]): Revision {
  const { hash, ...body } = item;
  expect(hash).toHaveLength(64);
  return { ...body, parents, hash: sum({ ...body, parents }) };
}

it('preserves an edit racing a deletion, requires review, and never resurrects on replay', () => {
  const a = fresh('mac', 'keep me');
  const b = joined(a);
  const before = joined(a);
  a.edit({ key, source, value: null, expected: heads(a) });
  b.edit({ key, source, value: 'offline', expected: heads(b) });
  a.merge(b.snapshot());
  expect(a.heads(key).map((r) => r.value)).toEqual(expect.arrayContaining([null, 'offline']));
  const change = { source, key, value: null, expected: heads(a).reverse() };
  expect(() => a.edit(change)).toThrow('Explicit');
  const removal = a.resolve(change);
  a.merge(before.snapshot());
  expect(a.heads(key)).toEqual([removal]);
  expect(a.snapshot().revisions).toHaveLength(4);
  expect(() => a.resolve({ ...change, expected: heads(a) })).toThrow('competing');
});
it('invalidates a pending resolution on third-device arrival but permits unrelated writes', () => {
  const node = joined(fresh('a', 'a'), fresh('b', 'b'));
  const expected = heads(node);
  node.merge(fresh('c', 'c').snapshot());
  expect(() => node.resolve({ source, key, value: 'outdated', expected })).toThrow('Stale');
  const different: Key = { ...key, kind: 'config' };
  node.edit({ source, key: different, value: 'config', expected: [] });
  expect(node.heads(different)).toHaveLength(1);
  expect(node.heads(key)).toHaveLength(3);
  expect(() => node.edit({ key, source, value: 'new', expected: [] })).toThrow('Stale');
});

it('restores a complete project and isolates records from mutable callers', () => {
  const node = fresh('a', 'original');
  const snapshot = node.snapshot();
  const restored = new Replica(scope);
  restored.merge(JSON.parse(JSON.stringify(snapshot)));
  snapshot.revisions.length = 0;
  revision(restored).value = 'changed';
  expect(restored.snapshot()).toEqual(node.snapshot());
  expect(revision(restored).value).toBe('original');
});

it('rejects malformed, foreign and incomplete histories before mutating anything', () => {
  const node = fresh('a', 'a');
  const prior = node.snapshot();
  const other = revision(fresh('b', 'b'));
  const invalid = [
    null,
    { ...prior, version: 2 },
    { ...prior, revisions: [] },
    bundle([other, other]),
    bundle([other, { ...other, hash: '0'.repeat(64) }]),
    bundle([{ ...other, scope: { ...scope, space: 'personal' } }]),
    bundle([rehash(other, [other.hash])]),
    bundle([other, rehash(other, [other.hash, other.hash])]),
  ];
  for (const input of invalid) {
    expect(() => {
      node.merge(input);
    }).toThrow();
    expect(node.snapshot()).toEqual(prior);
  }
  expect(() => {
    new Replica({ ...scope, project: 'other' }).merge(prior);
  }).toThrow('Wrong space');
  expect(() => {
    new Replica({ ...scope, space: 'personal' }).merge(prior);
  }).toThrow('Wrong space');
  expect(() => new Replica({ ...scope, project: '../bad' })).toThrow();
});
it('rejects references to a different logical record', () => {
  const node = fresh('a', 'one');
  const first = revision(node);
  const other = node.edit({ key: { ...key, id: 'second' }, source, value: 'two', expected: [] });
  expect(() => {
    node.merge(bundle([first, rehash(other, [first.hash])]));
  }).toThrow('unrelated');
});
it('converges across order, grouping and replay with generated offline histories', async () => {
  const histories = fc.array(fc.option(fc.string()), { minLength: 1, maxLength: 5 });
  await fc.assert(
    fc.property(histories, histories, histories, (one, two, three) => {
      const base = fresh('seed', 'v1');
      const [a, b, c] = [one, two, three].map((values, i) => {
        const node = joined(base);
        for (const value of values) {
          node.edit({
            key,
            source: { ...source, device: 'd' + String(i) },
            value,
            expected: heads(node),
          });
        }
        return node;
      });
      if (!a || !b || !c) throw new Error('expected three devices');
      const left = joined(joined(a, b), c);
      const right = joined(c, joined(b, a), c, b);
      expect(left.snapshot()).toEqual(right.snapshot());
      expect(heads(left)).toHaveLength(3);
    }),
    { numRuns: 100, seed: 12345 },
  );
});
