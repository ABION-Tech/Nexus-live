// Session 63 — trial balance, P&L, balance sheet and general ledger, each
// showing the check that must hold (PRD "Reports").
import { useEffect, useMemo, useState } from 'react';
import { Badge, DatePicker, ErrorState, LoadingState, Select, Table, Tabs } from '../../components/ui';
import { fetchAccounts, fetchBalanceSheet, fetchDepartments, fetchLedger, fetchProfitAndLoss, fetchTrialBalance } from '../../services/financeService';
import type { Department, FinAccount, FinAmountRow, FinBalanceSheet, FinGeneralLedger, FinProfitAndLoss, FinTrialBalance } from '@nexus/shared';
import { errorMessage } from './helpers';
import { naira, nairaOrBlank, todayIso } from './money';
import './finance.css';

type Tab = 'tb' | 'pnl' | 'bs' | 'gl';
type Report =
  | { kind: 'tb'; data: FinTrialBalance }
  | { kind: 'pnl'; data: FinProfitAndLoss }
  | { kind: 'bs'; data: FinBalanceSheet }
  | { kind: 'gl'; data: FinGeneralLedger };

function Check({ ok, text }: { ok: boolean; text: string }) {
  return <Badge tone={ok ? 'success' : 'danger'}>{ok ? `✓ ${text}` : `✗ ${text}: does not hold`}</Badge>;
}

function AmountTable({ title, rows, total, name }: { title: string; rows: FinAmountRow[]; total: number; name: string }) {
  return (
    <Table
      title={`${title} · ${naira(total)}`}
      exportName={name}
      columns={[
        { key: 'code', header: 'Code', render: (r) => <span className="nx-mono-id">{r.code}</span> },
        { key: 'name', header: 'Account', render: (r) => r.name },
        { key: 'amount', header: 'Amount', render: (r) => <span className="nx-fin__num">{naira(r.amount)}</span> },
      ]}
      rows={rows}
      rowKey={(r) => r.accountId}
    />
  );
}

