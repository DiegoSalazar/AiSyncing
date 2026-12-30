import { blockEnd, blockStart } from './text.ts';

interface Span {
  start: number;
  end: number;
}

function count(text: string, marker: string): number {
  return text.split(marker).length - 1;
}

// null means no block. Anything other than one well-formed pair is left for a person to fix,
// because guessing where a block ends could delete their own instructions.
function findBlock(text: string): Span | null {
  const starts = count(text, blockStart);
  const ends = count(text, blockEnd);
  if (starts === 0 && ends === 0) return null;
  const start = text.indexOf(blockStart);
  const end = text.indexOf(blockEnd);
  if (starts !== 1 || ends !== 1 || end < start) {
    throw new Error('Its aisyncing:handoffs markers are damaged. Fix or delete them, then retry.');
  }
  return { start, end: end + blockEnd.length };
}

export function upsertBlock(text: string, block: string): string {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const native = block.replaceAll('\n', newline);
  const span = findBlock(text);
  if (span !== null) return text.slice(0, span.start) + native + text.slice(span.end);
  if (text === '') return native + newline;
  const gap = text.endsWith('\n') ? newline : newline + newline;
  return text + gap + native + newline;
}

export function removeBlock(text: string): string {
  const span = findBlock(text);
  if (span === null) return text;
  // Setup added one blank line before the block and one line ending after it.
  const before = text.slice(0, span.start).replace(/(\n)\r?\n$/, '$1');
  return before + text.slice(span.end).replace(/^\r?\n/, '');
}
