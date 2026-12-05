// Session 63 — the arithmetic of the books, kept pure so it can be tested
// without a database (financeReports.test.ts). financeService.ts reads
// the posted line totals per account and hands them here.
//
// Normal direction: assets and expenses grow with debits; liabilities,
// equity and income grow with credits. A contra account (accumulated
// depreciation is an asset with a credit balance) simply comes out
// negative in its own section, which is how a balance sheet shows it.
import type {
  FinAccount,
  FinAccountType,
  FinAmountRow,
  FinBalanceSheet,
  FinJournalInput,
  FinJournalLineInput,
  FinLedgerRow,
  FinProfitAndLoss,
  FinTrialBalance,
} from '@nexus/shared';

export interface AccountTotals {
  accountId: string;
  debit: number;
  credit: number;
}

/** Largest single amount accepted: ₦10 trillion, in kobo. Far inside
 * Number.MAX_SAFE_INTEGER, so sums of many lines stay exact. */
export const MAX_LINE_KOBO = 1_000_000_000_000_000;
export const MAX_LINES = 200;

export function isDebitNormal(type: FinAccountType): boolean {
  return type === 'asset' || type === 'expense';
}

export function normalBalance(type: FinAccountType, debit: number, credit: number): number {
  return isDebitNormal(type) ? debit - credit : credit - debit;
}

function byCode(a: { code: string }, b: { code: string }): number {
  return a.code.localeCompare(b.code, 'en', { numeric: true });
}

function totalsMap(totals: AccountTotals[]): Map<string, AccountTotals> {
  return new Map(totals.map((t) => [t.accountId, t]));
}

function amountRows(accounts: FinAccount[], totals: Map<string, AccountTotals>, types: FinAccountType[]): FinAmountRow[] {
  return accounts
    .filter((a) => !a.isGroup && types.includes(a.type))
    .map((a) => {
      const t = totals.get(a.id);
      return { accountId: a.id, code: a.code, name: a.name, type: a.type, amount: t ? normalBalance(a.type, t.debit, t.credit) : 0 };
    })
    .filter((r) => r.amount !== 0)
    .sort(byCode);
}

function sum(rows: FinAmountRow[]): number {
  return rows.reduce((s, r) => s + r.amount, 0);
}

export function trialBalance(accounts: FinAccount[], totals: AccountTotals[], asOf: string): FinTrialBalance {
  const map = totalsMap(totals);
  const rows = accounts
    .filter((a) => !a.isGroup)
    .map((a) => {
      const t = map.get(a.id);
      const net = t ? t.debit - t.credit : 0;
      return { accountId: a.id, code: a.code, name: a.name, type: a.type, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
    })
    .filter((r) => r.debit !== 0 || r.credit !== 0)
    .sort(byCode);
  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  return { asOf, rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

export function profitAndLoss(accounts: FinAccount[], totals: AccountTotals[], from: string, to: string): FinProfitAndLoss {
  const map = totalsMap(totals);
  const income = amountRows(accounts, map, ['income']);
  const expenses = amountRows(accounts, map, ['expense']);
  const totalIncome = sum(income);
  const totalExpenses = sum(expenses);
  return { from, to, income, expenses, totalIncome, totalExpenses, netProfit: totalIncome - totalExpenses };
}

/** `totals` = every posted line up to and including `asOf`. Income and
 * expenses not yet closed into retained earnings show as one equity
 * figure, so the sheet balances before any year-end close exists. */
export function balanceSheet(accounts: FinAccount[], totals: AccountTotals[], asOf: string): FinBalanceSheet {
  const map = totalsMap(totals);
  const assets = amountRows(accounts, map, ['asset']);
  const liabilities = amountRows(accounts, map, ['liability']);
  const equity = amountRows(accounts, map, ['equity']);
  const profitNotClosed = sum(amountRows(accounts, map, ['income'])) - sum(amountRows(accounts, map, ['expense']));
  const totalAssets = sum(assets);
  const totalLiabilities = sum(liabilities);
  const totalEquity = sum(equity) + profitNotClosed;
  return {
    asOf,
    assets,
    liabilities,
    equity,
    totalAssets,
    totalLiabilities,
    totalEquity,
    profitNotClosed,
    balanced: totalAssets === totalLiabilities + totalEquity,
  };
}

export interface LedgerMovement {
  entryId: string;
  number: string;
  entryDate: string;
  memo: string;
  debit: number;
  credit: number;
}

export function runningLedger(type: FinAccountType, opening: number, movements: LedgerMovement[]): { rows: FinLedgerRow[]; closing: number } {
  let balance = opening;
  const rows = movements.map((m) => {
    balance += normalBalance(type, m.debit, m.credit);
    return { ...m, balance };
  });
  return { rows, closing: balance };
}

export class JournalInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalInputError';
  }
}

export function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function isKobo(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_LINE_KOBO;
}

export interface CleanLine extends FinJournalLineInput {
  debit: number;
  credit: number;
}

/** Checks a journal before it reaches the database (which checks again).
 * Returns the lines with debit and credit both set. */
export function validateJournal(input: Partial<FinJournalInput> | undefined): { entryDate: string; memo: string; kind: 'manual' | 'adjustment'; lines: CleanLine[] } {
  if (!input || typeof input !== 'object') throw new JournalInputError('A journal entry is required.');
  if (!isIsoDate(input.entryDate)) throw new JournalInputError('entryDate must be a date (YYYY-MM-DD).');
  const memo = typeof input.memo === 'string' ? input.memo.trim() : '';
  if (memo.length > 500) throw new JournalInputError('memo must be 500 characters or fewer.');
  const kind = input.kind ?? 'manual';
  if (kind !== 'manual' && kind !== 'adjustment') throw new JournalInputError("kind must be 'manual' or 'adjustment'.");
  if (!Array.isArray(input.lines) || input.lines.length < 2) throw new JournalInputError('A journal entry needs at least two lines.');
  if (input.lines.length > MAX_LINES) throw new JournalInputError(`A journal entry can have at most ${MAX_LINES} lines.`);

  const lines = input.lines.map((raw, i) => {
    const n = i + 1;
    if (!raw || typeof raw.accountId !== 'string' || !raw.accountId) throw new JournalInputError(`Line ${n}: choose an account.`);
    const debit = raw.debit ?? 0;
    const credit = raw.credit ?? 0;
    if (!isKobo(debit) || !isKobo(credit)) throw new JournalInputError(`Line ${n}: amounts must be whole kobo, 0 or more.`);
    if ((debit > 0) === (credit > 0)) throw new JournalInputError(`Line ${n}: enter a debit or a credit, not both and not neither.`);
    if (raw.memo !== undefined && (typeof raw.memo !== 'string' || raw.memo.length > 300)) throw new JournalInputError(`Line ${n}: memo must be 300 characters or fewer.`);
    if (raw.business !== undefined && (typeof raw.business !== 'string' || raw.business.length > 120)) throw new JournalInputError(`Line ${n}: business is too long.`);
    return {
      accountId: raw.accountId,
      debit,
      credit,
      departmentId: raw.departmentId || undefined,
      business: raw.business?.trim() || undefined,
      projectId: raw.projectId || undefined,
      memo: raw.memo?.trim() || undefined,
    };
  });

  const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
  if (totalDebit !== totalCredit) {
    throw new JournalInputError(`Debits (${totalDebit}) and credits (${totalCredit}) must be equal.`);
  }
  return { entryDate: input.entryDate, memo, kind, lines };
}

/** The lines that undo an entry: every debit becomes a credit. */
export function reversalLines<T extends { debit: number; credit: number }>(lines: T[]): T[] {
  return lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
}
