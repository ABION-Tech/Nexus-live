// Session 64 — bulk upload of tasks from a CSV. The database side of
// bulkImport.ts.
//
// One request either previews (nothing saved) or commits. Both run the
// same checks, so what the preview promises is what the import does.
// Everything runs in withOrgContext, so row-level security keeps it to
// the one company, and member lookups only ever see that company's people.
//
// Safe to run again:
//  - a row with an ID is stored with external_ref "csv:<ID>"; uploading
//    the same ID again is reported as already there and skipped;
//  - a row without an ID that has the same title as an open task in the
//    company is reported as a duplicate and skipped.
// The valid rows are saved in one transaction: they all go in, or (on a
// database error) none do. Rows with problems are skipped and handed back
// as a CSV the person can fix and upload again.
import { withOrgContext } from '../db.js';
import { logActivityCreated } from './activityLogService.js';
import { parseTaskCsv, toCsv, type ParsedTask, type Person } from './bulkImport.js';

export type ImportRowOutcome = 'new' | 'duplicate' | 'error';

export interface ImportRowReport {
  line: number;
  title: string;
  outcome: ImportRowOutcome;
  /** Why it was skipped (or the problems with the row). */
  reasons: string[];
}

export interface TaskImportReport {
  committed: boolean;
  fileError?: string;
  total: number;
  /** Rows that are (or, in a preview, would be) created. */
  newCount: number;
  duplicateCount: number;
  errorCount: number;
  /** Created ids, only after a commit. */
  createdIds: string[];
  rows: ImportRowReport[];
  /** Column headings in the file that weren't recognised (shown as a hint). */
  ignoredHeadings: string[];
  /** Rows that were skipped, as CSV with a Problem column, ready to fix and re-upload. */
  failedCsv?: string;
}

const REF_PREFIX = 'csv:';

export async function importTasksFromCsv(userId: string, orgId: string, csv: string, commit: boolean): Promise<TaskImportReport> {
  return withOrgContext(orgId, async (c) => {
    const peopleRes = await c.query<{ id: string; name: string; email: string }>(
      `select u.id, u.name, u.email
         from users u
         join org_memberships m on m.user_id = u.id and m.org_id = $1`,
      [orgId]
    );
    const people: Person[] = peopleRes.rows;

    const parsed = parseTaskCsv(csv, people);
    if (parsed.fileError) {
      return { committed: false, fileError: parsed.fileError, total: 0, newCount: 0, duplicateCount: 0, errorCount: 0, createdIds: [], rows: [], ignoredHeadings: parsed.ignoredHeadings };
    }

    // What's already in the company (open tasks only for titles).
    const refs = parsed.rows.map((r) => r.parsed?.externalRef).filter((x): x is string => Boolean(x)).map((x) => REF_PREFIX + x);
    const existingRefs = new Set<string>();
    if (refs.length) {
      const { rows } = await c.query<{ external_ref: string }>(`select external_ref from tasks where org_id = $1 and external_ref = any($2::text[])`, [orgId, refs]);
      rows.forEach((r) => existingRefs.add(r.external_ref.toLowerCase()));
    }
    const titles = parsed.rows.map((r) => r.parsed?.title.toLowerCase()).filter((x): x is string => Boolean(x));
    const existingTitles = new Set<string>();
    if (titles.length) {
      const { rows } = await c.query<{ t: string }>(
        `select lower(btrim(title)) as t from tasks where org_id = $1 and archived_at is null and lower(btrim(title)) = any($2::text[])`,
        [orgId, titles]
      );
      rows.forEach((r) => existingTitles.add(r.t));
    }

    const report: ImportRowReport[] = [];
    const toCreate: { line: number; task: ParsedTask }[] = [];
    for (const r of parsed.rows) {
      if (r.outcome === 'error' || !r.parsed) {
        report.push({ line: r.line, title: r.title, outcome: 'error', reasons: r.errors });
        continue;
      }
      const t = r.parsed;
      if (t.externalRef && existingRefs.has((REF_PREFIX + t.externalRef).toLowerCase())) {
        report.push({ line: r.line, title: t.title, outcome: 'duplicate', reasons: [`ID "${t.externalRef}" was already uploaded`] });
      } else if (existingTitles.has(t.title.toLowerCase())) {
        report.push({ line: r.line, title: t.title, outcome: 'duplicate', reasons: ['An open task with this title is already in the company'] });
      } else {
        report.push({ line: r.line, title: t.title, outcome: 'new', reasons: [] });
        toCreate.push({ line: r.line, task: t });
      }
    }

    const createdIds: string[] = [];
    if (commit) {
      for (const { task: t } of toCreate) {
        const { rows } = await c.query<{ id: string }>(
          `insert into tasks (org_id, title, description, status, priority, start_date, deadline,
                              assigned_to_user_id, support_user_id, supervisor_user_id,
                              business, department, recurrence, estimate_minutes, external_ref)
           values ($1, $2, $3, coalesce($4, 'not_started'), coalesce($5, 'medium'), $6::date, $7::timestamptz,
                   $8, $9, $10, $11, $12, $13, $14, $15)
           returning id`,
          [
            orgId, t.title, t.description ?? null, t.status ?? null, t.priority ?? null, t.startDate ?? null, t.deadline ?? null,
            t.assignedToUserId ?? null, t.supportUserId ?? null, t.supervisorUserId ?? null,
            t.business ?? null, t.department ?? null, t.recurrence ?? null, t.estimateMinutes ?? null,
            t.externalRef ? REF_PREFIX + t.externalRef : null,
          ]
        );
        const id = rows[0]!.id;
        createdIds.push(id);
        await logActivityCreated(c, { orgId, actorUserId: userId, resourceType: 'tasks', resourceId: id });
        let pos = 0;
        for (const text of t.checklist) {
          await c.query(`insert into task_checklists (org_id, task_id, item_text, is_done, position) values ($1, $2, $3, false, $4)`, [orgId, id, text, pos++]);
        }
      }
    }

    const skipped = report.filter((r) => r.outcome !== 'new');
    let failedCsv: string | undefined;
    if (skipped.length) {
      const byLine = new Map(parsed.rows.map((r) => [r.line, r]));
      failedCsv = toCsv([
        [...parsed.headings, 'Problem'],
        ...skipped.map((s) => [...(byLine.get(s.line)?.raw ?? []), s.reasons.join('; ')]),
      ]);
    }

    return {
      committed: commit,
      total: report.length,
      newCount: toCreate.length,
      duplicateCount: report.filter((r) => r.outcome === 'duplicate').length,
      errorCount: report.filter((r) => r.outcome === 'error').length,
      createdIds,
      rows: report,
      ignoredHeadings: parsed.ignoredHeadings,
      failedCsv,
    };
  });
}
