import { z } from 'zod';
import type { Scope } from './replica.ts';

// Pure path mapping. Nothing here touches the filesystem: symlinks, mounts and the case
// sensitivity of a real volume are checked by the observation layer.
const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const rootSchema = z.strictObject({
  space: identifier,
  project: identifier,
  source: identifier,
  root: z.string().transform((root, context) => {
    const segments = absolute(root);
    if (segments) return segments;
    context.addIssue({ code: 'custom', message: 'Root must be a clean absolute path' });
    return z.NEVER;
  }),
});
const keySchema = z.strictObject({
  space: identifier,
  project: identifier,
  source: identifier,
  path: z.string(),
});

// One selected local directory for a project's source on this device.
export type RootMapping = Scope & { source: string; root: string };
// The portable identity of a file. `path` is relative, uses `/` and keeps its original spelling.
export type Source = Scope & { source: string };
export type FileKey = Source & { path: string };
export type BlockReason = 'unsafe' | 'unmapped' | 'ambiguous' | 'collision';
export type Mapping =
  | { status: 'mapped'; input: string; key: FileKey }
  | { status: 'blocked'; input: string; reason: BlockReason };
export type Resolution =
  | { status: 'resolved'; path: string }
  | { status: 'blocked'; reason: Exclude<BlockReason, 'collision'> };

interface Entry {
  owner: Source;
  segments: string[];
  shared: boolean;
}

// Control characters can forge output, and a backslash is a separator on Windows.
function unsafeText(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x5c) return true;
  }
  return !text.isWellFormed();
}

function segmentsOf(path: string): string[] | null {
  const segments = path.split('/');
  const clean = segments.every((s) => s !== '' && s !== '.' && s !== '..' && !unsafeText(s));
  return clean ? segments : null;
}

function absolute(path: string): string[] | null {
  return path.startsWith('/') ? segmentsOf(path.slice(1)) : null;
}

function relative(path: string): string[] | null {
  return path.startsWith('/') ? null : segmentsOf(path);
}

const tuple = ({ space, project, source }: Source) => JSON.stringify([space, project, source]);

// Identical duplicate entries are delivered twice, not configured twice, so they collapse.
// A project source assigned to two different roots on one device is ambiguous.
function prepare(input: readonly RootMapping[]): Entry[] {
  const parsed = z.array(rootSchema).parse(input);
  const unique = new Map(parsed.map((r) => [JSON.stringify([tuple(r), r.root]), r]));
  const counts = new Map<string, number>();
  for (const r of unique.values()) counts.set(tuple(r), (counts.get(tuple(r)) ?? 0) + 1);
  return [...unique.values()].map(({ space, project, source, root }) => ({
    owner: { space, project, source },
    segments: root,
    shared: counts.get(tuple({ space, project, source })) !== 1,
  }));
}

function contains(root: readonly string[], path: readonly string[]): boolean {
  return path.length > root.length && root.every((segment, i) => path[i] === segment);
}

// A destination must have one owner even on case- or normalization-insensitive volumes.
// An exact match to another root is a directory, never an eligible file.
function ambiguous(owner: Entry, segments: string[], entries: readonly Entry[]): boolean {
  const path = segments.map(fold);
  return (
    owner.shared ||
    entries.some(
      (other) => other !== owner && other.segments.every((segment, i) => fold(segment) === path[i]),
    )
  );
}

// Nested or repeated roots never pick the longest prefix. More than one owner blocks the file.
function mapOne(input: string, entries: readonly Entry[]): Mapping {
  const segments = absolute(input);
  if (!segments) return { status: 'blocked', input, reason: 'unsafe' };
  const owner = entries.find((e) => contains(e.segments, segments));
  if (!owner) return { status: 'blocked', input, reason: 'unmapped' };
  if (ambiguous(owner, segments, entries)) return { status: 'blocked', input, reason: 'ambiguous' };
  const path = segments.slice(owner.segments.length).join('/');
  return { status: 'mapped', input, key: { ...owner.owner, path } };
}

function fold(text: string): string {
  return text.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
}

// Every directory prefix counts: `Docs/a.md` and `docs/b.md` share a folder on macOS.
function prefixes(key: FileKey): [string, string][] {
  const segments = key.path.split('/');
  return segments.map((_, i) => {
    const prefix = segments.slice(0, i + 1).join('/');
    const spelling = i === segments.length - 1 ? prefix : `${prefix}/`;
    return [`${tuple(key)}/${fold(prefix)}`, spelling];
  });
}

function blockCollisions(results: readonly Mapping[]): Mapping[] {
  const spellings = new Map<string, Set<string>>();
  for (const result of results) {
    if (result.status !== 'mapped') continue;
    for (const [folded, original] of prefixes(result.key)) {
      spellings.set(folded, (spellings.get(folded) ?? new Set()).add(original));
    }
  }
  const clashing = new Set([...spellings].filter(([, s]) => s.size > 1).map(([folded]) => folded));
  return results.map((result) => {
    if (result.status !== 'mapped') return result;
    const clash = prefixes(result.key).some(([folded]) => clashing.has(folded));
    return clash ? { status: 'blocked', input: result.input, reason: 'collision' } : result;
  });
}

// Map candidate absolute paths to portable keys, one result per input in input order.
// The whole batch is checked for case and Unicode normalization collisions first.
export function mapPaths(roots: readonly RootMapping[], paths: readonly string[]): Mapping[] {
  const entries = prepare(roots);
  const results = z
    .array(z.string())
    .parse(paths)
    .map((input) => mapOne(input, entries));
  return blockCollisions(results);
}

// Resolve a key against this device's selected roots without checking that the file exists.
export function resolveKey(key: FileKey, roots: readonly RootMapping[]): Resolution {
  const parsed = keySchema.parse(key);
  const relativePath = relative(parsed.path);
  if (!relativePath) return { status: 'blocked', reason: 'unsafe' };
  const entries = prepare(roots);
  const owner = entries.find((e) => tuple(e.owner) === tuple(parsed));
  if (!owner) return { status: 'blocked', reason: 'unmapped' };
  const segments = [...owner.segments, ...relativePath];
  if (ambiguous(owner, segments, entries)) return { status: 'blocked', reason: 'ambiguous' };
  return { status: 'resolved', path: `/${segments.join('/')}` };
}
