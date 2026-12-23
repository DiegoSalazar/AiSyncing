import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Replica, previewHandoff, type Key } from '../src/index.ts';

const scope = { space: 'personal', project: 'rehearsal' };
const key: Key = { kind: 'memory', id: 'test-runner' };
const laptop = new Replica(scope);
const other = new Replica(scope);
const source = { agent: 'claude-code', device: 'laptop' };
const seed = laptop.edit({ key, source, value: 'Use npm', expected: [] });
other.merge(laptop.snapshot());
laptop.edit({ key, source, value: 'Use pnpm', expected: [seed.hash] });
other.edit({
  key,
  source: { agent: 'codex', device: 'desktop' },
  value: 'Use bun',
  expected: [seed.hash],
});
laptop.merge(other.snapshot());
const versions = laptop.heads(key);
assert.equal(versions.length, 2);
console.log(
  'After reconnect, both offline edits need review:',
  versions.map((v) => v.value),
);
const decision = laptop.resolve({
  key,
  source: { agent: 'human', device: 'laptop' },
  value: 'Use pnpm for this repo',
  expected: versions.map((v) => v.hash),
});
other.merge(laptop.snapshot());
assert.deepEqual(other.heads(key), [decision]);
console.log('After review, both devices agree:', decision.value);

const handoff: Key = { kind: 'handoff', id: 'preview' };
const note = readFileSync(new URL('../test/fixtures/handoff.md', import.meta.url), 'utf8');
laptop.edit({ key: handoff, source, value: note, expected: [] });
const archive = JSON.stringify(laptop.snapshot());
const replacement = new Replica(scope);
replacement.merge(JSON.parse(archive));
assert.deepEqual(replacement.snapshot(), laptop.snapshot());
assert.throws(() => {
  new Replica({ ...scope, space: 'client' }).merge(JSON.parse(archive));
});
const body = replacement.heads(handoff).at(0)?.value;
assert.ok(body);
const preview = previewHandoff(body, 'demo/rehearsal', new Date('2026-12-21T00:00:00Z'));
assert.ok(preview);
console.log('Restored into a fresh replica. Client scope rejected the same snapshot.');
console.log('Handoff preview, untrusted content:', preview.body);
