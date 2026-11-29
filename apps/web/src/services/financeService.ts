// Session 63 — Finance, Phase 1: the books. Thin calls to /finance.
import { apiClient } from './apiClient';
import type {
  Department,
  FinAccount,
  FinAccountType,
  FinBalanceSheet,
  FinGeneralLedger,
  FinJournalEntry,
  FinJournalInput,
  FinPeriod,
  FinPeriodStatus,
  FinProfitAndLoss,
  FinSettings,
  FinSummary,
  FinTrialBalance,
} from '@nexus/shared';

function qs(params: Record<string, string | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v);
  return entries.length ? `?${new URLSearchParams(entries as [string, string][]).toString()}` : '';
}

export const fetchFinanceSummary = () => apiClient.get<FinSummary>('/finance/summary');
export const fetchFinanceSettings = () => apiClient.get<FinSettings>('/finance/settings');
export const updateFinanceSettings = (patch: { fiscalYearStartMonth?: number; vatRateBp?: number | null; whtRateBp?: number | null }) =>
  apiClient.patch<FinSettings>('/finance/settings', patch);

export const fetchAccounts = () => apiClient.get<{ accounts: FinAccount[] }>('/finance/accounts').then((r) => r.accounts);
export const seedChart = () => apiClient.post<{ created: number }>('/finance/accounts/seed');
export const createAccount = (input: { code: string; name: string; type: FinAccountType; parentId?: string; isGroup?: boolean }) =>
  apiClient.post<FinAccount>('/finance/accounts', input);
export const updateAccount = (id: string, patch: { code?: string; name?: string; parentId?: string | null; active?: boolean }) =>
  apiClient.patch<FinAccount>(`/finance/accounts/${id}`, patch);

export const fetchDepartments = () => apiClient.get<{ departments: Department[] }>('/finance/departments').then((r) => r.departments);
export const createDepartment = (input: { name: string; headUserId?: string }) => apiClient.post<Department>('/finance/departments', input);
export const updateDepartment = (id: string, patch: { name?: string; headUserId?: string | null; active?: boolean }) =>
  apiClient.patch<Department>(`/finance/departments/${id}`, patch);

export const fetchPeriods = () => apiClient.get<{ periods: FinPeriod[] }>('/finance/periods').then((r) => r.periods);
export const setPeriodStatus = (monthStart: string, status: FinPeriodStatus) => apiClient.put<FinPeriod>(`/finance/periods/${monthStart}`, { status });

export const fetchJournals = (q: { from?: string; to?: string; accountId?: string; limit?: number } = {}) =>
  apiClient.get<{ entries: FinJournalEntry[]; total: number }>(
    `/finance/journals${qs({ from: q.from, to: q.to, accountId: q.accountId, limit: q.limit ? String(q.limit) : undefined })}`
  );
export const fetchJournal = (id: string) => apiClient.get<FinJournalEntry>(`/finance/journals/${id}`);
export const postJournal = (input: FinJournalInput) => apiClient.post<FinJournalEntry>('/finance/journals', input);
export const reverseJournal = (id: string, input: { entryDate?: string; memo?: string } = {}) =>
  apiClient.post<FinJournalEntry>(`/finance/journals/${id}/reverse`, input);

export const fetchTrialBalance = (asOf: string, departmentId?: string) =>
  apiClient.get<FinTrialBalance>(`/finance/reports/trial-balance${qs({ asOf, departmentId })}`);
export const fetchProfitAndLoss = (from: string, to: string, departmentId?: string) =>
  apiClient.get<FinProfitAndLoss>(`/finance/reports/profit-and-loss${qs({ from, to, departmentId })}`);
export const fetchBalanceSheet = (asOf: string, departmentId?: string) =>
  apiClient.get<FinBalanceSheet>(`/finance/reports/balance-sheet${qs({ asOf, departmentId })}`);
export const fetchLedger = (accountId: string, from: string, to: string) =>
  apiClient.get<FinGeneralLedger>(`/finance/reports/ledger/${accountId}${qs({ from, to })}`);
