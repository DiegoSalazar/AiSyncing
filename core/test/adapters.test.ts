import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { previewServer, previewHandoff } from '../src/index.ts';

const raw = readFileSync(new URL('./fixtures/handoff.md', import.meta.url), 'utf8');
const now = new Date('2026-12-20T00:00:00Z');
const repo = 'demo/rehearsal';
it('reads PR 5 Markdown as untrusted data and preserves title punctuation', () => {
  const input = raw.replace('Preview config', 'Preview: config').replaceAll('\n', '\r\n');
  const opened = previewHandoff(input, repo, now);
  expect(opened?.trust).toBe('untrusted');
  expect(opened?.note.title).toBe('Preview: config');
  expect(opened?.body).toContain('## Next steps');
});
it('ignores other projects, picked up notes, future and expired notes', () => {
  expect(previewHandoff(raw, 'other', now)).toBeNull();
  expect(previewHandoff(raw.replace('status: open', 'status: picked_up'), repo, now)).toBeNull();
  expect(previewHandoff(raw, repo, new Date(0))).toBeNull();
  expect(previewHandoff(raw, repo, new Date('2026-12-26T14:00:00Z'))).toBeNull();
  expect(previewHandoff(raw, repo, new Date(NaN))).toBeNull();
});
it.each([
  'note',
  '---\nid: only',
  raw.replace('repo: demo/rehearsal', 'repo: a\nrepo: b'),
  raw.replace('status: open', 'status'),
  raw.replace('repo: demo/rehearsal\n', ''),
  raw.replace('2026-12-26', '2026-02-31'),
  raw.split('## Goal')[0] ?? '',
])('rejects invalid input %#', (input) => {
  expect(() => previewHandoff(input, repo, now)).toThrow();
});
const launch = { command: 'npx', args: ['-y', 'example-server'] };
const servers = { context: launch, unrelated: { command: 'leave-me-out' } };
it('previews one stdio server without importing unrelated servers or dropping local fields', () => {
  const target = {
    context: { command: 'old', env_vars: ['SAMPLE_KEY'], startup_timeout_sec: 30 },
    local: { url: 'https://example.org' },
  };
  const result = previewServer('context', servers, target);
  expect(result).toEqual({
    server: 'context',
    action: 'review-update',
    candidate: { context: { ...target.context, ...launch }, local: target.local },
  });
  expect(target.context.command).toBe('old');
  expect(previewServer('context', servers, result.candidate).action).toBe('unchanged');
  expect(previewServer('context', { context: { command: 'npx' } }, {}).action).toBe('review-add');
});
it('refuses inline environments, missing keys and transport changes', () => {
  expect(() =>
    previewServer('context', { context: { ...launch, env: { TOKEN: 'synthetic' } } }, {}),
  ).toThrow();
  expect(() => previewServer('constructor', {}, {})).toThrow('Unknown');
  expect(() =>
    previewServer('context', servers, { context: { url: 'https://example.org' } }),
  ).toThrow('transport');
});
