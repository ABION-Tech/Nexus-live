import { describe, expect, it } from 'vitest';
import type { FinAccount } from '@nexus/shared';
import { BLANK_LINE, draftCheck, percentToBp, treeOrder } from './helpers';

const a = (id: string, code: string, type: FinAccount['type'], parentId?: string, isGroup = false): FinAccount => ({ id, code, name: code, type, parentId, isGroup, active: true });

describe('finance page helpers', () => {
  it('orders the chart by type, parents before children, codes numerically', () => {
    const rows = treeOrder([a('x', '6100', 'expense', 'g6'), a('g6', '6', 'expense', undefined, true), a('b', '1000', 'asset', 'g1'), a('g1', '1', 'asset', undefined, true), a('y', '600', 'expense', 'g6')]);
    expect(rows.map((r) => [r.code, r.depth])).toEqual([['1', 0], ['1000', 1], ['6', 0], ['600', 1], ['6100', 1]]);
  });

  it('a journal draft posts only when balanced, with two or more lines', () => {
    const line = (accountId: string, debit: string, credit: string) => ({ ...BLANK_LINE, accountId, debit, credit });
    expect(draftCheck([line('a', '100', ''), line('b', '', '100')])).toEqual({ debit: 10_000, credit: 10_000 });
    expect(draftCheck([line('a', '100', ''), line('b', '', '90')]).problem).toMatch(/differ by ₦10.00/);
    expect(draftCheck([line('a', '100', ''), { ...BLANK_LINE }]).problem).toMatch(/at least two/);
    expect(draftCheck([line('a', '5', '5'), line('b', '', '5')]).problem).toMatch(/not both/);
    expect(draftCheck([line('', '5', ''), line('b', '', '5')]).problem).toMatch(/choose an account/);
    expect(draftCheck([line('a', '1.234', ''), line('b', '', '1')]).problem).toMatch(/two decimals/);
  });

  it('percent to basis points', () => {
    expect(percentToBp('7.5')).toBe(750);
    expect(percentToBp('')).toBeNull();
    expect(percentToBp('101')).toBeUndefined();
    expect(percentToBp('abc')).toBeUndefined();
  });
});
