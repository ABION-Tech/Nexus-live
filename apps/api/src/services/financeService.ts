// Session 63 — Finance, Phase 1: the books. Backs routes/finance.ts.
//
// Everything runs inside withOrgContext, so the company isolation (RLS)
// that protects tasks protects the books too. The ledger rules are
// enforced twice: here, for a clear message before anything is written
// (financeReports.validateJournal), and in 0049's triggers, which no
// code path can skip. A trigger refusal comes back as FinanceError
// 'rejected' with the trigger's own words.
import type pg from 'pg';
import { withOrgContext } from '../db.js';
import type {
  Department,
  FinAccount,
  FinAccountType,
  FinBalanceSheet,
  FinGeneralLedger,
  FinJournalEntry,
  FinJournalInput,
  FinJournalLine,
  FinPeriod,
  FinPeriodStatus,
  FinProfitAndLoss,
  FinReportFilter,
  FinSettings,
  FinSummary,
  FinTrialBalance,
} from '@nexus/shared';
import { FIN_ACCOUNT_TYPES } from '@nexus/shared';
import { STARTER_CHART } from './financeChart.js';
import {
  balanceSheet,
  isIsoDate,
  normalBalance,
  profitAndLoss,
  reversalLines,
  runningLedger,
  trialBalance,
  validateJournal,
  type AccountTotals,
  type LedgerMovement,
} from './financeReports.js';

export class FinanceError extends Error {
  constructor(
    public code: 'not_found' | 'invalid' | 'rejected' | 'conflict',
    message: string
  ) {
    super(message);
    this.name = 'FinanceError';
  }
}

/** Dates are read as text (`::text`) in every query here: pg turns a
 * `date` into a local-midnight Date, which prints as the day before on a
 * server east of UTC (the Session 58 EOD bug). */
/** pg returns bigint sums as strings. Every amount here is far inside the
 * safe-integer range (financeReports.MAX_LINE_KOBO), so Number is exact. */
function kobo(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(n)) throw new FinanceError('invalid', 'Amount outside the supported range.');
  return n;
}

function dateOnly(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  // Never reached by these queries (they select ::text), kept safe anyway.
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Turns a 0049 trigger refusal ("fin: …") or a unique clash into a
 * FinanceError; anything else is rethrown untouched. */
function mapDbError(err: unknown): never {
  const e = err as { code?: string; message?: string; constraint?: string };
  if (e?.code === '23514' && typeof e.message === 'string' && e.message.startsWith('fin: ')) {
    throw new FinanceError('rejected', e.message.slice(5).replace(/^./, (c) => c.toUpperCase()) + '.');
  }
  if (e?.code === '23514') throw new FinanceError('invalid', 'A value is outside what is allowed.');
  if (e?.code === '23505') {
    if (e.constraint === 'fin_accounts_org_id_code_key') throw new FinanceError('conflict', 'That account code is already used.');
    if (e.constraint === 'departments_name_unique') throw new FinanceError('conflict', 'A department with that name already exists.');
    if (e.constraint === 'fin_entries_one_reversal') throw new FinanceError('conflict', 'That entry has already been reversed.');
    throw new FinanceError('conflict', 'That already exists.');
  }
  if (e?.code === '23503') throw new FinanceError('invalid', 'Something it refers to does not exist.');
  if (e?.code === '22P02') throw new FinanceError('invalid', 'An id is not valid.');
  throw err;
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof FinanceError) throw err;
    return mapDbError(err);
  }
}

