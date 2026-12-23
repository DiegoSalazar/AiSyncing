import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Plan } from '../src/planner.ts';
import { renderPreview, type PreviewRow } from '../src/preview.ts';

// Synthetic rows only. The canary stands in for any secret that must never be echoed.
const canary = 'SYNTHETIC-CANARY-7f3a';
const every: PreviewRow[] = [
  { id: 'unchanged-1', path: 'docs/readme.md', plan: 'agree' },
  { id: 'skip-1', path: 'mnt/offline.md', plan: 'skip' },
  { id: 'enroll-1', path: 'skills/new/SKILL.md', plan: 'enroll' },
  { id: 'out-1', path: 'notes/today.md', plan: 'publish' },
  { id: 'in-1', path: 'notes/yesterday.md', plan: 'receive' },
  { id: 'review-1', path: 'hooks/session-start.sh', plan: 'review-change' },
  { id: 'remove-1', path: 'memory/old.md', plan: 'review-removal' },
  { id: 'conflict-1', path: 'CLAUDE.md', plan: 'conflict' },
];
const expectedText = `Sync preview: 8 files. No files have been changed.

Conflicts (1)
  CLAUDE.md: will keep both versions for you to choose

Removals to review (1)
  memory/old.md: will ask you before removing it

Changes to review (1)
  hooks/session-start.sh: will ask you before applying it

Incoming (1)
  notes/yesterday.md: will receive the other device's version

Outgoing (1)
  notes/today.md: will send this device's version

First enrollment (1)
  skills/new/SKILL.md: will ask you before syncing it for the first time

Unavailable (1)
  mnt/offline.md: will skip it for now and remove nothing

Unchanged (1)
  docs/readme.md: will leave it as it is
`;

describe('plans', () => {
  it('renders all eight plans in review order with totals', () => {
    const { text, summary } = renderPreview(every);
    expect(text).toBe(expectedText);
    expect(summary.total).toBe(8);
    expect(summary.redacted).toBe(0);
    expect(Object.values(summary.totals)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(summary.items.map((i) => i.id)).toEqual([
      'conflict-1',
      'remove-1',
      'review-1',
      'in-1',
      'out-1',
      'enroll-1',
      'skip-1',
      'unchanged-1',
    ]);
  });

  it('describes every action in the future tense and never implies deletion on a skip', () => {
    const { summary } = renderPreview(every);
    expect(summary.items.every((i) => i.action.startsWith('will '))).toBe(true);
    const skip = summary.items.find((i) => i.outcome === 'unavailable');
    expect(skip?.action).toBe('will skip it for now and remove nothing');
    expect(skip?.action).not.toMatch(/delet|will remove /);
  });

  it('gives a clear empty result', () => {
    const { text, summary } = renderPreview([]);
    expect(text).toBe('Sync preview: no files selected. Nothing will change.\n');
    expect(summary).toMatchObject({ version: 1, total: 0, redacted: 0, items: [] });
    expect(Object.values(summary.totals).every((n) => n === 0)).toBe(true);
  });

  it('produces a JSON-ready summary and leaves the input unchanged', () => {
    const rows = Object.freeze(every.map((row) => Object.freeze({ ...row })));
    const { summary } = renderPreview(rows);
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
    expect(rows).toEqual(every);
  });
});

describe('ordering', () => {
  it('sorts by code unit, not locale', () => {
    const paths = ['\u00e9.md', 'a.md', 'Z.md', 'B.md', '10.md', '9.md'];
    const rows = paths.map((path, i): PreviewRow => ({
      id: `id-${String(i)}`,
      path,
      plan: 'agree',
    }));
    const sorted = renderPreview(rows).summary.items.map((i) => i.path);
    expect(sorted).toEqual(['10.md', '9.md', 'B.md', 'Z.md', 'a.md', '\u00e9.md']);
  });

  it('gives identical output for any input order', async () => {
    const row = fc.record({
      path: fc.constantFrom('a.md', 'b.md', 'docs/a.md', '/abs', 'same.md', 'same.md'),
      plan: fc.constantFrom<Plan>('agree', 'skip', 'enroll', 'publish', 'receive', 'conflict'),
    });
    const batches = fc
      .array(row, { maxLength: 8 })
      .map((items) => items.map((item, i) => ({ ...item, id: `id-${String(i)}` })))
      .chain((rows) =>
        fc.tuple(
          fc.constant(rows),
          fc.shuffledSubarray(rows, { minLength: rows.length, maxLength: rows.length }),
        ),
      );
    await fc.assert(
      fc.property(batches, ([rows, shuffled]) => {
        expect(renderPreview(shuffled)).toEqual(renderPreview(rows));
      }),
    );
  });

  it('keeps separate IDs when display names match', () => {
    const rows: PreviewRow[] = [
      { id: 'work-1', path: 'AGENTS.md', plan: 'receive' },
      { id: 'home-1', path: 'AGENTS.md', plan: 'receive' },
      { id: 'other', path: 'README.md', plan: 'receive' },
    ];
    const { text, summary } = renderPreview(rows);
    expect(summary.items.map((i) => i.id)).toEqual(['home-1', 'work-1', 'other']);
    expect(text).toContain("  AGENTS.md [id home-1]: will receive the other device's version");
    expect(text).toContain("  AGENTS.md [id work-1]: will receive the other device's version");
    expect(text).toContain("  README.md: will receive the other device's version");
  });

  it('rejects duplicate item IDs', () => {
    const row: PreviewRow = { id: 'one', path: 'a.md', plan: 'agree' };
    expect(() => renderPreview([row, { ...row, path: 'b.md' }])).toThrow('Duplicate');
  });
});

// Character codes, other than the line breaks the renderer writes, that could forge output.
function controls(text: string): number[] {
  const found: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const control =
      code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x202e;
    if (control && code !== 0x0a) found.push(code);
  }
  return found;
}

