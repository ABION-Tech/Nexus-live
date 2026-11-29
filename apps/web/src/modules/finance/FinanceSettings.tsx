// Session 63 — finance settings: financial year, tax rates (the
// company's own figures) and month-by-month periods.
import { useEffect, useState } from 'react';
import { Badge, Button, Card, DatePicker, ErrorState, Input, LoadingState, Select, Table, useToast } from '../../components/ui';
import { fetchFinanceSettings, fetchPeriods, setPeriodStatus, updateFinanceSettings } from '../../services/financeService';
import type { FinPeriod, FinPeriodStatus, FinSettings } from '@nexus/shared';
import { errorMessage, percentToBp } from './helpers';
import { todayIso } from './money';
import './finance.css';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const STATUS_TONE: Record<FinPeriodStatus, 'success' | 'warning' | 'danger'> = { open: 'success', closed: 'warning', locked: 'danger' };
const STATUS_HELP: Record<FinPeriodStatus, string> = {
  open: 'Takes any entry',
  closed: 'Takes adjustments only',
  locked: 'Takes nothing',
};

const bpToPercent = (bp?: number) => (bp === undefined ? '' : String(bp / 100));

export function FinanceSettings() {
  const { show } = useToast();
  const [settings, setSettings] = useState<FinSettings | null>(null);
  const [periods, setPeriods] = useState<FinPeriod[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [vat, setVat] = useState('');
  const [wht, setWht] = useState('');
  const [fyMonth, setFyMonth] = useState('1');
  const [month, setMonth] = useState(`${todayIso().slice(0, 7)}-01`);
  const [busy, setBusy] = useState(false);

  function load() {
    setError(null);
    Promise.all([fetchFinanceSettings(), fetchPeriods()])
      .then(([s, p]) => {
        setSettings(s);
        setPeriods(p);
        setVat(bpToPercent(s.vatRateBp));
        setWht(bpToPercent(s.whtRateBp));
        setFyMonth(String(s.fiscalYearStartMonth));
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }
  useEffect(load, []);

  async function saveSettings() {
    const vatRateBp = percentToBp(vat);
    const whtRateBp = percentToBp(wht);
    if (vatRateBp === undefined || whtRateBp === undefined) {
      show('Rates must be a percentage like 7.5, or blank.', 'danger');
      return;
    }
    setBusy(true);
    try {
      setSettings(await updateFinanceSettings({ fiscalYearStartMonth: Number(fyMonth), vatRateBp, whtRateBp }));
      show('Settings saved.', 'success');
    } catch (err) {
      show(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(monthStart: string, status: FinPeriodStatus) {
    setBusy(true);
    try {
      await setPeriodStatus(monthStart, status);
      show(`${monthStart.slice(0, 7)} is now ${status}.`, 'success');
      load();
    } catch (err) {
      show(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorState description={error} onRetry={load} />;
  if (!settings) return <LoadingState />;

  return (
    <div className="nx-fin">
      <Card className="nx-fin__form">
        <h3 className="nx-fin__title">Books</h3>
        <div className="nx-fin__row">
          <Select id="fin-financesettings-financial-year-starts-in" label="Financial year starts in" value={fyMonth} onChange={(e) => setFyMonth(e.target.value)} options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} />
          <Input id="fin-financesettings-vat-rate" label="VAT rate (%)" value={vat} onChange={(e) => setVat(e.target.value)} inputMode="decimal" placeholder="blank = not set" />
          <Input id="fin-financesettings-withholding-tax-rate" label="Withholding tax rate (%)" value={wht} onChange={(e) => setWht(e.target.value)} inputMode="decimal" placeholder="blank = not set" />
        </div>
        <p className="nx-fin__hint">Currency: {settings.baseCurrency}. Rates are your own figures; confirm them with your accountant. They are used from Phase 2, when bills and payments post automatically.</p>
        <div className="nx-fin__actions">
          <Button onClick={saveSettings} disabled={busy}>
            Save
          </Button>
        </div>
      </Card>

      <Table
        title="Periods"
        exportName="finance-periods"
        toolbar={
          <>
            <DatePicker aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value ? `${e.target.value.slice(0, 7)}-01` : month)} />
            <Button size="sm" variant="secondary" onClick={() => setStatus(month, 'closed')} disabled={busy}>
              Close month
            </Button>
          </>
        }
        columns={[
          { key: 'month', header: 'Month', render: (p) => `${MONTHS[Number(p.monthStart.slice(5, 7)) - 1]} ${p.monthStart.slice(0, 4)}` },
          { key: 'status', header: 'Status', render: (p) => <Badge tone={STATUS_TONE[p.status]}>{p.status}</Badge> },
          { key: 'help', header: 'Means', render: (p) => STATUS_HELP[p.status] },
          {
            key: 'change',
            header: 'Change to',
            render: (p) => (
              <Select
                aria-label={`Status of ${p.monthStart}`}
                value={p.status}
                disabled={busy}
                onChange={(e) => setStatus(p.monthStart, e.target.value as FinPeriodStatus)}
                options={(['open', 'closed', 'locked'] as FinPeriodStatus[]).map((s) => ({ value: s, label: s }))}
              />
            ),
          },
        ]}
        rows={periods}
        rowKey={(p) => p.monthStart}
      />
      {periods.length === 0 && <p className="nx-fin__hint">A month appears here, open, when its first entry is posted.</p>}
    </div>
  );
}