/** Today in Lagos, as YYYY-MM-DD (the companies' books are kept in WAT). */
export function todayLagos(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// ---------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------
interface SettingsRow {
  base_currency: string;
  fiscal_year_start_month: number;
  vat_rate_bp: number | null;
  wht_rate_bp: number | null;
  chart_seeded_at: Date | null;
}

function toSettings(row: SettingsRow | undefined): FinSettings {
  return {
    baseCurrency: row?.base_currency ?? 'NGN',
    fiscalYearStartMonth: row?.fiscal_year_start_month ?? 1,
    vatRateBp: row?.vat_rate_bp ?? undefined,
    whtRateBp: row?.wht_rate_bp ?? undefined,
    chartSeeded: Boolean(row?.chart_seeded_at),
  };
}

export async function getSettings(orgId: string): Promise<FinSettings> {
  return withOrgContext(orgId, async (client) => {
    const { rows } = await client.query<SettingsRow>(`select * from fin_settings where org_id = $1`, [orgId]);
    return toSettings(rows[0]);
  });
}

export interface SettingsPatch {
  fiscalYearStartMonth?: number;
  vatRateBp?: number | null;
  whtRateBp?: number | null;
}

export async function updateSettings(orgId: string, patch: SettingsPatch): Promise<FinSettings> {
  const rate = (v: unknown) => v === null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10000);
  if (patch.fiscalYearStartMonth !== undefined && !(Number.isInteger(patch.fiscalYearStartMonth) && patch.fiscalYearStartMonth >= 1 && patch.fiscalYearStartMonth <= 12)) {
    throw new FinanceError('invalid', 'fiscalYearStartMonth must be 1 to 12.');
  }
  if (patch.vatRateBp !== undefined && !rate(patch.vatRateBp)) throw new FinanceError('invalid', 'vatRateBp must be 0 to 10000 (basis points) or null.');
  if (patch.whtRateBp !== undefined && !rate(patch.whtRateBp)) throw new FinanceError('invalid', 'whtRateBp must be 0 to 10000 (basis points) or null.');
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      await client.query(`insert into fin_settings (org_id) values ($1) on conflict (org_id) do nothing`, [orgId]);
      const { rows } = await client.query<SettingsRow>(
        `update fin_settings set
           fiscal_year_start_month = coalesce($2, fiscal_year_start_month),
           vat_rate_bp = case when $3::boolean then $4::integer else vat_rate_bp end,
           wht_rate_bp = case when $5::boolean then $6::integer else wht_rate_bp end,
           updated_at = now()
         where org_id = $1 returning *`,
        [
          orgId,
          patch.fiscalYearStartMonth ?? null,
          patch.vatRateBp !== undefined,
          patch.vatRateBp ?? null,
          patch.whtRateBp !== undefined,
          patch.whtRateBp ?? null,
        ]
      );
      return toSettings(rows[0]);
    })
  );
}

// ---------------------------------------------------------------------
// Chart of accounts
// ---------------------------------------------------------------------
interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: FinAccountType;
  parent_id: string | null;
  is_group: boolean;
  system_key: string | null;
  active: boolean;
}

function toAccount(row: AccountRow): FinAccount {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    parentId: row.parent_id ?? undefined,
    isGroup: row.is_group,
    systemKey: row.system_key ?? undefined,
    active: row.active,
  };
}

async function readAccounts(client: pg.PoolClient, orgId: string): Promise<FinAccount[]> {
  const { rows } = await client.query<AccountRow>(`select * from fin_accounts where org_id = $1 order by code`, [orgId]);
  return rows.map(toAccount);
}

/** Creates the starter chart. Safe to run again: accounts whose code
 * already exists are left as they are. Returns how many were added. */
