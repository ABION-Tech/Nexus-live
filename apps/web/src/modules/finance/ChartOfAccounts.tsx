// Session 63 — the chart of accounts as a tree, by type, with balances.
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Checkbox, ErrorState, Input, LoadingState, Modal, Select, Table, useToast } from '../../components/ui';
import { createAccount, fetchAccounts, updateAccount } from '../../services/financeService';
import { FIN_ACCOUNT_TYPES, type FinAccount, type FinAccountType } from '@nexus/shared';
import { errorMessage, treeOrder } from './helpers';
import { naira, TYPE_LABEL } from './money';
import './finance.css';

interface FormState {
  id?: string;
  code: string;
  name: string;
  type: FinAccountType;
  parentId: string;
  isGroup: boolean;
  active: boolean;
}

const EMPTY: FormState = { code: '', name: '', type: 'expense', parentId: '', isGroup: false, active: true };

export function ChartOfAccounts() {
  const { show } = useToast();
  const [accounts, setAccounts] = useState<FinAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [showInactive, setShowInactive] = useState(false);

  function load() {
    setError(null);
    fetchAccounts()
      .then(setAccounts)
      .catch((err: unknown) => setError(errorMessage(err)));
  }
  useEffect(load, []);

  const rows = useMemo(() => treeOrder((accounts ?? []).filter((a) => showInactive || a.active)), [accounts, showInactive]);
  const groups = useMemo(() => (accounts ?? []).filter((a) => a.isGroup && form && a.type === form.type && a.id !== form.id), [accounts, form]);

  async function save() {
    if (!form) return;
    setSaving(true);
    try {
      if (form.id) {
        await updateAccount(form.id, { code: form.code, name: form.name, parentId: form.parentId || null, active: form.active });
        show('Account saved.', 'success');
      } else {
        await createAccount({ code: form.code, name: form.name, type: form.type, parentId: form.parentId || undefined, isGroup: form.isGroup });
        show('Account added.', 'success');
      }
      setForm(null);
      load();
    } catch (err) {
      show(errorMessage(err), 'danger');
    } finally {
      setSaving(false);
    }
  }

  if (error) return <ErrorState description={error} onRetry={load} />;
  if (!accounts) return <LoadingState />;

  return (
    <div className="nx-fin">
      <Table
        title="Chart of accounts"
        exportName="finance-chart-of-accounts"
        toolbar={
          <>
            <Checkbox label="Show switched off" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            <Button size="sm" onClick={() => setForm({ ...EMPTY })}>
              Add account
            </Button>
          </>
        }
        columns={[
          { key: 'code', header: 'Code', render: (a) => <span className="nx-mono-id">{a.code}</span> },
          {
            key: 'name',
            header: 'Account',
            render: (a) => (
              <span className={a.isGroup ? 'nx-fin__group' : ''} style={{ paddingLeft: a.depth * 16 }}>
                {a.name} {!a.active && <Badge>Off</Badge>}
              </span>
            ),
          },
          { key: 'type', header: 'Type', render: (a) => TYPE_LABEL[a.type] },
          { key: 'balance', header: 'Balance', render: (a) => <span className={`nx-fin__num ${a.isGroup ? 'nx-fin__group' : ''}`}>{naira(a.balance ?? 0)}</span> },
        ]}
        rows={rows}
        rowKey={(a) => a.id}
        onRowClick={(a) => setForm({ id: a.id, code: a.code, name: a.name, type: a.type, parentId: a.parentId ?? '', isGroup: a.isGroup, active: a.active })}
      />

      <Modal open={Boolean(form)} onClose={() => setForm(null)} title={form?.id ? 'Edit account' : 'Add account'}>
        {form && (
          <div className="nx-fin__form">
            <Input id="fin-chartofaccounts-code" label="Code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="6150" />
            <Input id="fin-chartofaccounts-name" label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Generator fuel" />
            <Select
              id="fin-chartofaccounts-type"
              label="Type"
              value={form.type}
              disabled={Boolean(form.id)}
              onChange={(e) => setForm({ ...form, type: e.target.value as FinAccountType, parentId: '' })}
              options={FIN_ACCOUNT_TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t]! }))}
            />
            <Select
              id="fin-chartofaccounts-under"
              label="Under"
              value={form.parentId}
              onChange={(e) => setForm({ ...form, parentId: e.target.value })}
              options={[{ value: '', label: 'Top level' }, ...groups.map((g) => ({ value: g.id, label: `${g.code} ${g.name}` }))]}
            />
            {!form.id && <Checkbox label="Group (only adds up the accounts under it)" checked={form.isGroup} onChange={(e) => setForm({ ...form, isGroup: e.target.checked })} />}
            {form.id && <Checkbox label="In use" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />}
            <div className="nx-fin__actions">
              <Button variant="secondary" onClick={() => setForm(null)}>
                Cancel
              </Button>
              <Button onClick={save} disabled={saving || !form.code || !form.name}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
