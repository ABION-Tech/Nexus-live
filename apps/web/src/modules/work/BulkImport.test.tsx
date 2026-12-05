// Session 64 — the bulk upload dialog: paste → preview → import → done.
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TaskImportReport } from '../../services/bulkImportService';

const preview: TaskImportReport = {
  committed: false, total: 3, newCount: 1, duplicateCount: 1, errorCount: 1, createdIds: [],
  ignoredHeadings: ['Mood'],
  rows: [
    { line: 2, title: 'Fine', outcome: 'new', reasons: [] },
    { line: 3, title: 'Old', outcome: 'duplicate', reasons: ['An open task with this title is already in the company'] },
    { line: 4, title: 'Bad', outcome: 'error', reasons: ['Status "maybe" isn\'t one of: not started, in progress, blocked, done'] },
  ],
  failedCsv: 'Title,Problem\r\nBad,x\r\n',
};

const importTasksCsv = vi.fn();
vi.mock('../../services/bulkImportService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../services/bulkImportService');
  return { ...actual, importTasksCsv: (...a: unknown[]) => importTasksCsv(...a) };
});

import { BulkImport } from './BulkImport';

describe('BulkImport', () => {
  beforeEach(() => importTasksCsv.mockReset());
  afterEach(cleanup);

  it('checks first, shows what will happen, and only then imports', async () => {
    importTasksCsv.mockResolvedValueOnce(preview).mockResolvedValueOnce({ ...preview, committed: true, createdIds: ['t1'] });
    const onDone = vi.fn();
    render(<BulkImport onDone={onDone} onClose={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText(/Title,Deadline/), { target: { value: 'Title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check rows' }));

    expect(await screen.findByText('Import 1 task')).toBeTruthy();
    expect(importTasksCsv).toHaveBeenCalledWith('Title', false);
    expect(screen.getByText(/Columns not used: Mood/)).toBeTruthy();
    expect(screen.getByText(/Status "maybe"/)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Import 1 task' }));
    await waitFor(() => expect(screen.getByText('Imported 1 task.')).toBeTruthy());
    expect(importTasksCsv).toHaveBeenLastCalledWith('Title', true);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Download skipped rows' })).toBeTruthy();
  });

  it('shows a file-level problem and stays on the first step', async () => {
    importTasksCsv.mockResolvedValueOnce({ ...preview, fileError: 'No Title column found.', rows: [], total: 0 });
    render(<BulkImport onDone={() => {}} onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/Title,Deadline/), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check rows' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/No Title column/);
    expect(screen.getByRole('button', { name: 'Download template' })).toBeTruthy();
  });

  it("disables Import when there's nothing new", async () => {
    importTasksCsv.mockResolvedValueOnce({ ...preview, newCount: 0, rows: preview.rows.slice(1) });
    render(<BulkImport onDone={() => {}} onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/Title,Deadline/), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check rows' }));
    const btn = (await screen.findByRole('button', { name: 'Import 0 tasks' })) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });
});
