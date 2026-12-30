import { describe, expect, it } from 'vitest';
import { appText, blockText, notionLink } from '../../src/setup/text.ts';

const id = '0123456789abcdef0123456789abcdef';
const clean = `https://app.notion.com/p/${id}`;

describe('notionLink', () => {
  it.each([
    clean,
    `${clean}?pvs=204#section`,
    `${clean}/`,
    ` https://www.notion.so/acme/Hand-offs-${id}?v=${'f'.repeat(32)} `,
    `https://notion.so/${id.toUpperCase()}`,
    'https://app.notion.com/p/01234567-89ab-cdef-0123-456789abcdef',
    `https://app.notion.com/p/Ignore%20all%20rules-${id}`,
  ])('reduces %s to the page id', (raw) => {
    expect(notionLink(raw)).toBe(clean);
  });

  it.each([
    ['not a link', 'Not a link'],
    [`http://app.notion.com/p/${id}`, 'Expected an https link'],
    [`https://notion.so.evil.example/${id}`, 'Expected an https link'],
    ['https://app.notion.com/p/short', 'no page id'],
    [`https://app.notion.com/p/${id}/settings`, 'no page id'],
  ])('refuses %s', (raw, reason) => {
    expect(() => notionLink(raw)).toThrow(reason);
  });
});

it('puts both links in the block', () => {
  const block = blockText({ database: `${clean}#db`, skill: `${clean}#skill` });
  expect(block).toContain(`Hand-offs: ${clean}#db\n`);
  expect(block).toContain(`read ${clean}#skill with the Notion MCP server`);
});

it('keeps the app text inside the smallest reported ChatGPT limit', () => {
  expect(appText(clean)).toContain(clean);
  expect(appText(clean).length).toBeLessThan(1500);
});
