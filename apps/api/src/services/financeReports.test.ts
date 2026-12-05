// Session 63 — the arithmetic of the books on a worked example
// (PRD "Reports": every report's check must hold).
import { describe, expect, it } from 'vitest';
import type { FinAccount } from '@nexus/shared';
import {
  JournalInputError,
  balanceSheet,
  isIsoDate,
  normalBalance,
  profitAndLoss,
  reversalLines,
  runningLedger,
  trialBalance,
  validateJournal,
  type AccountTotals,
} from './financeReports.js';
import { STARTER_CHART } from './financeChart.js';

const N = 100; // kobo per naira

const acc = (id: string, code: string, name: string, type: FinAccount['type'], isGroup = false): FinAccount => ({
  id,
  code,
  name,
  type,
  isGroup,
  active: true,
});

const ACCOUNTS: FinAccount[] = [
  acc('g-assets', '1', 'Assets', 'asset', true),
  acc('bank', '1000', 'Bank', 'asset'),
  acc('ar', '1100', 'Accounts receivable', 'asset'),
  acc('equip', '1500', 'Equipment', 'asset'),
  acc('accdep', '1590', 'Accumulated depreciation', 'asset'),
  acc('ap', '2000', 'Accounts payable', 'liability'),
  acc('loan', '2500', 'Loans payable', 'liability'),
  acc('capital', '3000', "Owner's capital", 'equity'),
  acc('sales', '4000', 'Sales revenue', 'income'),
  acc('rent', '6000', 'Rent', 'expense'),
  acc('dep', '6800', 'Depreciation', 'expense'),
];

// The worked example, in naira: [debit account, credit account, amount].
const ENTRIES: Array<[string, string, number]> = [
  ['bank', 'capital', 1_000_000], // owner puts money in
  ['bank', 'loan', 500_000], // loan received
  ['ar', 'sales', 300_000], // sales invoice
  ['bank', 'ar', 200_000], // customer pays part
  ['rent', 'bank', 150_000], // rent paid
  ['equip', 'ap', 400_000], // equipment bought on credit
  ['dep', 'accdep', 20_000], // a month's depreciation
];

function totals(entries = ENTRIES): AccountTotals[] {
  const m = new Map<string, AccountTotals>();
  const get = (id: string) => m.get(id) ?? m.set(id, { accountId: id, debit: 0, credit: 0 }).get(id)!;
  for (const [dr, cr, naira] of entries) {
    get(dr).debit += naira * N;
    get(cr).credit += naira * N;
  }
  return [...m.values()];
}

describe('financeReports — worked example', () => {
  it('trial balance: debits equal credits (₦2,220,000 each)', () => {
    const tb = trialBalance(ACCOUNTS, totals(), '2026-11-30');
    expect(tb.totalDebit).toBe(2_220_000 * N);
    expect(tb.totalCredit).toBe(2_220_000 * N);
    expect(tb.balanced).toBe(true);
    expect(tb.rows.find((r) => r.accountId === 'bank')).toMatchObject({ debit: 1_550_000 * N, credit: 0 });
    expect(tb.rows.find((r) => r.accountId === 'accdep')).toMatchObject({ debit: 0, credit: 20_000 * N });
    expect(tb.rows.map((r) => r.code)).toEqual(['1000', '1100', '1500', '1590', '2000', '2500', '3000', '4000', '6000', '6800']);
  });

  it('P&L: ₦300,000 income − ₦170,000 expenses = ₦130,000 profit', () => {
    const pnl = profitAndLoss(ACCOUNTS, totals(), '2026-11-01', '2026-11-30');
    expect(pnl.totalIncome).toBe(300_000 * N);
    expect(pnl.totalExpenses).toBe(170_000 * N);
    expect(pnl.netProfit).toBe(130_000 * N);
  });

  it('balance sheet: assets ₦2,030,000 = liabilities ₦900,000 + equity ₦1,130,000', () => {
    const bs = balanceSheet(ACCOUNTS, totals(), '2026-11-30');
    expect(bs.totalAssets).toBe(2_030_000 * N);
    expect(bs.totalLiabilities).toBe(900_000 * N);
    expect(bs.profitNotClosed).toBe(130_000 * N);
    expect(bs.totalEquity).toBe(1_130_000 * N);
    expect(bs.balanced).toBe(true);
    // The contra account shows negative among the assets.
    expect(bs.assets.find((r) => r.accountId === 'accdep')?.amount).toBe(-20_000 * N);
  });

  it('a lopsided set of totals is reported as not balanced', () => {
    const broken = [...totals(), { accountId: 'bank', debit: 1, credit: 0 }];
    expect(trialBalance(ACCOUNTS, broken, '2026-11-30').balanced).toBe(false);
  });

  it('group accounts never appear as rows', () => {
    const tb = trialBalance(ACCOUNTS, [...totals(), { accountId: 'g-assets', debit: 5, credit: 5 }], '2026-11-30');
    expect(tb.rows.some((r) => r.accountId === 'g-assets')).toBe(false);
  });

  it('general ledger: opening + movements = closing', () => {
    const { rows, closing } = runningLedger('asset', 1_000 * N, [
      { entryId: 'e1', number: 'JE-0001', entryDate: '2026-11-02', memo: 'in', debit: 500 * N, credit: 0 },
      { entryId: 'e2', number: 'JE-0002', entryDate: '2026-11-03', memo: 'out', debit: 0, credit: 200 * N },
    ]);
    expect(rows.map((r) => r.balance)).toEqual([1_500 * N, 1_300 * N]);
    expect(closing).toBe(1_300 * N);
    expect(normalBalance('liability', 0, 700)).toBe(700);
  });
});

