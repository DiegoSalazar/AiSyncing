import { z } from 'zod';
import type { Plan } from './planner.ts';

// A pure renderer from planner decisions to text a person can review and a JSON-ready
// summary a tool can read. It never touches the filesystem and never authorizes a write.
export type Outcome =
  | 'conflict'
  | 'removal-review'
  | 'change-review'
  | 'incoming'
  | 'outgoing'
  | 'first-enrollment'
  | 'unavailable'
  | 'unchanged';

// One already scoped file: an opaque ID, a relative path that is safe to show, and its plan.
export interface PreviewRow {
  id: string;
  path: string;
  plan: Plan;
}
export interface PreviewItem {
  id: string;
  // null when the display path was unsafe and has been withheld.
  path: string | null;
  outcome: Outcome;
  action: string;
}
export interface PreviewSummary {
  version: 1;
  total: number;
  redacted: number;
  totals: Record<Outcome, number>;
  items: PreviewItem[];
}
export interface Preview {
  text: string;
  summary: PreviewSummary;
}

const outcomeOf: Record<Plan, Outcome> = {
  conflict: 'conflict',
  'review-removal': 'removal-review',
  'review-change': 'change-review',
  receive: 'incoming',
  publish: 'outgoing',
  enroll: 'first-enrollment',
  skip: 'unavailable',
  agree: 'unchanged',
};

const outcomes: Record<Outcome, { heading: string; action: string }> = {
  conflict: { heading: 'Conflicts', action: 'will keep both versions for you to choose' },
  'removal-review': { heading: 'Removals to review', action: 'will ask you before removing it' },
  'change-review': { heading: 'Changes to review', action: 'will ask you before applying it' },
  incoming: { heading: 'Incoming', action: "will receive the other device's version" },
  outgoing: { heading: 'Outgoing', action: "will send this device's version" },
  'first-enrollment': {
    heading: 'First enrollment',
    action: 'will ask you before syncing it for the first time',
  },
  unavailable: {
    heading: 'Unavailable',
    action: 'will skip it for now and remove nothing',
  },
  unchanged: { heading: 'Unchanged', action: 'will leave it as it is' },
};
// Display order: what needs a person first, what changes nothing last.
const order: readonly Outcome[] = [
  'conflict',
  'removal-review',
  'change-review',
  'incoming',
  'outgoing',
  'first-enrollment',
  'unavailable',
  'unchanged',
];
const hidden = '[unsafe name hidden]';

const rowSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
  path: z.string(),
  plan: z.custom<Plan>((value) => typeof value === 'string' && Object.hasOwn(outcomeOf, value)),
});

// Control, C1, zero-width, line separator, bidirectional and byte-order characters can hide
// text, reorder it or forge a new line in a terminal. None of them belongs in a file name here.
const blockedRanges: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x061c, 0x061c],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
];

function blockedCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (blockedRanges.some(([low, high]) => code >= low && code <= high)) return true;
  }
  return !text.isWellFormed();
}

// Only a short relative path made of ordinary segments is shown. Absolute, home, drive and
// UNC forms, backslashes and traversal are withheld rather than repaired.
function safePath(path: string): string | null {
  if (path.length === 0 || path.length > 512 || blockedCharacter(path)) return null;
  if (path.includes('\\') || /^(~|[A-Za-z]:)/.test(path)) return null;
  const clean = path.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
  return clean ? path : null;
}

// Code-unit order: the same on every machine and locale. Callers pass different strings.
function compare(a: string, b: string): number {
  return a < b ? -1 : 1;
}

function byDisplay(a: PreviewItem, b: PreviewItem): number {
  const rank = order.indexOf(a.outcome) - order.indexOf(b.outcome);
  if (rank !== 0) return rank;
  if (a.path !== b.path)
    return a.path === null ? 1 : b.path === null ? -1 : compare(a.path, b.path);
  return compare(a.id, b.id);
}

function toItems(rows: readonly PreviewRow[]): PreviewItem[] {
  const result = z.array(rowSchema).safeParse(rows);
  // Schema errors may include untrusted field names, including private paths.
  if (!result.success) throw new Error('Invalid sync preview input');
  const parsed = result.data;
  const ids = new Set(parsed.map((row) => row.id));
  if (ids.size !== parsed.length) throw new Error('Duplicate preview item ID');
  return parsed
    .map(({ id, path, plan }) => {
      const outcome = outcomeOf[plan];
      return { id, path: safePath(path), outcome, action: outcomes[outcome].action };
    })
    .sort(byDisplay);
}

function describe(item: PreviewItem, repeated: ReadonlySet<string>): string {
  const name = item.path ?? hidden;
  const showId = item.path === null || repeated.has(item.path);
  return `  ${name}${showId ? ` [id ${item.id}]` : ''}: ${item.action}`;
}

const files = (count: number) => `${String(count)} ${count === 1 ? 'file' : 'files'}`;

function repeatedPaths(items: readonly PreviewItem[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { path } of items) {
    if (path === null) continue;
    if (seen.has(path)) repeated.add(path);
    seen.add(path);
  }
  return repeated;
}

function renderText(summary: PreviewSummary): string {
  if (summary.total === 0) return 'Sync preview: no files selected. Nothing will change.\n';
  const repeated = repeatedPaths(summary.items);
  const lines = [`Sync preview: ${files(summary.total)}. No files have been changed.`];
  for (const outcome of order) {
    const items = summary.items.filter((item) => item.outcome === outcome);
    if (items.length === 0) continue;
    lines.push('', `${outcomes[outcome].heading} (${String(items.length)})`);
    for (const item of items) lines.push(describe(item, repeated));
  }
  if (summary.redacted > 0) {
    lines.push('', `Unsafe names hidden: ${String(summary.redacted)}.`);
  }
  return `${lines.join('\n')}\n`;
}

// Render a preview. The input is read, never changed, and unknown fields are rejected so
// file data, credentials or blobs cannot ride along into the output.
export function renderPreview(rows: readonly PreviewRow[]): Preview {
  const items = toItems(rows);
  const totals: Record<Outcome, number> = {
    conflict: 0,
    'removal-review': 0,
    'change-review': 0,
    incoming: 0,
    outgoing: 0,
    'first-enrollment': 0,
    unavailable: 0,
    unchanged: 0,
  };
  for (const item of items) totals[item.outcome] += 1;
  const redacted = items.filter((item) => item.path === null).length;
  const summary: PreviewSummary = { version: 1, total: items.length, redacted, totals, items };
  return { text: renderText(summary), summary };
}
