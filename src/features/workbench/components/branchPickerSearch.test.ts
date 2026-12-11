import { expect, it } from 'vitest';
import { branchPickerSearch } from './branchPickerSearch';

it('filters names and paths case-insensitively without treating the query as code or a regular expression', () => {
  expect(branchPickerSearch('  MIRROR   Cache ')('mirror/feat/cache')).toBe(true);
  expect(branchPickerSearch('invoice test')('Invoice Checkout', 'feat/invoice', '/test-only/order-copy')).toBe(true);
  expect(branchPickerSearch('invoice other')('Invoice Checkout', '/test-only/order-copy')).toBe(false);
  expect(branchPickerSearch('[draft]')('/worktree/[draft]')).toBe(true);
  expect(branchPickerSearch(' ')('any branch')).toBe(true);
});
