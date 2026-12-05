// Session 64 — bulk upload of tasks from a CSV file.
// Session 65 — the same dialog serves Marketing, Partnerships, Org Database
// and State Network: pass `kind`. With no `kind` it is the Tasks upload, as
// before.
//
// Three steps, all in one dialog:
//   1. Pick a file (or paste rows). The API reads and checks it straight
//      away; nothing is saved.
//   2. See what would happen: how many are ready, already there, or need
//      fixing, with the reason for each problem row. Import, or fix and
//      choose the file again. Problem rows can be downloaded as a CSV,
//      with a Problem column, fixed and uploaded again.
//   3. Done: how many were added.
import { useRef, useState } from 'react';
import { Button } from '../../components/ui';
import { ApiError } from '../../services/apiClient';
import {
  MAX_UPLOAD_CHARS,
  MAX_UPLOAD_ROWS,
  IMPORT_TARGETS,
  TASK_TEMPLATE_CSV,
  downloadTextFile,
  importKindCsv,
  importTasksCsv,
  type ImportTarget,
  type TaskImportReport,
} from '../../services/bulkImportService';

type Step =
  | { kind: 'pick' }
  | { kind: 'busy'; label: string }
  | { kind: 'preview'; csv: string; report: TaskImportReport }
  | { kind: 'done'; report: TaskImportReport };

const OUTCOME_LABEL = { new: 'Ready', duplicate: 'Already there', error: 'Needs fixing' } as const;

const TASKS_INFO = { one: 'task', many: 'tasks', rowHeading: 'Task', templateFile: 'Tasks template.csv', fixFile: 'Tasks to fix.csv' } as const;