// The error message of a rejected call, or 'no error'.
function rejection(row: unknown): string {
  try {
    Reflect.apply(renderPreview, undefined, [[row]]);
  } catch (error) {
    return error instanceof Error ? error.message : 'non-error';
  }
  return 'no error';
}

describe('hostile display names', () => {
  const hostile = [
    ['an absolute path', '/home/ada/.claude/CLAUDE.md'],
    ['traversal', 'docs/../../etc/passwd'],
    ['a dot segment', './CLAUDE.md'],
    ['an empty segment', 'docs//a.md'],
    ['a trailing slash', 'docs/'],
    ['a home path', '~/notes.md'],
    ['a drive path', 'C:/Users/ada/notes.md'],
    ['a backslash path', '..\\..\\secrets.txt'],
    ['a line break forging a row', 'a.md\n  b.md: will leave it as it is'],
    ['a carriage return', 'a.md\rfake'],
    ['a terminal escape', '\u001b[2Jcleared.md'],
    ['a C1 control', 'a\u0085b.md'],
    ['a line separator', 'a\u2028b.md'],
    ['a bidi override', 'evil\u202Edm.exe'],
    ['a zero-width space', 'a\u200Bb.md'],
    ['an unpaired surrogate', 'bad\ud800.md'],
    ['an empty name', ''],
    ['an overlong name', 'a'.repeat(513)],
  ] as const;

  it.each(hostile)('withholds %s and keeps the row', (_, path) => {
    const { text, summary } = renderPreview([{ id: 'hostile-1', path, plan: 'agree' }]);
    expect(summary.items).toEqual([
      { id: 'hostile-1', path: null, outcome: 'unchanged', action: 'will leave it as it is' },
    ]);
    expect(summary.redacted).toBe(1);
    expect(text).toBe(
      'Sync preview: 1 file. No files have been changed.\n\nUnchanged (1)\n' +
        '  [unsafe name hidden] [id hostile-1]: will leave it as it is\n\n' +
        'Unsafe names hidden: 1.\n',
    );
  });

  it('sorts withheld names after shown ones and never prints them', () => {
    const rows = hostile.map(([, path], i): PreviewRow => ({
      id: `h-${String(i)}`,
      path,
      plan: 'skip',
    }));
    const { text, summary } = renderPreview([...rows, { id: 'ok', path: 'ok.md', plan: 'skip' }]);
    expect(summary.items[0]?.id).toBe('ok');
    expect(text.split('\n')).toHaveLength(4 + hostile.length + 3);
    for (const [, path] of hostile.filter(([, p]) => p.length > 0))
      expect(text).not.toContain(path);
    expect(controls(text)).toEqual([]);
  });
});

describe('rejected input', () => {
  it.each([
    ['a private field name', { [`/home/${canary}`]: true }],
    ['file content', { content: canary }],
    ['a blob', { blob: canary }],
    ['a credential', { token: canary }],
    ['a home path', { home: `/home/ada/${canary}` }],
  ])('rejects %s riding along as an extra field without echoing it', (_, extra) => {
    const message = rejection({ id: 'x', path: 'a.md', plan: 'agree', ...extra });
    expect(message).not.toBe('no error');
    expect(message).not.toContain(canary);
  });

  it.each([
    ['an ID with a line break', { id: `a\n${canary}`, path: 'a.md', plan: 'agree' }],
    ['an ID with spaces', { id: `id ${canary}`, path: 'a.md', plan: 'agree' }],
    ['an unknown plan', { id: 'a', path: 'a.md', plan: canary }],
    ['a non-string path', { id: 'a', path: 42, plan: 'agree' }],
  ])('rejects %s without echoing it', (_, row) => {
    const message = rejection(row);
    expect(message).not.toBe('no error');
    expect(message).not.toContain(canary);
  });
});
