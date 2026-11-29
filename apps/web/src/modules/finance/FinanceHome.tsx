// Session 63 — Finance home: what the company has and owes right now.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, EmptyState, ErrorState, LoadingState, Table, useToast } from '../../components/ui';
import { fetchFinanceSummary, fetchJournals, seedChart } from '../../services/financeService';
import { errorMessage } from './helpers';
import type { FinJournalEntry, FinSummary } from '@nexus/shared';
import { naira } from './money';
import './finance.css';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; summary: FinSummary; recent: FinJournalEntry[] };

export function FinanceHome() {
  const navigate = useNavigate();
  const { show } = useToast();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [seeding, setSeeding] = useState(false);

  function load() {
    setState({ status: 'loading' });
    Promise.all([fetchFinanceSummary(), fetchJournals({ limit: 8 })])
      .then(([summary, j]) => setState({ status: 'ready', summary, recent: j.entries }))
      .catch((err: unknown) => setState({ status: 'error', message: errorMessage(err) }));
  }
  useEffect(load, []);

  async function handleSeed() {
    setSeeding(true);
    try {
      const { created } = await seedChart();
      show(`Books set up: ${created} accounts added.`, 'success');
      load();
    } catch (err) {
      show(errorMessage(err), 'danger');
    } finally {
      setSeeding(false);
    }
  }

  if (state.status === 'loading') return <LoadingState />;
  if (state.status === 'error') return <ErrorState description={state.message} onRetry={load} />;
  const { summary, recent } = state;

  if (!summary.chartSeeded) {
    return (
      <EmptyState
        title="Set up this company's books"
        description="This adds a starter chart of accounts: bank, cash, receivables, payables, equity, income and the usual expenses. You can rename, add or switch off accounts afterwards."
        action={
          <Button onClick={handleSeed} disabled={seeding}>
            {seeding ? 'Setting up…' : 'Set up the books'}
          </Button>
        }
      />
    );
  }

  const net = summary.incomeThisMonth - summary.expensesThisMonth;
  const stats: Array<{ label: string; value: number; tone?: 'good' | 'bad'; to: string }> = [
    { label: 'Bank', value: summary.bank, to: '/finance/accounts' },
    { label: 'Cash on hand', value: summary.cash, to: '/finance/accounts' },
    { label: 'Owed to vendors', value: summary.payables, tone: summary.payables > 0 ? 'bad' : undefined, to: '/finance/accounts' },
    { label: 'Owed by customers', value: summary.receivables, to: '/finance/accounts' },
    { label: 'Staff advances out', value: summary.staffAdvances, to: '/finance/accounts' },
    { label: 'Income this month', value: summary.incomeThisMonth, tone: 'good', to: '/finance/reports' },
    { label: 'Spend this month', value: summary.expensesThisMonth, to: '/finance/reports' },
    { label: 'Profit this month', value: net, tone: net < 0 ? 'bad' : 'good', to: '/finance/reports' },
  ];

  return (
    <div className="nx-fin">
      <div className="nx-fin__stats">
        {stats.map((s) => (
          <button key={s.label} type="button" className={`nx-fin__stat ${s.tone ? `nx-fin__stat--${s.tone}` : ''}`} onClick={() => navigate(s.to)}>
            <span className="nx-fin__stat-l">{s.label}</span>
            <span className="nx-fin__stat-n">{naira(s.value)}</span>
          </button>
        ))}
      </div>

      <Table
        title={`Latest entries · ${summary.entriesThisMonth} this month`}
        toolbar={
          <Button size="sm" onClick={() => navigate('/finance/journals')}>
            All journals
          </Button>
        }
        columns={[
          { key: 'number', header: 'No.', render: (e) => <span className="nx-mono-id">{e.number}</span> },
          { key: 'date', header: 'Date', render: (e) => e.entryDate },
          { key: 'memo', header: 'Memo', render: (e) => e.memo || '—' },
          { key: 'total', header: 'Amount', render: (e) => <span className="nx-fin__num">{naira(e.total)}</span> },
        ]}
        rows={recent}
        rowKey={(e) => e.id}
        onRowClick={() => navigate('/finance/journals')}
      />
      {recent.length === 0 && <p className="nx-fin__hint">No entries yet. Post the opening balances as a journal to start.</p>}
    </div>
  );
}