export function BulkImport({ kind = 'tasks', onDone, onClose }: { kind?: ImportTarget; onDone: () => void; onClose: () => void }) {
  const info = kind === 'tasks' ? TASKS_INFO : IMPORT_TARGETS[kind];
  // Tasks keeps its own call; the other screens share one.
  const send = (csv: string, commit: boolean) => (kind === 'tasks' ? importTasksCsv(csv, commit) : importKindCsv(kind, csv, commit));

  const [step, setStep] = useState<Step>({ kind: 'pick' });
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  async function check(csv: string) {
    setError(null);
    if (csv.length > MAX_UPLOAD_CHARS) {
      setError(`That file is too big. Split it into files of up to ${MAX_UPLOAD_ROWS} rows.`);
      return;
    }
    setStep({ kind: 'busy', label: 'Checking your file…' });
    try {
      const report = await send(csv, false);
      if (report.fileError) {
        setError(report.fileError);
        setStep({ kind: 'pick' });
        return;
      }
      setStep({ kind: 'preview', csv, report });
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong.');
      setStep({ kind: 'pick' });
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    await check(await file.text());
    if (fileRef.current) fileRef.current.value = '';
  }

  async function commit(csv: string) {
    setError(null);
    setStep({ kind: 'busy', label: 'Importing…' });
    try {
      const report = await send(csv, true);
      setStep({ kind: 'done', report });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong. Nothing was imported.');
      setStep({ kind: 'pick' });
    }
  }

  if (step.kind === 'busy') {
    return <div className="nx-bulk"><p className="nx-bulk__busy" role="status">{step.label}</p></div>;
  }

  if (step.kind === 'done') {
    const r = step.report;
    return (
      <div className="nx-bulk">
        <p className="nx-bulk__big">
          Imported {r.createdIds.length} {r.createdIds.length === 1 ? info.one : info.many}.
        </p>
        {r.errorCount + r.duplicateCount > 0 && (
          <p className="nx-cell-dim">
            {r.errorCount + r.duplicateCount} row{r.errorCount + r.duplicateCount === 1 ? ' was' : 's were'} skipped
            ({r.errorCount} with problems, {r.duplicateCount} already there).
          </p>
        )}
        <div className="nx-bulk__actions">
          {r.failedCsv && (
            <Button variant="secondary" onClick={() => downloadTextFile(info.fixFile, r.failedCsv!)}>
              Download skipped rows
            </Button>
          )}
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    );
  }

  if (step.kind === 'preview') {
    const r = step.report;
    const shown = r.rows.filter((x) => x.outcome !== 'new');
    return (
      <div className="nx-bulk">
        <div className="nx-bulk__counts" role="status">
          <span className="nx-bulk__count nx-bulk__count--ok"><strong>{r.newCount}</strong> ready</span>
          <span className="nx-bulk__count"><strong>{r.duplicateCount}</strong> already there</span>
          <span className={`nx-bulk__count ${r.errorCount ? 'nx-bulk__count--bad' : ''}`}><strong>{r.errorCount}</strong> need fixing</span>
        </div>
        {r.ignoredHeadings.length > 0 && (
          <p className="nx-cell-dim">Columns not used: {r.ignoredHeadings.join(', ')}.</p>
        )}
        {shown.length > 0 && (
          <div className="nx-bulk__list" tabIndex={0} aria-label="Rows that will be skipped">
            <table className="nx-table">
              <thead><tr><th>Line</th><th>{info.rowHeading}</th><th>What</th></tr></thead>
              <tbody>
                {shown.map((x) => (
                  <tr key={x.line}>
                    <td>{x.line}</td>
                    <td>{x.title || <span className="nx-cell-dim">({kind === 'tasks' ? 'no title' : 'blank'})</span>}</td>
                    <td>
                      <span className={`nx-bulk__tag nx-bulk__tag--${x.outcome}`}>{OUTCOME_LABEL[x.outcome]}</span>{' '}
                      {x.reasons.join('; ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {r.newCount === 0 && <p className="nx-cell-dim">Nothing new to import from this file.</p>}
        {error && <p className="nx-bulk__error" role="alert">{error}</p>}
        <div className="nx-bulk__actions">
          {r.failedCsv && (
            <Button variant="ghost" onClick={() => downloadTextFile(info.fixFile, r.failedCsv!)}>
              Download rows to fix
            </Button>
          )}
          <Button variant="secondary" onClick={() => setStep({ kind: 'pick' })}>Choose another file</Button>
          <Button disabled={r.newCount === 0} onClick={() => commit(step.csv)}>
            Import {r.newCount} {r.newCount === 1 ? info.one : info.many}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="nx-bulk">
      {kind === 'tasks' ? (
        <>
          <p>
            Upload a CSV file (Excel or Google Sheets: File → Download → CSV). The first row is the headings, one task per row.
            Up to {MAX_UPLOAD_ROWS} tasks at a time. You'll see what will happen before anything is saved.
          </p>
          <p className="nx-cell-dim">
            Only <strong>Title</strong> is needed. Optional: ID, Description, Status, Priority, Assignee (email or full name), Support,
            Supervisor, Start date, Deadline (2026-12-31 or 31/12/2026), Department, Business, Time needed (minutes), Repeats, Checklist
            (items separated by ;). Uploading the same IDs again never makes duplicates.
          </p>
        </>
      ) : (
        <>
          <p>
            Upload a CSV file (Excel or Google Sheets: File → Download → CSV). The first row is the headings, {IMPORT_TARGETS[kind].perRow}.
            Up to {MAX_UPLOAD_ROWS} rows at a time. You'll see what will happen before anything is saved.
          </p>
          <p className="nx-cell-dim">
            Only <strong>{IMPORT_TARGETS[kind].required}</strong> is needed. Optional: {IMPORT_TARGETS[kind].optional}. {IMPORT_TARGETS[kind].repeatNote}
          </p>
        </>
      )}
      {error && <p className="nx-bulk__error" role="alert">{error}</p>}
      <div className="nx-bulk__actions nx-bulk__actions--start">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          className="nx-bulk__file"
          onChange={(e) => void onFile(e.target.files?.[0])}
          aria-label="Choose a CSV file"
        />
        <Button variant="ghost" onClick={() => downloadTextFile(info.templateFile, kind === 'tasks' ? TASK_TEMPLATE_CSV : IMPORT_TARGETS[kind].templateCsv)}>
          Download template
        </Button>
      </div>
      <details className="nx-bulk__paste">
        <summary>Or paste rows</summary>
        <textarea
          className="nx-input"
          rows={6}
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          placeholder={kind === 'tasks' ? 'Title,Deadline,Assignee\nSend the redline,2026-12-10,ada@example.com' : IMPORT_TARGETS[kind].pasteExample}
        />
        <Button variant="secondary" disabled={!pasted.trim()} onClick={() => void check(pasted)}>Check rows</Button>
      </details>
    </div>
  );
}