export async function seedChart(orgId: string): Promise<{ created: number }> {
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      const idByCode = new Map<string, string>();
      const { rows: existing } = await client.query<{ id: string; code: string }>(`select id, code from fin_accounts where org_id = $1`, [orgId]);
      for (const r of existing) idByCode.set(r.code, r.id);
      let created = 0;
      for (const a of STARTER_CHART) {
        if (idByCode.has(a.code)) continue;
        // A system key already taken by an account the company made keeps
        // its owner; the template account is added without the key.
        const keyTaken = a.systemKey
          ? (await client.query(`select 1 from fin_accounts where org_id = $1 and system_key = $2`, [orgId, a.systemKey])).rows.length > 0
          : false;
        const { rows } = await client.query<{ id: string }>(
          `insert into fin_accounts (org_id, code, name, type, parent_id, is_group, system_key)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [orgId, a.code, a.name, a.type, a.parent ? idByCode.get(a.parent) ?? null : null, a.isGroup ?? false, keyTaken ? null : a.systemKey ?? null]
        );
        idByCode.set(a.code, rows[0]!.id);
        created += 1;
      }
      await client.query(
        `insert into fin_settings (org_id, chart_seeded_at) values ($1, now())
         on conflict (org_id) do update set chart_seeded_at = coalesce(fin_settings.chart_seeded_at, now()), updated_at = now()`,
        [orgId]
      );
      return { created };
    })
  );
}

async function totalsFor(
  client: pg.PoolClient,
  orgId: string,
  range: { from?: string; to?: string },
  filter: FinReportFilter = {}
): Promise<AccountTotals[]> {
  const params: unknown[] = [orgId];
  const where = [`e.org_id = $1`, `e.status = 'posted'`];
  if (range.from) {
    params.push(range.from);
    where.push(`e.entry_date >= $${params.length}`);
  }
  if (range.to) {
    params.push(range.to);
    where.push(`e.entry_date <= $${params.length}`);
  }
  if (filter.departmentId) {
    params.push(filter.departmentId);
    where.push(`l.department_id = $${params.length}`);
  }
  if (filter.business) {
    params.push(filter.business);
    where.push(`l.business = $${params.length}`);
  }
  if (filter.projectId) {
    params.push(filter.projectId);
    where.push(`l.project_id = $${params.length}`);
  }
  const { rows } = await client.query<{ account_id: string; debit: string; credit: string }>(
    `select l.account_id, sum(l.debit)::text as debit, sum(l.credit)::text as credit
       from fin_journal_lines l join fin_journal_entries e on e.id = l.entry_id
      where ${where.join(' and ')}
      group by l.account_id`,
    params
  );
  return rows.map((r) => ({ accountId: r.account_id, debit: kobo(r.debit), credit: kobo(r.credit) }));
}

export async function listAccounts(orgId: string): Promise<FinAccount[]> {
  return withOrgContext(orgId, async (client) => {
    const accounts = await readAccounts(client, orgId);
    const totals = new Map((await totalsFor(client, orgId, {})).map((t) => [t.accountId, t]));
    const leafBalance = new Map<string, number>();
    for (const a of accounts) {
      const t = totals.get(a.id);
      leafBalance.set(a.id, t ? normalBalance(a.type, t.debit, t.credit) : 0);
    }
    // A group's balance is the sum of everything under it.
    const children = new Map<string, FinAccount[]>();
    for (const a of accounts) if (a.parentId) children.set(a.parentId, [...(children.get(a.parentId) ?? []), a]);
    const seen = new Set<string>();
    const balanceOf = (a: FinAccount): number => {
      if (!a.isGroup) return leafBalance.get(a.id) ?? 0;
      if (seen.has(a.id)) return 0;
      seen.add(a.id);
      return (children.get(a.id) ?? []).reduce((s, c) => s + balanceOf(c), 0);
    };
    return accounts.map((a) => {
      seen.clear();
      return { ...a, balance: balanceOf(a) };
    });
  });
}

export interface AccountInput {
  code: string;
  name: string;
  type: FinAccountType;
  parentId?: string;
  isGroup?: boolean;
}

function checkAccountInput(input: { code?: string; name?: string; type?: FinAccountType }, creating: boolean): void {
  if (creating || input.code !== undefined) {
    if (typeof input.code !== 'string' || !/^[0-9A-Za-z.-]{1,20}$/.test(input.code)) throw new FinanceError('invalid', 'code must be 1 to 20 letters, digits, dots or dashes.');
  }
  if (creating || input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.trim().length < 1 || input.name.trim().length > 120) throw new FinanceError('invalid', 'name must be 1 to 120 characters.');
  }
  if (creating && !FIN_ACCOUNT_TYPES.includes(input.type as FinAccountType)) {
    throw new FinanceError('invalid', `type must be one of ${FIN_ACCOUNT_TYPES.join(', ')}.`);
  }
}

export async function createAccount(orgId: string, input: Partial<AccountInput>): Promise<FinAccount> {
  checkAccountInput(input, true);
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      const { rows } = await client.query<AccountRow>(
        `insert into fin_accounts (org_id, code, name, type, parent_id, is_group)
         values ($1, $2, $3, $4, $5, $6) returning *`,
        [orgId, input.code, input.name!.trim(), input.type, input.parentId || null, input.isGroup ?? false]
      );
      return toAccount(rows[0]!);
    })
  );
}

export interface AccountPatch {
  code?: string;
  name?: string;
  parentId?: string | null;
  active?: boolean;
}

export async function updateAccount(orgId: string, id: string, patch: AccountPatch): Promise<{ before: FinAccount; after: FinAccount }> {
  checkAccountInput(patch, false);
  if (patch.active !== undefined && typeof patch.active !== 'boolean') throw new FinanceError('invalid', 'active must be true or false.');
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      const { rows: found } = await client.query<AccountRow>(`select * from fin_accounts where org_id = $1 and id = $2 for update`, [orgId, id]);
      if (!found[0]) throw new FinanceError('not_found', 'Account not found.');
      const { rows } = await client.query<AccountRow>(
        `update fin_accounts set
           code = coalesce($3, code),
           name = coalesce($4, name),
           parent_id = case when $5::boolean then $6::uuid else parent_id end,
           active = coalesce($7, active)
         where org_id = $1 and id = $2 returning *`,
        [orgId, id, patch.code ?? null, patch.name?.trim() ?? null, patch.parentId !== undefined, patch.parentId ?? null, patch.active ?? null]
      );
      return { before: toAccount(found[0]), after: toAccount(rows[0]!) };
    })
  );
}

// ---------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------
interface DepartmentRow {
  id: string;
  name: string;
  head_user_id: string | null;
  head_name: string | null;
  active: boolean;
}

function toDepartment(row: DepartmentRow): Department {
  return { id: row.id, name: row.name, headUserId: row.head_user_id ?? undefined, headName: row.head_name ?? undefined, active: row.active };
}

const DEPARTMENT_SELECT = `select d.id, d.name, d.head_user_id, u.name as head_name, d.active
  from departments d left join users u on u.id = d.head_user_id`;

export async function listDepartments(orgId: string): Promise<Department[]> {
  return withOrgContext(orgId, async (client) => {
    const { rows } = await client.query<DepartmentRow>(`${DEPARTMENT_SELECT} where d.org_id = $1 order by lower(d.name)`, [orgId]);
    return rows.map(toDepartment);
  });
}

/** The head must be a member of this company (org_memberships). */
async function checkHead(client: pg.PoolClient, orgId: string, userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const { rows } = await client.query(`select 1 from org_memberships where org_id = $1 and user_id = $2`, [orgId, userId]);
  if (rows.length === 0) throw new FinanceError('invalid', 'The head must be a member of this company.');
}

export async function createDepartment(orgId: string, input: { name?: string; headUserId?: string }): Promise<Department> {
  const name = input.name?.trim();
  if (!name || name.length > 80) throw new FinanceError('invalid', 'name must be 1 to 80 characters.');
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      await checkHead(client, orgId, input.headUserId);
      const { rows } = await client.query<{ id: string }>(
        `insert into departments (org_id, name, head_user_id) values ($1, $2, $3) returning id`,
        [orgId, name, input.headUserId || null]
      );
      const { rows: out } = await client.query<DepartmentRow>(`${DEPARTMENT_SELECT} where d.id = $1`, [rows[0]!.id]);
      return toDepartment(out[0]!);
    })
  );
}

export async function updateDepartment(
  orgId: string,
  id: string,
  patch: { name?: string; headUserId?: string | null; active?: boolean }
): Promise<{ before: Department; after: Department }> {
  const name = patch.name?.trim();
  if (patch.name !== undefined && (!name || name.length > 80)) throw new FinanceError('invalid', 'name must be 1 to 80 characters.');
  if (patch.active !== undefined && typeof patch.active !== 'boolean') throw new FinanceError('invalid', 'active must be true or false.');
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      const { rows: found } = await client.query<DepartmentRow>(`${DEPARTMENT_SELECT} where d.org_id = $1 and d.id = $2`, [orgId, id]);
      if (!found[0]) throw new FinanceError('not_found', 'Department not found.');
      if (patch.headUserId) await checkHead(client, orgId, patch.headUserId);
      await client.query(
        `update departments set
           name = coalesce($3, name),
           head_user_id = case when $4::boolean then $5::uuid else head_user_id end,
           active = coalesce($6, active)
         where org_id = $1 and id = $2`,
        [orgId, id, name ?? null, patch.headUserId !== undefined, patch.headUserId ?? null, patch.active ?? null]
      );
      const { rows } = await client.query<DepartmentRow>(`${DEPARTMENT_SELECT} where d.id = $1`, [id]);
      return { before: toDepartment(found[0]), after: toDepartment(rows[0]!) };
    })
  );
}

// ---------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------
export async function listPeriods(orgId: string): Promise<FinPeriod[]> {
  return withOrgContext(orgId, async (client) => {
    const { rows } = await client.query<{ month_start: string; status: FinPeriodStatus }>(
      `select month_start::text as month_start, status from fin_periods where org_id = $1 order by month_start desc`,
      [orgId]
    );
    return rows.map((r) => ({ monthStart: dateOnly(r.month_start), status: r.status }));
  });
}

export async function setPeriodStatus(orgId: string, monthStart: string, status: FinPeriodStatus, userId: string): Promise<FinPeriod> {
  if (!isIsoDate(monthStart) || !monthStart.endsWith('-01')) throw new FinanceError('invalid', 'monthStart must be the first day of a month (YYYY-MM-01).');
  if (!['open', 'closed', 'locked'].includes(status)) throw new FinanceError('invalid', 'status must be open, closed or locked.');
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      const { rows } = await client.query<{ month_start: string; status: FinPeriodStatus }>(
        `insert into fin_periods (org_id, month_start, status, changed_by, changed_at) values ($1, $2, $3, $4, now())
         on conflict (org_id, month_start) do update set status = excluded.status, changed_by = excluded.changed_by, changed_at = now()
         returning month_start::text as month_start, status`,
        [orgId, monthStart, status, userId]
      );
      return { monthStart: dateOnly(rows[0]!.month_start), status: rows[0]!.status };
    })
  );
}

// ---------------------------------------------------------------------
// Journal entries
// ---------------------------------------------------------------------
interface EntryRow {
  id: string;
  number: string;
  entry_date: string;
  memo: string;
  source_kind: string;
  source_id: string | null;
  status: 'draft' | 'posted';
  reverses_id: string | null;
  reversed_by_id: string | null;
  created_by_name: string | null;
  posted_at: Date | null;
  total: string | null;
}

function toEntry(row: EntryRow): FinJournalEntry {
  return {
    id: row.id,
    number: row.number,
    entryDate: dateOnly(row.entry_date),
    memo: row.memo,
    sourceKind: row.source_kind,
    sourceId: row.source_id ?? undefined,
    status: row.status,
    reversesId: row.reverses_id ?? undefined,
    reversedById: row.reversed_by_id ?? undefined,
    createdByName: row.created_by_name ?? undefined,
    postedAt: row.posted_at?.toISOString(),
    total: kobo(row.total),
  };
}

const ENTRY_SELECT = `select e.id, e.number, e.entry_date::text as entry_date, e.memo, e.source_kind, e.source_id, e.status,
    e.reverses_id, e.reversed_by_id, u.name as created_by_name, e.posted_at,
    (select sum(debit) from fin_journal_lines where entry_id = e.id)::text as total
  from fin_journal_entries e left join users u on u.id = e.created_by`;

async function readLines(client: pg.PoolClient, entryId: string): Promise<FinJournalLine[]> {
  const { rows } = await client.query<{
    line_no: number;
    account_id: string;
    code: string;
    name: string;
    debit: string;
    credit: string;
    department_id: string | null;
    business: string | null;
    project_id: string | null;
    memo: string | null;
  }>(
    `select l.line_no, l.account_id, a.code, a.name, l.debit::text, l.credit::text, l.department_id, l.business, l.project_id, l.memo
       from fin_journal_lines l join fin_accounts a on a.id = l.account_id
      where l.entry_id = $1 order by l.line_no`,
    [entryId]
  );
  return rows.map((r) => ({
    lineNo: r.line_no,
    accountId: r.account_id,
    accountCode: r.code,
    accountName: r.name,
    debit: kobo(r.debit),
    credit: kobo(r.credit),
    departmentId: r.department_id ?? undefined,
    business: r.business ?? undefined,
    projectId: r.project_id ?? undefined,
    memo: r.memo ?? undefined,
  }));
}

async function nextNumber(client: pg.PoolClient, orgId: string): Promise<string> {
  const { rows } = await client.query<{ n: number }>(
    `insert into fin_settings (org_id, next_journal_number) values ($1, 2)
     on conflict (org_id) do update set next_journal_number = fin_settings.next_journal_number + 1, updated_at = now()
     returning next_journal_number - 1 as n`,
    [orgId]
  );
  return `JE-${String(rows[0]!.n).padStart(4, '0')}`;
}

interface PostInput {
  entryDate: string;
  memo: string;
  sourceKind: string;
  sourceId?: string;
  reversesId?: string;
  lines: Array<{ accountId: string; debit: number; credit: number; departmentId?: string; business?: string; projectId?: string; memo?: string }>;
}

/** Draft → lines → posted, in the caller's transaction. 0049's triggers
 * check every rule again at each step. */
async function postEntry(client: pg.PoolClient, orgId: string, userId: string, input: PostInput): Promise<string> {
  const number = await nextNumber(client, orgId);
  const { rows } = await client.query<{ id: string }>(
    `insert into fin_journal_entries (org_id, number, entry_date, memo, source_kind, source_id, reverses_id, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [orgId, number, input.entryDate, input.memo, input.sourceKind, input.sourceId ?? null, input.reversesId ?? null, userId]
  );
  const entryId = rows[0]!.id;
  let lineNo = 0;
  for (const l of input.lines) {
    lineNo += 1;
    await client.query(
      `insert into fin_journal_lines (org_id, entry_id, line_no, account_id, debit, credit, department_id, business, project_id, memo)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [orgId, entryId, lineNo, l.accountId, l.debit, l.credit, l.departmentId ?? null, l.business ?? null, l.projectId ?? null, l.memo ?? null]
    );
  }
  await client.query(`update fin_journal_entries set status = 'posted', posted_by = $2 where id = $1`, [entryId, userId]);
  return entryId;
}

async function readEntry(client: pg.PoolClient, orgId: string, id: string): Promise<FinJournalEntry | null> {
  const { rows } = await client.query<EntryRow>(`${ENTRY_SELECT} where e.org_id = $1 and e.id = $2`, [orgId, id]);
  if (!rows[0]) return null;
  return { ...toEntry(rows[0]), lines: await readLines(client, id) };
}

export async function createJournal(orgId: string, userId: string, input: Partial<FinJournalInput>): Promise<FinJournalEntry> {
  const clean = validateJournal(input);
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      const id = await postEntry(client, orgId, userId, { entryDate: clean.entryDate, memo: clean.memo, sourceKind: clean.kind, lines: clean.lines });
      return (await readEntry(client, orgId, id))!;
    })
  );
}

export async function reverseJournal(
  orgId: string,
  userId: string,
  id: string,
  options: { entryDate?: string; memo?: string } = {}
): Promise<FinJournalEntry> {
  if (options.entryDate !== undefined && !isIsoDate(options.entryDate)) throw new FinanceError('invalid', 'entryDate must be a date (YYYY-MM-DD).');
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      const original = await readEntry(client, orgId, id);
      if (!original) throw new FinanceError('not_found', 'Entry not found.');
      if (original.status !== 'posted') throw new FinanceError('rejected', 'Only a posted entry can be reversed.');
      if (original.reversedById) throw new FinanceError('conflict', 'That entry has already been reversed.');
      if (original.reversesId) throw new FinanceError('rejected', 'A reversal cannot itself be reversed; post a new entry instead.');
      const reversalId = await postEntry(client, orgId, userId, {
        entryDate: options.entryDate ?? todayLagos(),
        memo: (options.memo?.trim() || `Reverses ${original.number}${original.memo ? `: ${original.memo}` : ''}`).slice(0, 500),
        sourceKind: 'reversal',
        reversesId: original.id,
        lines: reversalLines(original.lines!).map((l) => ({
          accountId: l.accountId,
          debit: l.debit,
          credit: l.credit,
          departmentId: l.departmentId,
          business: l.business,
          projectId: l.projectId,
          memo: l.memo,
        })),
      });
      await client.query(`update fin_journal_entries set reversed_by_id = $2 where id = $1`, [original.id, reversalId]);
      return (await readEntry(client, orgId, reversalId))!;
    })
  );
}

export interface JournalListQuery {
  from?: string;
  to?: string;
  accountId?: string;
  limit?: number;
  offset?: number;
}

export async function listJournals(orgId: string, query: JournalListQuery): Promise<{ entries: FinJournalEntry[]; total: number }> {
  const params: unknown[] = [orgId];
  const where = [`e.org_id = $1`];
  if (query.from) {
    params.push(query.from);
    where.push(`e.entry_date >= $${params.length}`);
  }
  if (query.to) {
    params.push(query.to);
    where.push(`e.entry_date <= $${params.length}`);
  }
  if (query.accountId) {
    params.push(query.accountId);
    where.push(`exists (select 1 from fin_journal_lines l where l.entry_id = e.id and l.account_id = $${params.length})`);
  }
  const limit = Math.min(Math.max(query.limit ?? 100, 1), 500);
  const offset = Math.max(query.offset ?? 0, 0);
  return withOrgContext(orgId, async (client) => {
    const { rows: count } = await client.query<{ n: string }>(`select count(*)::text as n from fin_journal_entries e where ${where.join(' and ')}`, params);
    const { rows } = await client.query<EntryRow>(
      `${ENTRY_SELECT} where ${where.join(' and ')} order by e.entry_date desc, e.number desc limit ${limit} offset ${offset}`,
      params
    );
    return { entries: rows.map(toEntry), total: Number(count[0]!.n) };
  });
}

export async function getJournal(orgId: string, id: string): Promise<FinJournalEntry | null> {
  return guarded(() => withOrgContext(orgId, (client) => readEntry(client, orgId, id)));
}

// ---------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------
export async function getTrialBalance(orgId: string, asOf: string, filter: FinReportFilter = {}): Promise<FinTrialBalance> {
  return withOrgContext(orgId, async (client) => trialBalance(await readAccounts(client, orgId), await totalsFor(client, orgId, { to: asOf }, filter), asOf));
}

export async function getProfitAndLoss(orgId: string, from: string, to: string, filter: FinReportFilter = {}): Promise<FinProfitAndLoss> {
  return withOrgContext(orgId, async (client) => profitAndLoss(await readAccounts(client, orgId), await totalsFor(client, orgId, { from, to }, filter), from, to));
}

export async function getBalanceSheet(orgId: string, asOf: string, filter: FinReportFilter = {}): Promise<FinBalanceSheet> {
  return withOrgContext(orgId, async (client) => balanceSheet(await readAccounts(client, orgId), await totalsFor(client, orgId, { to: asOf }, filter), asOf));
}

export async function getGeneralLedger(orgId: string, accountId: string, from: string, to: string): Promise<FinGeneralLedger> {
  return guarded(() =>
    withOrgContext(orgId, async (client) => {
      const { rows: acc } = await client.query<AccountRow>(`select * from fin_accounts where org_id = $1 and id = $2`, [orgId, accountId]);
      if (!acc[0]) throw new FinanceError('not_found', 'Account not found.');
      const account = toAccount(acc[0]);
      if (account.isGroup) throw new FinanceError('invalid', 'Choose an account that takes entries, not a group.');
      const { rows: before } = await client.query<{ debit: string | null; credit: string | null }>(
        `select sum(l.debit)::text as debit, sum(l.credit)::text as credit
           from fin_journal_lines l join fin_journal_entries e on e.id = l.entry_id
          where e.org_id = $1 and e.status = 'posted' and l.account_id = $2 and e.entry_date < $3`,
        [orgId, accountId, from]
      );
      const opening = normalBalance(account.type, kobo(before[0]?.debit), kobo(before[0]?.credit));
      const { rows } = await client.query<{ entry_id: string; number: string; entry_date: string; memo: string; debit: string; credit: string }>(
        `select e.id as entry_id, e.number, e.entry_date::text as entry_date, coalesce(nullif(l.memo, ''), e.memo) as memo, l.debit::text, l.credit::text
           from fin_journal_lines l join fin_journal_entries e on e.id = l.entry_id
          where e.org_id = $1 and e.status = 'posted' and l.account_id = $2 and e.entry_date between $3 and $4
          order by e.entry_date, e.number, l.line_no`,
        [orgId, accountId, from, to]
      );
      const movements: LedgerMovement[] = rows.map((r) => ({
        entryId: r.entry_id,
        number: r.number,
        entryDate: dateOnly(r.entry_date),
        memo: r.memo,
        debit: kobo(r.debit),
        credit: kobo(r.credit),
      }));
      const { rows: out, closing } = runningLedger(account.type, opening, movements);
      return { account, from, to, opening, rows: out, closing };
    })
  );
}

export async function getSummary(orgId: string, now: Date = new Date()): Promise<FinSummary> {
  const today = todayLagos(now);
  const monthStart = `${today.slice(0, 8)}01`;
  return withOrgContext(orgId, async (client) => {
    const accounts = await readAccounts(client, orgId);
    const { rows: settings } = await client.query<SettingsRow>(`select * from fin_settings where org_id = $1`, [orgId]);
    const all = new Map((await totalsFor(client, orgId, { to: today })).map((t) => [t.accountId, t]));
    const balanceOfKey = (key: string): number => {
      const a = accounts.find((x) => x.systemKey === key);
      const t = a ? all.get(a.id) : undefined;
      return a && t ? normalBalance(a.type, t.debit, t.credit) : 0;
    };
    const pnl = profitAndLoss(accounts, await totalsFor(client, orgId, { from: monthStart, to: today }), monthStart, today);
    const { rows: n } = await client.query<{ n: string }>(
      `select count(*)::text as n from fin_journal_entries where org_id = $1 and status = 'posted' and entry_date between $2 and $3`,
      [orgId, monthStart, today]
    );
    return {
      chartSeeded: Boolean(settings[0]?.chart_seeded_at) || accounts.length > 0,
      bank: balanceOfKey('bank'),
      cash: balanceOfKey('cash'),
      payables: balanceOfKey('accounts_payable'),
      receivables: balanceOfKey('accounts_receivable'),
      staffAdvances: balanceOfKey('staff_advances'),
      incomeThisMonth: pnl.totalIncome,
      expensesThisMonth: pnl.totalExpenses,
      entriesThisMonth: Number(n[0]!.n),
    };
  });
}
