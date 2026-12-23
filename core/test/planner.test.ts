import { it, expect } from 'vitest';
import { planFile, type Inventory, type Plan } from '../src/index.ts';
const a = { blob: 'a', executable: false };
const b = { blob: 'b', executable: false };
const exec = { ...a, executable: true };
type Case = [Inventory['base'], Inventory['local'], Inventory['remote'], boolean, Plan];
const cases: Case[] = [
  [a, 'unavailable', a, false, 'skip'],
  [a, a, 'unavailable', false, 'skip'],
  ['unknown', null, a, false, 'enroll'],
  ['unknown', a, null, false, 'enroll'],
  ['unknown', a, a, false, 'enroll'],
  ['unknown', a, b, false, 'conflict'],
  [a, null, null, false, 'review-removal'],
  [null, null, null, false, 'agree'],
  [a, null, a, false, 'review-removal'],
  [a, a, null, false, 'review-removal'],
  [a, null, b, false, 'conflict'],
  [a, b, null, false, 'conflict'],
  [a, exec, b, false, 'conflict'],
  [null, a, b, false, 'conflict'],
  [a, b, b, false, 'agree'],
  [null, a, null, false, 'publish'],
  [null, null, b, false, 'receive'],
  [a, b, a, false, 'publish'],
  [a, a, b, false, 'receive'],
  [a, a, exec, true, 'review-change'],
  [a, b, a, true, 'review-change'],
  [a, null, b, true, 'conflict'],
  [a, a, null, true, 'review-removal'],
];
it.each(
  cases.map(([base, local, remote, sensitive, result]) => ({
    base,
    local,
    remote,
    sensitive,
    result,
  })),
)('case %# yields $result', ({ base, local, remote, sensitive, result }) => {
  expect(planFile({ base, local, remote, sensitive })).toBe(result);
});
