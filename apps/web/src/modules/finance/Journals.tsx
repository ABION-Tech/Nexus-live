// Session 63 — journals: every entry, newest first; open one to see its
// lines; post a manual journal; reverse a posted one (never edit it).
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, DatePicker, Drawer, ErrorState, Input, LoadingState, Modal, Select, Table, useToast } from '../../components/ui';
import { fetchAccounts, fetchDepartments, fetchJournal, fetchJournals, postJournal, reverseJournal } from '../../services/financeService';
import type { Department, FinAccount, FinJournalEntry } from '@nexus/shared';
import { BLANK_LINE, draftCheck, errorMessage, type DraftLine } from './helpers';
import { naira, nairaOrBlank, parseNaira, todayIso } from './money';
import './finance.css';

const SOURCE_LABEL: Record<string, string> = { manual: 'Manual', adjustment: 'Adjustment', reversal: 'Reversal' };

export function Journals() {
  const { show } = useToast();
  const [entries, setEntries] = useState<FinJournalEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<FinJournalEntry | null>(null);
  const [composing, setComposing] = useState(false);
  const [date, setDate] = useState(todayIso());
  const [memo, setMemo] = useState('');
  const [kind, setKind] = useState<'manual' | 'adjustment'>('manual');
  const [lines, setLines] = useState<DraftLine[]>([{ ...BLANK_LINE }, { ...BLANK_LINE }]);
  const [busy, setBusy] = useState(false);

  function load() {
    setError(null);
    fetchJournals({ from: from || undefined, to: to || undefined, limit: 300 })
      .then((r) => {
        setEntries(r.entries);
        setTotal(r.total);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }
  useEffect(load, [from, to]);
  useEffect(() => {
    fetchAccounts().then(setAccounts).catch(() => setAccounts([]));
    fetchDepartments().then(setDepartments).catch(() => setDepartments([]));
  }, []);

  const leafOptions = useMemo(
    () => [{ value: '', label: 'Choose an account' }, ...accounts.filter((a) => !a.isGroup && a.active).map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))],
    [accounts]
  );
  const deptOptions = useMemo(() => [{ value: '', label: 'No department' }, ...departments.filter((d) => d.active).map((d) => ({ value: d.id, label: d.name }))], [departments]);
  const check = draftCheck(lines);

  async function openEntry(e: FinJournalEntry) {
    try {
      setOpen(await fetchJournal(e.id));
    } catch (err) {
      show(errorMessage(err), 'danger');
    }
  }

  function setLine(i: number, patch: Partial<DraftLine>) {
    setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  async function submit() {
    if (check.problem) return;
    setBusy(true);
    try {
      const entry = await postJournal({
        entryDate: date,
        memo,
        kind,
        lines: lines
          .filter((l) => l.accountId)
          .map((l) => ({
            accountId: l.accountId,
            debit: parseNaira(l.debit) ?? 0,
            credit: parseNaira(l.credit) ?? 0,
            departmentId: l.departmentId || undefined,
            memo: l.memo || undefined,
          })),
      });
      show(`${entry.number} posted.`, 'success');
      setComposing(false);
      setMemo('');
      setLines([{ ...BLANK_LINE }, { ...BLANK_LINE }]);
      load();
    } catch (err) {
      show(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function reverse(entry: FinJournalEntry) {
    setBusy(true);
    try {
      const r = await reverseJournal(entry.id, { entryDate: todayIso() });
      show(`${entry.number} reversed by ${r.number}.`, 'success');
      setOpen(null);
      load();
    } catch (err) {
      show(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorState description={error} onRetry={load} />;
  if (!entries) return <LoadingState />;

  return (
    <div className="nx-fin">
      <Table
        title={`Journals · ${total}`}
        exportName="finance-journals"
        toolbar={
          <>
            <DatePicker value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
            <DatePicker value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
            <Button size="sm" onClick={() => setComposing(true)} disabled={accounts.length === 0}>
              New journal
            </Button>
          </>
        }
        columns={[
          { key: 'number', header: 'No.', render: (e) => <span className="nx-mono-id">{e.number}</span> },
          { key: 'date', header: 'Date', render: (e) => e.entryDate },
          { key: 'memo', header: 'Memo', render: (e) => e.memo || '—' },
          { key: 'source', header: 'Source', render: (e) => SOURCE_LABEL[e.sourceKind] ?? e.sourceKind },
          { key: 'total', header: 'Amount', render: (e) => <span className="nx-fin__num">{naira(e.total)}</span> },
          { key: 'by', header: 'By', render: (e) => e.createdByName ?? '—' },
          { key: 'state', header: 'State', render: (e) => (e.reversedById ? <Badge tone="warning">Reversed</Badge> : <Badge tone="success">Posted</Badge>) },
        ]}
        rows={entries}
        rowKey={(e) => e.id}
        onRowClick={openEntry}
      />

      <Drawer open={Boolean(open)} onClose={() => setOpen(null)} title={open ? `${open.number} · ${open.entryDate}` : ''}>
        {open && (
          <div className="nx-fin__form">
            {open.memo && <p>{open.memo}</p>}
            <table className="nx-fin__lines">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="nx-fin__num">Debit</th>
                  <th className="nx-fin__num">Credit</th>
                </tr>
              </thead>
              <tbody>
                {open.lines?.map((l) => (
                  <tr key={l.lineNo}>
                    <td>
                      <span className="nx-mono-id">{l.accountCode}</span> {l.accountName}
                      {l.memo && <div className="nx-fin__hint">{l.memo}</div>}
                    </td>
                    <td className="nx-fin__num">{nairaOrBlank(l.debit)}</td>
                    <td className="nx-fin__num">{nairaOrBlank(l.credit)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="nx-fin__num">{naira(open.total)}</td>
                  <td className="nx-fin__num">{naira(open.total)}</td>
                </tr>
              </tfoot>
            </table>
            <p className="nx-fin__hint">
              {SOURCE_LABEL[open.sourceKind] ?? open.sourceKind} entry by {open.createdByName ?? 'someone'}. Posted entries are never edited; reversing posts an equal and opposite entry dated today.
            </p>
            {!open.reversedById && !open.reversesId && (
              <div className="nx-fin__actions">
                <Button variant="danger" onClick={() => reverse(open)} disabled={busy}>
                  Reverse this entry
                </Button>
              </div>
            )}
          </div>
        )}
      </Drawer>

      <Modal open={composing} onClose={() => setComposing(false)} title="New journal">
        <div className="nx-fin__form">
          <div className="nx-fin__row">
            <DatePicker id="fin-journals-date" label="Date" value={date} onChange={(e) => setDate(e.target.value)} />
            <Select
              id="fin-journals-kind"
              label="Kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as 'manual' | 'adjustment')}
              options={[
                { value: 'manual', label: 'Manual' },
                { value: 'adjustment', label: 'Adjustment (allowed into a closed month)' },
              ]}
            />
          </div>
          <Input id="fin-journals-memo" label="Memo" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Opening balances" maxLength={500} />
          {lines.map((l, i) => (
            <div key={i} className="nx-fin__line">
              <Select aria-label={`Line ${i + 1} account`} value={l.accountId} onChange={(e) => setLine(i, { accountId: e.target.value })} options={leafOptions} />
              <Input aria-label={`Line ${i + 1} debit`} placeholder="Debit ₦" inputMode="decimal" value={l.debit} onChange={(e) => setLine(i, { debit: e.target.value })} />
              <Input aria-label={`Line ${i + 1} credit`} placeholder="Credit ₦" inputMode="decimal" value={l.credit} onChange={(e) => setLine(i, { credit: e.target.value })} />
              <Select aria-label={`Line ${i + 1} department`} value={l.departmentId} onChange={(e) => setLine(i, { departmentId: e.target.value })} options={deptOptions} />
              <Button variant="ghost" size="sm" aria-label={`Remove line ${i + 1}`} disabled={lines.length <= 2} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                ✕
              </Button>
            </div>
          ))}
          <div className="nx-fin__row">
            <Button variant="secondary" size="sm" onClick={() => setLines([...lines, { ...BLANK_LINE }])}>
              Add line
            </Button>
            <span className="nx-fin__totals">
              Debits {naira(check.debit)} · Credits {naira(check.credit)}
            </span>
          </div>
          {check.problem && <p className="nx-fin__problem">{check.problem}</p>}
          <div className="nx-fin__actions">
            <Button variant="secondary" onClick={() => setComposing(false)}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={busy || Boolean(check.problem)}>
              {busy ? 'Posting…' : 'Post'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
