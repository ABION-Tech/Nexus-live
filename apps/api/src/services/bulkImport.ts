// Session 64 — bulk upload from a CSV file. This file is pure: it reads
// the CSV text, matches the columns by their headings, and checks every
// row. Nothing here touches the database, so each rule can be tested on
// its own. bulkImportService.ts does the database side.
//
// People type spreadsheets by hand, so this is forgiving about:
//   - headings ("Due date", "deadline" and "Deadline " all work),
//   - the separator (comma, semicolon or tab),
//   - dates (2026-12-31 or 31/12/2026, day first as in Nigeria),
//   - words (Done, done, Completed all mean done).
// A bad row never stops the others: it is reported with its line number
// and the reason, and the rest still go in.
import { TASK_RECURRENCES } from '@nexus/shared';
import type { TaskPriority, TaskRecurrence, TaskStatus } from '@nexus/shared';

export const MAX_IMPORT_ROWS = 500;
export const MAX_CSV_CHARS = 900_000;

// ---------- CSV reading ----------

/** Pick the separator from the first line, ignoring anything in quotes. */
export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  let inQuotes = false;
  const count = { ',': 0, ';': 0, '\t': 0 };
  for (const ch of first) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in count) count[ch as keyof typeof count]++;
  }
  if (count['\t'] > 0 && count['\t'] >= count[','] && count['\t'] >= count[';']) return '\t';
  if (count[';'] > count[',']) return ';';
  return ',';
}