describe('validateJournal', () => {
  const good = {
    entryDate: '2026-11-23',
    memo: 'Owner capital',
    lines: [
      { accountId: 'bank', debit: 100_000 * N },
      { accountId: 'capital', credit: 100_000 * N },
    ],
  };

  it('accepts a balanced entry and fills both sides of each line', () => {
    const out = validateJournal(good);
    expect(out.kind).toBe('manual');
    expect(out.lines).toEqual([
      expect.objectContaining({ accountId: 'bank', debit: 100_000 * N, credit: 0 }),
      expect.objectContaining({ accountId: 'capital', debit: 0, credit: 100_000 * N }),
    ]);
  });

  it.each([
    ['unbalanced', { ...good, lines: [{ accountId: 'bank', debit: 2 }, { accountId: 'capital', credit: 1 }] }, /must be equal/],
    ['one line', { ...good, lines: [{ accountId: 'bank', debit: 1 }] }, /at least two/],
    ['both sides on a line', { ...good, lines: [{ accountId: 'bank', debit: 1, credit: 1 }, { accountId: 'capital', credit: 0 }] }, /not both/],
    ['a zero line', { ...good, lines: [{ accountId: 'bank', debit: 0 }, { accountId: 'capital', credit: 0 }] }, /not neither/],
    ['fractions of a kobo', { ...good, lines: [{ accountId: 'bank', debit: 1.5 }, { accountId: 'capital', credit: 1.5 }] }, /whole kobo/],
    ['negative amounts', { ...good, lines: [{ accountId: 'bank', debit: -5 }, { accountId: 'capital', credit: -5 }] }, /whole kobo/],
    ['no account', { ...good, lines: [{ accountId: '', debit: 1 }, { accountId: 'capital', credit: 1 }] }, /choose an account/],
    ['a bad date', { ...good, entryDate: '2026-02-30' }, /entryDate/],
    ['an unknown kind', { ...good, kind: 'opening' as never }, /kind/],
  ])('refuses %s', (_name, input, message) => {
    expect(() => validateJournal(input as never)).toThrow(JournalInputError);
    expect(() => validateJournal(input as never)).toThrow(message);
  });

  it('a reversal swaps every debit and credit', () => {
    expect(reversalLines([{ debit: 5, credit: 0 }, { debit: 0, credit: 5 }])).toEqual([{ debit: 0, credit: 5 }, { debit: 5, credit: 0 }]);
  });

  it('isIsoDate rejects impossible dates', () => {
    expect(isIsoDate('2026-11-23')).toBe(true);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('23/11/2026')).toBe(false);
  });
});

describe('starter chart', () => {
  it('every parent exists, is a group and has the same type; codes and keys are unique', () => {
    const byCode = new Map(STARTER_CHART.map((a) => [a.code, a]));
    expect(byCode.size).toBe(STARTER_CHART.length);
    const keys = STARTER_CHART.map((a) => a.systemKey).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
    for (const a of STARTER_CHART) {
      if (!a.parent) continue;
      const p = byCode.get(a.parent);
      expect(p, a.code).toBeDefined();
      expect(p!.isGroup, a.code).toBe(true);
      expect(p!.type, a.code).toBe(a.type);
      // A parent is listed before its children, so seeding can resolve it.
      expect(STARTER_CHART.indexOf(p!)).toBeLessThan(STARTER_CHART.indexOf(a));
    }
    for (const key of ['bank', 'cash', 'accounts_payable', 'accounts_receivable', 'staff_advances', 'retained_earnings']) {
      expect(keys).toContain(key);
    }
  });
});
