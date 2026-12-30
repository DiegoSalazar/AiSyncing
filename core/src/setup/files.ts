import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export interface TextChange {
  // Short unique name for the backup copy.
  label: string;
  path: string;
  // What the person reviewed. null when the file did not exist.
  before: string | null;
  after: string;
}

export function readText(path: string): string | null {
  if (!existsSync(path)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
  } catch {
    throw new Error('It could not be read as UTF-8 text.');
  }
}

// Write beside the target and rename, so a crash never leaves half a file. Links are followed
// because many people keep these files in a dotfiles repo.
function writeAtomic(path: string, text: string): void {
  const exists = existsSync(path);
  const target = exists ? realpathSync(path) : path;
  const mode = exists ? statSync(target).mode & 0o777 : 0o600;
  const temporary = join(dirname(target), `.aisync-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, text, { mode, flag: 'wx' });
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

// Returns the backup path, or null when there was no file to back up.
export function replaceText(change: TextChange, backupDir: string): string | null {
  if (readText(change.path) !== change.before) {
    throw new Error('It changed while you were reviewing. Run the command again.');
  }
  let backup: string | null = null;
  if (change.before !== null) {
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    backup = join(backupDir, change.label);
    copyFileSync(change.path, backup);
  }
  writeAtomic(change.path, change.after);
  return backup;
}
