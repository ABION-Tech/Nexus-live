// Session 63 — pure helpers shared by the Finance pages (kept out of the
// component files so fast refresh works, and so they can be tested).
import { ApiError } from '../../services/apiClient';
import { FIN_ACCOUNT_TYPES, type FinAccount } from '@nexus/shared';
import { naira, parseNaira } from './money';

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : 'Something went wrong.';
}

export interface Row extends FinAccount {
  depth: number;
}

/** Accounts in tree order: each type, then parents before their children, by code. */
export function treeOrder(accounts: FinAccount[]): Row[] {
  const byParent = new Map<string | undefined, FinAccount[]>();
  for (const a of accounts) byParent.set(a.parentId, [...(byParent.get(a.parentId) ?? []), a]);
  for (const list of byParent.values()) list.sort((x, y) => x.code.localeCompare(y.code, 'en', { numeric: true }));
  const ids = new Set(accounts.map((a) => a.id));
  const out: Row[] = [];
  const walk = (a: FinAccount, depth: number) => {
    out.push({ ...a, depth });
    for (const c of byParent.get(a.id) ?? []) walk(c, depth + 1);
  };
  for (const type of FIN_ACCOUNT_TYPES) {
    const roots = accounts
      .filter((a) => a.type === type && (!a.parentId || !ids.has(a.parentId)))
      .sort((x, y) => x.code.localeCompare(y.code, 'en', { numeric: true }));
    for (const r of roots) walk(r, 0);
  }
  return out;
}

export interface DraftLine {
  accountId: string;
  debit: string;
  credit: string;
  departmentId: string;
  memo: string;
}

export const BLANK_LINE: DraftLine = { accountId: '', debit: '', credit: '', departmentId: '', memo: '' };

/** The draft's totals in kobo, and the first problem that stops posting. */
export function draftCheck(lines: DraftLine[]): { debit: number; credit: number; problem?: string } {
  let debit = 0;
  let credit = 0;
  let used = 0;
  for (const [i, l] of lines.entries()) {
    const d = parseNaira(l.debit);
    const c = parseNaira(l.credit);
    if (d === null || c === null) return { debit, credit, problem: `Line ${i + 1}: amounts must be naira, up to two decimals.` };
    if (!l.accountId && (d > 0 || c > 0)) return { debit, credit, problem: `Line ${i + 1}: choose an account.` };
    if (!l.accountId) continue;
    if (d > 0 && c > 0) return { debit, credit, problem: `Line ${i + 1}: a debit or a credit, not both.` };
    if (d === 0 && c === 0) return { debit, credit, problem: `Line ${i + 1}: enter an amount.` };
    debit += d;
    credit += c;
    used += 1;
  }
  if (used < 2) return { debit, credit, problem: 'An entry needs at least two lines.' };
  if (debit !== credit) return { debit, credit, problem: `Debits and credits differ by ${naira(Math.abs(debit - credit))}.` };
  return { debit, credit };
}

/** "7.5" → 750 basis points; blank → null; anything else → undefined. */
export function percentToBp(text: string): number | null | undefined {
  const t = text.trim();
  if (t === '') return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return undefined;
  const bp = Math.round(Number(t) * 100);
  return bp <= 10000 ? bp : undefined;
}