export function Reports() {
  const today = todayIso();
  const [tab, setTab] = useState<Tab>('pnl');
  const [asOf, setAsOf] = useState(today);
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [departmentId, setDepartmentId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchAccounts()
      .then((a) => {
        setAccounts(a);
        const bank = a.find((x) => x.systemKey === 'bank') ?? a.find((x) => !x.isGroup);
        if (bank) setAccountId((cur) => cur || bank.id);
      })
      .catch(() => setAccounts([]));
    fetchDepartments().then(setDepartments).catch(() => setDepartments([]));
  }, []);

  useEffect(() => {
    setReport(null);
    setError(null);
    const dept = departmentId || undefined;
    const run: Promise<Report> | null =
      tab === 'tb'
        ? fetchTrialBalance(asOf, dept).then((data) => ({ kind: 'tb', data }) as const)
        : tab === 'pnl'
          ? fetchProfitAndLoss(from, to, dept).then((data) => ({ kind: 'pnl', data }) as const)
          : tab === 'bs'
            ? fetchBalanceSheet(asOf, dept).then((data) => ({ kind: 'bs', data }) as const)
            : accountId
              ? fetchLedger(accountId, from, to).then((data) => ({ kind: 'gl', data }) as const)
              : null;
    if (!run) return;
    let live = true;
    run.then((r) => live && setReport(r)).catch((err: unknown) => live && setError(errorMessage(err)));
    return () => {
      live = false;
    };
  }, [tab, asOf, from, to, departmentId, accountId]);

  const deptOptions = useMemo(() => [{ value: '', label: 'All departments' }, ...departments.map((d) => ({ value: d.id, label: d.name }))], [departments]);
  const accountOptions = useMemo(() => accounts.filter((a) => !a.isGroup).map((a) => ({ value: a.id, label: `${a.code} ${a.name}` })), [accounts]);
  const dated = tab === 'tb' || tab === 'bs';

  return (
    <div className="nx-fin">
      <Tabs
        items={[
          { key: 'pnl', label: 'Profit and loss' },
          { key: 'bs', label: 'Balance sheet' },
          { key: 'tb', label: 'Trial balance' },
          { key: 'gl', label: 'General ledger' },
        ]}
        active={tab}
        onChange={(k) => setTab(k as Tab)}
      />
      <div className="nx-fin__row">
        {dated ? (
          <DatePicker id="fin-reports-as-of" label="As of" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
        ) : (
          <>
            <DatePicker id="fin-reports-from" label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
            <DatePicker id="fin-reports-to" label="To" value={to} onChange={(e) => setTo(e.target.value)} />
          </>
        )}
        {tab === 'gl' ? (
          <Select id="fin-reports-account" label="Account" value={accountId} onChange={(e) => setAccountId(e.target.value)} options={accountOptions} />
        ) : (
          <Select id="fin-reports-department" label="Department" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} options={deptOptions} />
        )}
      </div>

      {error && <ErrorState description={error} />}
      {!error && !report && <LoadingState />}

      {report?.kind === 'pnl' && (
        <>
          <div className="nx-fin__headline">
            Net profit <strong className={report.data.netProfit < 0 ? 'nx-fin__neg' : ''}>{naira(report.data.netProfit)}</strong>
            <Check ok={report.data.netProfit === report.data.totalIncome - report.data.totalExpenses} text="Income − expenses = net profit" />
          </div>
          <AmountTable title="Income" rows={report.data.income} total={report.data.totalIncome} name="finance-pnl-income" />
          <AmountTable title="Expenses" rows={report.data.expenses} total={report.data.totalExpenses} name="finance-pnl-expenses" />
        </>
      )}

      {report?.kind === 'bs' && (
        <>
          <div className="nx-fin__headline">
            Assets <strong>{naira(report.data.totalAssets)}</strong> · Liabilities {naira(report.data.totalLiabilities)} · Equity {naira(report.data.totalEquity)}
            <Check ok={report.data.balanced} text="Assets = liabilities + equity" />
          </div>
          <AmountTable title="Assets" rows={report.data.assets} total={report.data.totalAssets} name="finance-bs-assets" />
          <AmountTable title="Liabilities" rows={report.data.liabilities} total={report.data.totalLiabilities} name="finance-bs-liabilities" />
          <AmountTable
            title="Equity"
            rows={[
              ...report.data.equity,
              { accountId: 'profit', code: '—', name: 'Profit not yet closed into retained earnings', type: 'equity', amount: report.data.profitNotClosed },
            ]}
            total={report.data.totalEquity}
            name="finance-bs-equity"
          />
        </>
      )}

      {report?.kind === 'tb' && (
        <>
          <div className="nx-fin__headline">
            Debits {naira(report.data.totalDebit)} · Credits {naira(report.data.totalCredit)}
            <Check ok={report.data.balanced} text="Debits = credits" />
          </div>
          <Table
            exportName="finance-trial-balance"
            columns={[
              { key: 'code', header: 'Code', render: (r) => <span className="nx-mono-id">{r.code}</span> },
              { key: 'name', header: 'Account', render: (r) => r.name },
              { key: 'debit', header: 'Debit', render: (r) => <span className="nx-fin__num">{nairaOrBlank(r.debit)}</span> },
              { key: 'credit', header: 'Credit', render: (r) => <span className="nx-fin__num">{nairaOrBlank(r.credit)}</span> },
            ]}
            rows={report.data.rows}
            rowKey={(r) => r.accountId}
          />
        </>
      )}

      {report?.kind === 'gl' && (
        <>
          <div className="nx-fin__headline">
            Opening {naira(report.data.opening)} · Closing <strong>{naira(report.data.closing)}</strong>
            <Check
              ok={
                report.data.opening +
                  report.data.rows.reduce(
                    (s, r) => s + (report.data.account.type === 'asset' || report.data.account.type === 'expense' ? r.debit - r.credit : r.credit - r.debit),
                    0
                  ) ===
                report.data.closing
              }
              text="Opening + movements = closing"
            />
          </div>
          <Table
            exportName="finance-general-ledger"
            columns={[
              { key: 'date', header: 'Date', render: (r) => r.entryDate },
              { key: 'number', header: 'No.', render: (r) => <span className="nx-mono-id">{r.number}</span> },
              { key: 'memo', header: 'Memo', render: (r) => r.memo || '—' },
              { key: 'debit', header: 'Debit', render: (r) => <span className="nx-fin__num">{nairaOrBlank(r.debit)}</span> },
              { key: 'credit', header: 'Credit', render: (r) => <span className="nx-fin__num">{nairaOrBlank(r.credit)}</span> },
              { key: 'balance', header: 'Balance', render: (r) => <span className="nx-fin__num">{naira(r.balance)}</span> },
            ]}
            rows={report.data.rows}
            rowKey={(r) => `${r.entryId}-${r.balance}-${r.debit}-${r.credit}`}
          />
        </>
      )}
    </div>
  );
}
