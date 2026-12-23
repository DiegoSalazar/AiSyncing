import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { z } from 'zod';
import type { FileVersion, Inventory } from './planner.ts';

// Read-only observation of one explicitly selected file under a trusted source root.
// Only a missing entry beneath a verified, unchanged root is reported as absent (`null`).
// Anything uncertain is 'unavailable', which the planner turns into a skip, never a removal.
export type Eligibility = 'eligible' | 'disabled' | 'excluded';
export interface ObserveRequest {
  root: string;
  path: string;
  eligibility: Eligibility;
}
export type ObservationReason =
  | 'present'
  | 'absent'
  | 'ineligible'
  | 'unsafe-path'
  | 'root-unavailable'
  | 'symlink'
  | 'not-regular'
  | 'inaccessible'
  | 'unstable';
// The reason is a fixed label. It never carries file content, error text or paths.
export interface Observation {
  value: Inventory['local'];
  reason: ObservationReason;
}

// The filesystem calls the observer makes. Tests inject faults through this seam.
export interface ObserverFileSystem {
  lstat(path: string): BigIntStats;
  open(path: string): number;
  fstat(descriptor: number): BigIntStats;
  read(descriptor: number, buffer: Uint8Array): number;
  close(descriptor: number): void;
}

export const nodeFileSystem: ObserverFileSystem = {
  lstat: (path) => lstatSync(path, { bigint: true }),
  open: (path) => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
  fstat: (descriptor) => fstatSync(descriptor, { bigint: true }),
  read: (descriptor, buffer) => readSync(descriptor, buffer, 0, buffer.length, null),
  close: (descriptor) => {
    closeSync(descriptor);
  },
};

const requestSchema = z.strictObject({
  root: z.string(),
  path: z.string(),
  eligibility: z.enum(['eligible', 'disabled', 'excluded']),
});

class Unavailable extends Error {
  readonly reason: ObservationReason;

  constructor(reason: ObservationReason) {
    super(reason);
    this.reason = reason;
  }
}

interface Located {
  directories: string[];
  rootDepth: number;
  file: string;
}

function cleanSegments(path: string): string[] | null {
  if (!path.isWellFormed() || path.includes('\\')) return null;
  const segments = path.split('/');
  const clean = segments.every((s) => s !== '' && s !== '.' && s !== '..' && !s.includes('\0'));
  return clean ? segments : null;
}

// Include ancestors of the selected root so lstat cannot silently traverse a symlink there.
function locate(root: string, path: string): Located | null {
  const rootSegments = root.startsWith('/') ? cleanSegments(root.slice(1)) : null;
  const pathSegments = path.startsWith('/') ? null : cleanSegments(path);
  if (!rootSegments || !pathSegments) return null;
  const all = [...rootSegments, ...pathSegments];
  const prefix = (count: number) => `/${all.slice(0, count).join('/')}`;
  const directories = all.slice(0, -1).map((_, i) => prefix(i + 1));
  return { directories, rootDepth: rootSegments.length, file: prefix(all.length) };
}

function lstatOrMissing(fs: ObserverFileSystem, path: string): BigIntStats | null {
  try {
    return fs.lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw new Unavailable('inaccessible');
  }
}

const identity = (stats: BigIntStats) => `${String(stats.dev)}:${String(stats.ino)}`;
const signature = (stats: BigIntStats) =>
  [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs].join(':');

function directoryIdentity(stats: BigIntStats, isRoot: boolean): string {
  if (stats.isSymbolicLink()) throw new Unavailable(isRoot ? 'root-unavailable' : 'symlink');
  if (!stats.isDirectory()) throw new Unavailable(isRoot ? 'root-unavailable' : 'not-regular');
  return identity(stats);
}

// Identities of the root and existing parents. Stops at the first missing parent.
function verifyDirectories(fs: ObserverFileSystem, { directories, rootDepth }: Located): string[] {
  const identities: string[] = [];
  for (const [index, directory] of directories.entries()) {
    const stats = lstatOrMissing(fs, directory);
    if (!stats && index < rootDepth) throw new Unavailable('root-unavailable');
    if (!stats) return [...identities, 'missing'];
    identities.push(directoryIdentity(stats, index < rootDepth));
  }
  return identities;
}

function readFile(fs: ObserverFileSystem, file: string, seen: BigIntStats): FileVersion {
  const descriptor = fs.open(file);
  try {
    const opened = fs.fstat(descriptor);
    if (signature(opened) !== signature(seen)) throw new Unavailable('unstable');
    const hash = createHash('sha256');
    const buffer = new Uint8Array(65536);
    let total = 0n;
    for (let count = fs.read(descriptor, buffer); count > 0; count = fs.read(descriptor, buffer)) {
      hash.update(buffer.subarray(0, count));
      total += BigInt(count);
      if (total > opened.size) throw new Unavailable('unstable');
    }
    const unchanged = signature(fs.fstat(descriptor)) === signature(opened);
    if (total !== opened.size || !unchanged) throw new Unavailable('unstable');
    // Git records only the owner execute bit.
    return { blob: hash.digest('hex'), executable: (opened.mode & 0o100n) !== 0n };
  } finally {
    fs.close(descriptor);
  }
}

function observeLocated(fs: ObserverFileSystem, location: Located): Observation {
  const { file } = location;
  const before = verifyDirectories(fs, location);
  const stable = (value: Observation) => {
    const after = verifyDirectories(fs, location);
    if (after.join('/') !== before.join('/')) throw new Unavailable('unstable');
    return value;
  };
  if (before.at(-1) === 'missing') return stable({ value: null, reason: 'absent' });
  const seen = lstatOrMissing(fs, file);
  if (!seen) {
    const absent = stable({ value: null, reason: 'absent' });
    if (lstatOrMissing(fs, file)) throw new Unavailable('unstable');
    return absent;
  }
  if (seen.isSymbolicLink()) throw new Unavailable('symlink');
  if (!seen.isFile()) throw new Unavailable('not-regular');
  const value = readFile(fs, file, seen);
  const settled = lstatOrMissing(fs, file);
  if (!settled || signature(settled) !== signature(seen)) throw new Unavailable('unstable');
  return stable({ value, reason: 'present' });
}

// Observe and explain. Disabled or excluded inputs are skipped before any filesystem access.
export function inspectFile(
  request: ObserveRequest,
  fs: ObserverFileSystem = nodeFileSystem,
): Observation {
  const { root, path, eligibility } = requestSchema.parse(request);
  if (eligibility !== 'eligible') return { value: 'unavailable', reason: 'ineligible' };
  const located = locate(root, path);
  if (!located) return { value: 'unavailable', reason: 'unsafe-path' };
  try {
    return observeLocated(fs, located);
  } catch (error) {
    const reason = error instanceof Unavailable ? error.reason : 'inaccessible';
    return { value: 'unavailable', reason };
  }
}

// The planner's local observation: a version, a confirmed absence or 'unavailable'.
export function observeFile(
  request: ObserveRequest,
  fs: ObserverFileSystem = nodeFileSystem,
): Inventory['local'] {
  return inspectFile(request, fs).value;
}