/** RFC 4180 reading: quoted cells, doubled quotes, line breaks inside quotes. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const delim = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell); cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  // Drop fully blank lines (a trailing newline, or empty rows in the middle).
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** "Due Date " → "due date": lower case, single spaces, no punctuation noise. */
export function normaliseHeading(h: string): string {
  return h.toLowerCase().replace(/[_\-./]+/g, ' ').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

// ---------- Tasks ----------

export type TaskField =
  | 'externalRef' | 'title' | 'description' | 'status' | 'priority' | 'assignee' | 'support' | 'supervisor'
  | 'startDate' | 'deadline' | 'department' | 'business' | 'estimateMinutes' | 'recurrence' | 'checklist';

const TASK_HEADINGS: Record<TaskField, string[]> = {
  externalRef: ['id', 'task id', 'ref', 'reference', 'external id', 'external ref', 'no', 'number'],
  title: ['title', 'task', 'task name', 'task title', 'name', 'subject', 'what'],
  description: ['description', 'notes', 'note', 'details', 'detail', 'comments', 'comment'],
  status: ['status', 'state', 'progress status'],
  priority: ['priority', 'importance', 'urgency'],
  assignee: ['assignee', 'assigned to', 'owner', 'responsible', 'assigned', 'who', 'person', 'lead', 'assignee email', 'owner email'],
  support: ['support', 'supporting', 'support person', 'helper', 'co assignee', 'support email'],
  supervisor: ['supervisor', 'reviewer', 'approver', 'manager', 'supervisor email'],
  startDate: ['start date', 'start', 'starts', 'begin', 'from'],
  deadline: ['deadline', 'due date', 'due', 'end date', 'finish', 'by when', 'target date', 'date due'],
  department: ['department', 'dept', 'team', 'unit'],
  business: ['business', 'company', 'sub company', 'venture', 'brand'],
  estimateMinutes: ['time needed', 'time needed minutes', 'estimate', 'estimate minutes', 'minutes', 'duration', 'effort'],
  recurrence: ['repeats', 'repeat', 'recurrence', 'recurring', 'frequency'],
  checklist: ['checklist', 'steps', 'sub tasks', 'subtasks', 'to do items', 'items'],
};

/** Columns for the downloadable template, in a sensible order. */
export const TASK_TEMPLATE_HEADERS = [
  'ID', 'Title', 'Description', 'Status', 'Priority', 'Assignee', 'Support', 'Supervisor',
  'Start date', 'Deadline', 'Department', 'Business', 'Time needed (minutes)', 'Repeats', 'Checklist',
];
export const TASK_TEMPLATE_SAMPLE = [
  'T-001', 'Send the Ministry MOU redline to legal', 'Use the 14 Nov draft', 'in progress', 'high', 'ada@example.com', '', '',
  '2026-12-07', '2026-12-10', 'Legal', 'Acme Ltd', '90', '', 'Read redline; Send to legal; Confirm receipt',
];

export interface HeadingMatch {
  /** Column index in the CSV for each field found. */
  columns: Partial<Record<TaskField, number>>;
  /** Headings in the file that matched nothing (shown as a hint, never an error). */
  ignored: string[];
}

export function matchTaskHeadings(headings: string[]): HeadingMatch {
  const columns: Partial<Record<TaskField, number>> = {};
  const ignored: string[] = [];
  headings.forEach((raw, idx) => {
    const h = normaliseHeading(raw);
    if (!h) return;
    let hit: TaskField | null = null;
    for (const field of Object.keys(TASK_HEADINGS) as TaskField[]) {
      if (columns[field] === undefined && TASK_HEADINGS[field].includes(h)) { hit = field; break; }
    }
    if (hit) columns[hit] = idx;
    else ignored.push(raw.trim());
  });
  return { columns, ignored };
}

const STATUS_WORDS: Record<string, TaskStatus> = {
  'not started': 'not_started', 'not_started': 'not_started', 'todo': 'not_started', 'to do': 'not_started', 'new': 'not_started',
  'open': 'not_started', 'pending': 'not_started', 'backlog': 'not_started', 'acknowledged': 'not_started',
  'in progress': 'in_progress', 'in_progress': 'in_progress', 'ongoing': 'in_progress', 'started': 'in_progress', 'doing': 'in_progress',
  'wip': 'in_progress', 'working': 'in_progress', 'in review': 'in_progress', 'review': 'in_progress',
  'blocked': 'blocked', 'on hold': 'blocked', 'stuck': 'blocked', 'waiting': 'blocked',
  'done': 'done', 'complete': 'done', 'completed': 'done', 'finished': 'done', 'closed': 'done',
};
const PRIORITY_WORDS: Record<string, TaskPriority> = {
  urgent: 'urgent', critical: 'urgent', asap: 'urgent', p0: 'urgent', p1: 'high',
  high: 'high', important: 'high',
  medium: 'medium', normal: 'medium', mid: 'medium', moderate: 'medium', p2: 'medium',
  low: 'low', minor: 'low', p3: 'low',
};

export function parseStatus(v: string): TaskStatus | null {
  return STATUS_WORDS[v.trim().toLowerCase().replace(/\s+/g, ' ')] ?? null;
}
export function parsePriority(v: string): TaskPriority | null {
  return PRIORITY_WORDS[v.trim().toLowerCase()] ?? null;
}
export function parseRecurrence(v: string): TaskRecurrence | null {
  const s = v.trim().toLowerCase();
  if (s === 'every day' || s === 'everyday') return 'daily';
  if (s === 'weekday' || s === 'every weekday' || s === 'mon-fri') return 'weekdays';
  if (s === 'week' || s === 'every week') return 'weekly';
  if (s === 'month' || s === 'every month') return 'monthly';
  return (TASK_RECURRENCES as readonly string[]).includes(s) ? (s as TaskRecurrence) : null;
}

const pad = (n: number) => String(n).padStart(2, '0');
function realDate(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** A calendar date as YYYY-MM-DD, or null. Takes 2026-12-31, 31/12/2026,
 * 31-12-2026, 31.12.2026 (day first) and an ISO date-time (date part only). */
export function parseDateOnly(v: string): string | null {
  const s = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return realDate(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return realDate(+m[3]!, +m[2]!, +m[1]!);
  return null;
}

/** The value to store for a deadline. A bare date means the end of that
 * working day in Abuja (17:00), as in the Session 59 import. */
export function deadlineValue(v: string): string | null {
  const s = v.trim();
  const full = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (full) {
    const d = parseDateOnly(full[1]!);
    if (!d) return null;
    return `${d}T${full[2]}:00${full[3] ?? '+01:00'}`;
  }
  const d = parseDateOnly(s);
  return d ? `${d}T17:00:00+01:00` : null;
}

export interface Person { id: string; name: string; email: string }

/** Match by email first (exact), then by full name when only one person has it. */
export function findPerson(people: Person[], value: string): { person?: Person; problem?: string } {
  const v = value.trim().toLowerCase();
  if (!v) return {};
  const byEmail = people.find((p) => p.email.toLowerCase() === v);
  if (byEmail) return { person: byEmail };
  const byName = people.filter((p) => p.name.trim().toLowerCase() === v);
  if (byName.length === 1) return { person: byName[0]! };
  if (byName.length > 1) return { problem: `"${value.trim()}" matches ${byName.length} people: use their email` };
  return { problem: `"${value.trim()}" isn't a member of this company` };
}

export interface ParsedTask {
  externalRef?: string;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assignedToUserId?: string;
  supportUserId?: string;
  supervisorUserId?: string;
  startDate?: string;
  deadline?: string;
  department?: string;
  business?: string;
  estimateMinutes?: number;
  recurrence?: TaskRecurrence;
  checklist: string[];
}

export type RowOutcome = 'ok' | 'error';
export interface TaskRowResult {
  /** Line number in the file (the heading is line 1), so people can find it. */
  line: number;
  title: string;
  outcome: RowOutcome;
  errors: string[];
  parsed?: ParsedTask;
  /** The cells as they were in the file, so failed rows can be handed back. */
  raw: string[];
}

export interface TaskParseResult {
  /** The file-level problem, if the whole file can't be read. */
  fileError?: string;
  rows: TaskRowResult[];
  matched: TaskField[];
  ignoredHeadings: string[];
  /** The heading row as it was in the file. */
  headings: string[];
}

const clip = (v: string, n: number) => v.trim().slice(0, n);

/** Read a CSV and check every row. People are matched against `people`. */
export function parseTaskCsv(csv: string, people: Person[]): TaskParseResult {
  if (csv.length > MAX_CSV_CHARS) return { fileError: 'That file is too big. Split it into files of up to 500 rows.', rows: [], matched: [], ignoredHeadings: [], headings: [] };
  const table = parseCsv(csv);
  if (table.length === 0) return { fileError: 'The file is empty.', rows: [], matched: [], ignoredHeadings: [], headings: [] };
  const { columns, ignored } = matchTaskHeadings(table[0]!);
  const matched = Object.keys(columns) as TaskField[];
  if (columns.title === undefined) {
    return { fileError: 'No Title column found. The first row must be the headings, and one of them must be "Title" (or "Task").', rows: [], matched, ignoredHeadings: ignored, headings: table[0]! };
  }
  const body = table.slice(1);
  if (body.length === 0) return { fileError: 'The file has headings but no rows.', rows: [], matched, ignoredHeadings: ignored, headings: table[0]! };
  if (body.length > MAX_IMPORT_ROWS) {
    return { fileError: `That file has ${body.length} rows. The limit is ${MAX_IMPORT_ROWS} per upload; split it and upload in parts.`, rows: [], matched, ignoredHeadings: ignored, headings: table[0]! };
  }

  const get = (cells: string[], f: TaskField) => (columns[f] === undefined ? '' : (cells[columns[f]!] ?? '').trim());
  const rows: TaskRowResult[] = body.map((cells, i) => {
    const line = i + 2;
    const errors: string[] = [];
    const out: ParsedTask = { title: '', checklist: [] };

    const title = get(cells, 'title');
    if (!title) errors.push('Title is empty');
    else if (title.length > 500) errors.push('Title is longer than 500 characters');
    out.title = clip(title, 500);

    const ref = get(cells, 'externalRef');
    if (ref) out.externalRef = clip(ref, 150);
    const desc = get(cells, 'description');
    if (desc) out.description = clip(desc, 8000);

    const status = get(cells, 'status');
    if (status) {
      const s = parseStatus(status);
      if (s) out.status = s; else errors.push(`Status "${status}" isn't one of: not started, in progress, blocked, done`);
    }
    const priority = get(cells, 'priority');
    if (priority) {
      const p = parsePriority(priority);
      if (p) out.priority = p; else errors.push(`Priority "${priority}" isn't one of: urgent, high, medium, low`);
    }

    for (const [field, key] of [['assignee', 'assignedToUserId'], ['support', 'supportUserId'], ['supervisor', 'supervisorUserId']] as const) {
      const v = get(cells, field);
      if (!v) continue;
      const { person, problem } = findPerson(people, v);
      if (person) out[key] = person.id;
      else if (problem) errors.push(`${field[0]!.toUpperCase()}${field.slice(1)}: ${problem}`);
    }

    const start = get(cells, 'startDate');
    if (start) {
      const d = parseDateOnly(start);
      if (d) out.startDate = d; else errors.push(`Start date "${start}" isn't a date (use 2026-12-31 or 31/12/2026)`);
    }
    const dl = get(cells, 'deadline');
    if (dl) {
      const d = deadlineValue(dl);
      if (d) out.deadline = d; else errors.push(`Deadline "${dl}" isn't a date (use 2026-12-31 or 31/12/2026)`);
    }
    if (out.startDate && out.deadline && out.deadline.slice(0, 10) < out.startDate) errors.push('Deadline is before the start date');

    const dept = get(cells, 'department');
    if (dept) out.department = clip(dept, 120);
    const biz = get(cells, 'business');
    if (biz) out.business = clip(biz, 120);

    const est = get(cells, 'estimateMinutes');
    if (est) {
      const n = Number(est.replace(/\s*(min|mins|minutes)$/i, ''));
      if (Number.isInteger(n) && n >= 1 && n <= 10080) out.estimateMinutes = n;
      else errors.push(`Time needed "${est}" must be whole minutes from 1 to 10080`);
    }
    const rep = get(cells, 'recurrence');
    if (rep && !/^(no|none|never|-)$/i.test(rep)) {
      const r = parseRecurrence(rep);
      if (r) out.recurrence = r; else errors.push(`Repeats "${rep}" isn't one of: daily, weekdays, weekly, monthly`);
    }
    const checklist = get(cells, 'checklist');
    if (checklist) {
      out.checklist = checklist.split(/\s*[;|\n]\s*/).map((s) => clip(s, 500)).filter(Boolean).slice(0, 50);
    }

    return { line, title: out.title, outcome: errors.length ? 'error' : 'ok', errors, parsed: errors.length ? undefined : out, raw: cells };
  });

  // The same ID or title twice inside the file: the second one is a mistake.
  const seenRef = new Map<string, number>();
  const seenTitle = new Map<string, number>();
  for (const r of rows) {
    if (r.outcome !== 'ok' || !r.parsed) continue;
    const ref = r.parsed.externalRef?.toLowerCase();
    const t = r.parsed.title.toLowerCase();
    if (ref) {
      if (seenRef.has(ref)) { r.outcome = 'error'; r.errors.push(`Same ID as line ${seenRef.get(ref)}`); r.parsed = undefined; continue; }
      seenRef.set(ref, r.line);
    } else {
      if (seenTitle.has(t)) { r.outcome = 'error'; r.errors.push(`Same title as line ${seenTitle.get(t)}`); r.parsed = undefined; continue; }
      seenTitle.set(t, r.line);
    }
  }
  return { rows, matched, ignoredHeadings: ignored, headings: table[0]! };
}

/** CSV text for the template download (and the error file). */
export function toCsv(rows: string[][]): string {
  const cell = (v: string) => (/[",\r\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
