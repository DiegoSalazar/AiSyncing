import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { removeBlock, upsertBlock } from '../../src/setup/block.ts';
import { blockEnd, blockStart, blockText } from '../../src/setup/text.ts';

const block = blockText({ database: 'DB', skill: 'SKILL' });
const newer = blockText({ database: 'DB2', skill: 'SKILL' });

describe('upsertBlock', () => {
  it('starts an empty file with the block', () => {
    expect(upsertBlock('', block)).toBe(`${block}\n`);
  });

  it('adds one blank line after existing text, with or without a final newline', () => {
    expect(upsertBlock('# Mine\n', block)).toBe(`# Mine\n\n${block}\n`);
    expect(upsertBlock('# Mine', block)).toBe(`# Mine\n\n${block}\n`);
  });

  it('replaces only the block when the links change', () => {
    expect(upsertBlock(`before\n\n${block}\nafter\n`, newer)).toBe(`before\n\n${newer}\nafter\n`);
  });

  it('keeps Windows line endings', () => {
    const result = upsertBlock('# Mine\r\n', block);
    expect(result.replaceAll('\r\n', '')).not.toContain('\n');
    expect(upsertBlock(result, block)).toBe(result);
    expect(removeBlock(result)).toBe('# Mine\r\n');
  });

  it.each([
    ['no end', blockStart],
    ['no start', blockEnd],
    ['two blocks', `${block}\n${block}`],
    ['reversed', `${blockEnd}\n${blockStart}`],
  ])('refuses damaged markers: %s', (_, text) => {
    expect(() => upsertBlock(text, block)).toThrow('markers are damaged');
    expect(() => removeBlock(text)).toThrow('markers are damaged');
  });
});

describe('removeBlock', () => {
  it('leaves a file without a block alone', () => {
    expect(removeBlock('# Mine\n')).toBe('# Mine\n');
  });

  it('keeps text on both sides', () => {
    expect(removeBlock(`before\n\n${block}\nafter\n`)).toBe('before\nafter\n');
    expect(removeBlock(`before\n${block}`)).toBe('before\n');
  });
});

it('is stable on a second run, and removal restores any text that ended in a newline', async () => {
  const lines = fc.array(fc.string()).map((parts) => parts.map((part) => `${part}\n`).join(''));
  await fc.assert(
    fc.property(lines, (text) => {
      const once = upsertBlock(text, block);
      expect(upsertBlock(once, block)).toBe(once);
      expect(removeBlock(once)).toBe(text);
    }),
  );
});
