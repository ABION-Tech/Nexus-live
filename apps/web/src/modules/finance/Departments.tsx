// Session 63 — departments with a head. Journal lines can carry one now;
// Phase 2 routes requisition approvals to the head.
import { useEffect, useState } from 'react';
import { Badge, Button, Checkbox, ErrorState, Input, LoadingState, Modal, Select, Table, useToast } from '../../components/ui';
import { createDepartment, fetchDepartments, updateDepartment } from '../../services/financeService';
import { fetchPeople } from '../../services/peopleService';
import type { Department, Person } from '@nexus/shared';
import { errorMessage } from './helpers';
import './finance.css';

interface FormState {
  id?: string;
  name: string;
  headUserId: string;
  active: boolean;
}

export function Departments() {
  const { show } = useToast();
  const [departments, setDepartments] = useState<Department[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);

  function load() {
    setError(null);
    fetchDepartments()
      .then(setDepartments)
      .catch((err: unknown) => setError(errorMessage(err)));
  }
  useEffect(load, []);
  useEffect(() => {
    fetchPeople().then(setPeople).catch(() => setPeople([]));
  }, []);

  async function save() {
    if (!form) return;
    setSaving(true);
    try {
      if (form.id) await updateDepartment(form.id, { name: form.name, headUserId: form.headUserId || null, active: form.active });
      else await createDepartment({ name: form.name, headUserId: form.headUserId || undefined });
      show('Department saved.', 'success');
      setForm(null);
      load();
    } catch (err) {
      show(errorMessage(err), 'danger');
    } finally {
      setSaving(false);
    }
  }

  if (error) return <ErrorState description={error} onRetry={load} />;
  if (!departments) return <LoadingState />;

  return (
    <div className="nx-fin">
      <Table
        title={`Departments · ${departments.length}`}
        exportName="finance-departments"
        toolbar={
          <Button size="sm" onClick={() => setForm({ name: '', headUserId: '', active: true })}>
            Add department
          </Button>
        }
        columns={[
          { key: 'name', header: 'Department', render: (d) => <span className="nx-cell-strong">{d.name}</span> },
          { key: 'head', header: 'Head', render: (d) => d.headName ?? <span className="nx-fin__hint">No head yet</span> },
          { key: 'state', header: 'State', render: (d) => (d.active ? <Badge tone="success">Active</Badge> : <Badge>Off</Badge>) },
        ]}
        rows={departments}
        rowKey={(d) => d.id}
        onRowClick={(d) => setForm({ id: d.id, name: d.name, headUserId: d.headUserId ?? '', active: d.active })}
      />
      {departments.length === 0 && <p className="nx-fin__hint">Add your departments (Operations, Marketing, Tech …) and who heads each. Requests will be routed to the head.</p>}

      <Modal open={Boolean(form)} onClose={() => setForm(null)} title={form?.id ? 'Edit department' : 'Add department'}>
        {form && (
          <div className="nx-fin__form">
            <Input id="fin-departments-name" label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={80} />
            <Select
              id="fin-departments-head"
              label="Head"
              value={form.headUserId}
              onChange={(e) => setForm({ ...form, headUserId: e.target.value })}
              options={[{ value: '', label: 'No head yet' }, ...people.map((p) => ({ value: p.id, label: p.name }))]}
            />
            {form.id && <Checkbox label="Active" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />}
            <div className="nx-fin__actions">
              <Button variant="secondary" onClick={() => setForm(null)}>
                Cancel
              </Button>
              <Button onClick={save} disabled={saving || !form.name.trim()}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
