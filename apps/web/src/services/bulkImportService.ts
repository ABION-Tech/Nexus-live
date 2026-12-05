// Session 64 — bulk upload from a CSV. Thin call to /import/tasks, plus the
// template and file-download helpers the upload screen uses.
// Session 65 — the same for Marketing, Partnerships, Org Database and State
// Network: one call per screen, and a small description of each (words for
// the dialog, template headings) in IMPORT_TARGETS.
import { apiClient } from './apiClient';

/** Session 65 — which screen an upload is for. */
export type ImportTarget = 'tasks' | 'marketing' | 'partnerships' | 'org-contacts' | 'cos';
export type ImportKind = Exclude<ImportTarget, 'tasks'>;

export type ImportRowOutcome = 'new' | 'duplicate' | 'error';

export interface ImportRowReport {
  line: number;
  title: string;
  outcome: ImportRowOutcome;
  reasons: string[];
}

export interface TaskImportReport {
  committed: boolean;
  fileError?: string;
  total: number;
  newCount: number;
  duplicateCount: number;
  errorCount: number;
  createdIds: string[];
  rows: ImportRowReport[];
  ignoredHeadings: string[];
  failedCsv?: string;
}

export const MAX_UPLOAD_ROWS = 500;
export const MAX_UPLOAD_CHARS = 900_000;

/** Preview (commit false: nothing is saved) or import (commit true). */
export const importTasksCsv = (csv: string, commit: boolean) =>
  apiClient.post<TaskImportReport>('/import/tasks', { csv, commit });

/** Session 65: same call as importTasksCsv, for the other four screens. */
export const importKindCsv = (kind: ImportKind, csv: string, commit: boolean) =>
  apiClient.post<TaskImportReport>(`/import/${kind}`, { csv, commit });

const cell = (v: string) => (/[",\r\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The blank template: headings plus one sample row. Keep in step with the API's headings. */
export const TASK_TEMPLATE_CSV =
  '\uFEFF' +
  [
    ['ID', 'Title', 'Description', 'Status', 'Priority', 'Assignee', 'Support', 'Supervisor', 'Start date', 'Deadline', 'Department', 'Business', 'Time needed (minutes)', 'Repeats', 'Checklist'],
    ['T-001', 'Send the Ministry MOU redline to legal', 'Use the 14 Nov draft', 'in progress', 'high', 'ada@example.com', '', '', '2026-12-07', '2026-12-10', 'Legal', 'Acme Ltd', '90', '', 'Read redline; Send to legal; Confirm receipt'],
  ]
    .map((r) => r.map(cell).join(','))
    .join('\r\n') +
  '\r\n';

const templateCsv = (rows: string[][]) => '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

export interface ImportTargetInfo {
  /** Singular and plural of what a row becomes, for "Imported 3 partnerships." */
  one: string;
  many: string;
  /** Heading of the first column in the "rows to skip" table. */
  rowHeading: string;
  /** File names for the template and the skipped-rows download. */
  templateFile: string;
  fixFile: string;
  /** The dialog's title. */
  title: string;
  /** What the first row and each row mean, e.g. "one partnership per row". */
  perRow: string;
  required: string;
  optional: string;
  repeatNote: string;
  pasteExample: string;
  templateCsv: string;
}

const t = (headers: string[], sample: string[]) => templateCsv([headers, sample]);

/** Keep the headings in step with the API's specs (apps/api/src/services/bulkImportKinds.ts). */
export const IMPORT_TARGETS: Record<ImportKind, ImportTargetInfo> = {
  marketing: {
    one: 'content item', many: 'content items', rowHeading: 'Caption', templateFile: 'Marketing template.csv', fixFile: 'Marketing to fix.csv',
    title: 'Import marketing content from CSV', perRow: 'one piece of content per row',
    required: 'Caption',
    optional: 'Content type, Platform, Due date (2026-12-31 or 31/12/2026), Status (planned, in progress, posted, skipped), Post link, Owner (email or full name), and for each stage Script / Production / SMM: assignee and deadline',
    repeatNote: 'Each row also creates its Script, Production and SMM tasks. A row with the same platform, due date and caption as one already in the calendar is skipped.',
    pasteExample: `Caption,Platform,Due date
Meet the team,Instagram,2026-12-20`,
    templateCsv: t(
      ['Content type', 'Platform', 'Caption', 'Due date', 'Status', 'Post link', 'Owner', 'Script assignee', 'Script deadline', 'Production assignee', 'Production deadline', 'SMM assignee', 'SMM deadline'],
      ['Video', 'Instagram', 'Meet the Borno state team', '2026-12-20', 'planned', '', 'ada@example.com', 'ada@example.com', '2026-12-08', 'tunde@example.com', '2026-12-14', 'ada@example.com', '2026-12-19'],
    ),
  },
  partnerships: {
    one: 'partnership', many: 'partnerships', rowHeading: 'Organisation', templateFile: 'Partnerships template.csv', fixFile: 'Partnerships to fix.csv',
    title: 'Import partnerships from CSV', perRow: 'one partnership per row',
    required: 'Organisation',
    optional: 'Contact name, Contact email, Category, Status (not started, in discussion, negotiating, cold, active, declined), Document status (not started, draft sent, under review, signed, n/a), Last contact date, Follow-up date, Remarks, Owner (email or full name)',
    repeatNote: 'An organisation already in Partnerships (with the same contact email, when the row has one) is skipped, never changed.',
    pasteExample: `Organisation,Contact email,Status
Acme Foundation,tunde@example.com,in discussion`,
    templateCsv: t(
      ['Organisation', 'Contact name', 'Contact email', 'Category', 'Status', 'Document status', 'Last contact date', 'Follow-up date', 'Remarks', 'Owner'],
      ['Acme Foundation', 'Tunde Bello', 'tunde@example.com', 'NGO', 'in discussion', 'draft sent', '2026-11-20', '2026-12-15', 'Sent the draft MOU', 'ada@example.com'],
    ),
  },
  'org-contacts': {
    one: 'contact', many: 'contacts', rowHeading: 'Name', templateFile: 'Org Database template.csv', fixFile: 'Org Database to fix.csv',
    title: 'Import contacts from CSV', perRow: 'one contact per row',
    required: 'Visitor name',
    optional: 'Position, Company, Email, Phone, State, Staff size, Date visited, Letter status (not sent, sent, acknowledged), Onboarding status (pending, in progress, active, declined), WhatsApp added (yes or no), Follow-up date, Notes, Owner (email or full name)',
    repeatNote: 'A contact whose email is already in the Org Database (or, with no email, the same name and company) is skipped, never changed.',
    pasteExample: `Visitor name,Company,Email
Musa Ibrahim,Northern Foods Ltd,musa@example.com`,
    templateCsv: t(
      ['Visitor name', 'Position', 'Company', 'Email', 'Phone', 'State', 'Staff size', 'Date visited', 'Letter status', 'Onboarding status', 'WhatsApp added', 'Follow-up date', 'Notes', 'Owner'],
      ['Musa Ibrahim', 'HR Manager', 'Northern Foods Ltd', 'musa@example.com', '08098765432', 'Borno', '45', '2026-11-18', 'sent', 'in progress', 'yes', '2026-12-12', 'Wants a follow-up call', 'ada@example.com'],
    ),
  },
  cos: {
    one: 'state', many: 'states', rowHeading: 'State', templateFile: 'State Network template.csv', fixFile: 'State Network to fix.csv',
    title: 'Import states from CSV', perRow: 'one state per row',
    required: 'State',
    optional: 'Admin name, Admin phone, Admin email, WhatsApp group created (yes or no), Members count, Status (not started, acknowledged, in progress, follow up needed, active), Last report date, Notes',
    repeatNote: 'A state already in the Network (archived ones included) is skipped, never changed.',
    pasteExample: `State,Admin name,Status
Borno,Ada Obi,in progress`,
    templateCsv: t(
      ['State', 'Admin name', 'Admin phone', 'Admin email', 'WhatsApp group created', 'Members count', 'Status', 'Last report date', 'Notes'],
      ['Borno', 'Ada Obi', '08012345678', 'ada@example.com', 'yes', '120', 'in progress', '2026-12-01', 'Met the state team'],
    ),
  },
};

/** Save text as a file in the browser. */
export function downloadTextFile(name: string, text: string) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
