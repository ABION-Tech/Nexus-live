// Session 65 — the rules for the Marketing, Partnerships, Org Database and
// State Network uploads. Pure, like bulkImport.ts (Session 64): CSV text in,
// checked rows out, nothing touches the database. bulkImportKindsService.ts
// does the database side.
//
// It reuses Session 64's pieces as they are: the CSV reader and separator
// detection, the heading cleaner, the date readers (day first; a bare
// deadline is 17:00 in Abuja), the person matcher (email, then a unique
// full name; never invites or guesses), the row and size limits.
//
// What differs per screen is a small "spec": its headings, which column is
// required, how one row is read, and what makes a row a repeat inside the
// same file. The same loop reads all four.
//
// Words: Tasks accepted loose words ("finished" = done). These screens
// accept only the screen's own labels, ignoring case, spaces, underscores
// and punctuation ("In discussion", "in_discussion" and "IN-DISCUSSION" are
// the same; "talking" is refused).
import type { CreateMarketingContentInput, DocumentStatus, LetterStatus, MarketingContentStatus, NetworkCosStatus, OnboardingStatus, PartnershipStatus } from '@nexus/shared';
import {
  MAX_CSV_CHARS,
  MAX_IMPORT_ROWS,
  deadlineValue,
  findPerson,
  normaliseHeading,
  parseCsv,
  parseDateOnly,
  type Person,
} from './bulkImport.js';
import type { CosInput, OrgContactInput, PartnershipInput } from './networkService.js';

export type ImportKind = 'marketing' | 'partnerships' | 'org-contacts' | 'cos';
export const IMPORT_KINDS: readonly ImportKind[] = ['marketing', 'partnerships', 'org-contacts', 'cos'];

/** What a checked row becomes. These are exactly the inputs the screens' own forms send. */
export type ParsedCos = CosInput;
export type ParsedPartnership = PartnershipInput;
export type ParsedOrgContact = OrgContactInput;
export type ParsedMarketing = CreateMarketingContentInput;

export type CosField = 'state' | 'adminName' | 'adminPhone' | 'adminEmail' | 'whatsappGroupCreated' | 'membersCount' | 'status' | 'lastReportDate' | 'notes';
export type PartnershipField =
  | 'organisation' | 'contactName' | 'contactEmail' | 'category' | 'currentStatus' | 'documentStatus'
  | 'lastContactDate' | 'followUpDate' | 'remarks' | 'owner';
export type OrgContactField =
  | 'visitorName' | 'position' | 'companyOrg' | 'email' | 'phone' | 'state' | 'staffSize' | 'dateVisited'
  | 'letterStatus' | 'onboardingStatus' | 'whatsappAdded' | 'followUpDate' | 'notes' | 'owner';
export type MarketingField =
  | 'contentType' | 'platform' | 'caption' | 'dueDate' | 'status' | 'postLink' | 'owner'
  | 'scriptAssignee' | 'scriptDeadline' | 'productionAssignee' | 'productionDeadline' | 'smmAssignee' | 'smmDeadline';

export interface KindRow<T> {
  /** Line in the file (the heading is line 1). */
  line: number;
  /** What to call the row in the report: the state, organisation, name or caption. */
  title: string;
  outcome: 'ok' | 'error';
  errors: string[];
  parsed?: T;
  /** The cells as they were in the file, so skipped rows can be handed back. */
  raw: string[];
}

export interface KindParseResult<T> {
  fileError?: string;
  rows: KindRow<T>[];
  ignoredHeadings: string[];
  /** The heading row as it was in the file. */
  headings: string[];
}

export interface KindSpec<F extends string, T> {
  kind: ImportKind;
  /** The required column, and the column whose value names the row in the report. */
  required: F;
  requiredMessage: string;
  headings: Record<F, string[]>;
  /** Reads one row. `get` returns the trimmed cell for a field ('' if absent). */
  parseRow(get: (f: F) => string, people: Person[]): { value?: T; errors: string[] };
  /** What makes two rows in one file the same row, and how to say it. */
  repeatKey(value: T): string;
  repeatWhat: string;
  templateHeaders: string[];
  templateSample: string[];
}

// ---------- small readers ----------

const clip = (v: string, n: number) => v.trim().slice(0, n);
/** "In discussion", "in_discussion", "IN-DISCUSSION", "N/A" → letters and digits only. */
const squash = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Accept only the exact labels of an enum, ignoring case, spaces, underscores and punctuation. */
function labelReader<V extends string>(values: readonly V[]) {
  const byKey = new Map(values.map((v) => [squash(v), v]));
  return (raw: string): V | null => byKey.get(squash(raw)) ?? null;
}
const words = (values: readonly string[]) => values.map((v) => (v === 'na' ? 'n/a' : v.replace(/_/g, ' '))).join(', ');

const COS_STATUS_VALUES: readonly NetworkCosStatus[] = ['not_started', 'acknowledged', 'in_progress', 'follow_up_needed', 'active'];
const PARTNERSHIP_STATUS_VALUES: readonly PartnershipStatus[] = ['not_started', 'in_discussion', 'negotiating', 'cold', 'active', 'declined'];
const DOCUMENT_STATUS_VALUES: readonly DocumentStatus[] = ['not_started', 'draft_sent', 'under_review', 'signed', 'na'];
const LETTER_STATUS_VALUES: readonly LetterStatus[] = ['not_sent', 'sent', 'acknowledged'];
const ONBOARDING_STATUS_VALUES: readonly OnboardingStatus[] = ['pending', 'in_progress', 'active', 'declined'];
const MARKETING_STATUS_VALUES: readonly MarketingContentStatus[] = ['planned', 'in_progress', 'posted', 'skipped'];

const readCosStatus = labelReader(COS_STATUS_VALUES);
const readPartnershipStatus = labelReader(PARTNERSHIP_STATUS_VALUES);
const readDocumentStatus = labelReader(DOCUMENT_STATUS_VALUES);
const readLetterStatus = labelReader(LETTER_STATUS_VALUES);
const readOnboardingStatus = labelReader(ONBOARDING_STATUS_VALUES);
const readMarketingStatus = labelReader(MARKETING_STATUS_VALUES);

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Collects one row's problems and reads each kind of cell the same way on every screen. */
class RowReader<F extends string> {
  readonly errors: string[] = [];
  constructor(private get: (f: F) => string, private people: Person[]) {}

  text(f: F, label: string, max: number): string | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    if (v.length > max) { this.errors.push(`${label} is longer than ${max} characters`); return undefined; }
    return v;
  }
  email(f: F, label: string): string | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    if (v.length > 254 || !EMAIL_SHAPE.test(v)) { this.errors.push(`${label} "${clip(v, 60)}" isn't an email address`); return undefined; }
    return v;
  }
  link(f: F, label: string): string | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    if (v.length > 2000 || !/^https?:\/\/\S+$/i.test(v)) { this.errors.push(`${label} "${clip(v, 60)}" must start with http:// or https://`); return undefined; }
    return v;
  }
  date(f: F, label: string): string | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    const d = parseDateOnly(v);
    if (!d) this.errors.push(`${label} "${clip(v, 30)}" isn't a date (use 2026-12-31 or 31/12/2026)`);
    return d ?? undefined;
  }
  deadline(f: F, label: string): string | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    const d = deadlineValue(v);
    if (!d) this.errors.push(`${label} "${clip(v, 30)}" isn't a date (use 2026-12-31 or 31/12/2026)`);
    return d ?? undefined;
  }
  count(f: F, label: string): number | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    const n = Number(v.replace(/,/g, ''));
    if (Number.isInteger(n) && n >= 0 && n <= 10_000_000) return n;
    this.errors.push(`${label} "${clip(v, 30)}" must be a whole number`);
    return undefined;
  }
  yesNo(f: F, label: string): boolean | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    const s = v.toLowerCase();
    if (['yes', 'y', 'true', '1'].includes(s)) return true;
    if (['no', 'n', 'false', '0'].includes(s)) return false;
    this.errors.push(`${label} "${clip(v, 30)}" must be yes or no`);
    return undefined;
  }
  label<V extends string>(f: F, label: string, read: (raw: string) => V | null, values: readonly V[]): V | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    const r = read(v);
    if (!r) this.errors.push(`${label} "${clip(v, 40)}" isn't one of: ${words(values)}`);
    return r ?? undefined;
  }
  person(f: F, label: string): string | undefined {
    const v = this.get(f);
    if (!v) return undefined;
    const { person, problem } = findPerson(this.people, v);
    if (problem) this.errors.push(`${label}: ${problem}`);
    return person?.id;
  }
}

/** Drop keys that are undefined, so the object matches what a form would send. */
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

// ---------- State Network ----------

export const COS_SPEC: KindSpec<CosField, ParsedCos> = {
  kind: 'cos',
  required: 'state',
  requiredMessage: 'No State column found. The first row must be the headings, and one of them must be "State".',
  headings: {
    state: ['state', 'state name', 'cos state'],
    adminName: ['admin name', 'admin', 'cos name', 'coordinator', 'coordinator name', 'contact name', 'name'],
    adminPhone: ['admin phone', 'phone', 'phone number', 'telephone', 'mobile', 'admin mobile'],
    adminEmail: ['admin email', 'email', 'email address', 'e mail'],
    whatsappGroupCreated: ['whatsapp group created', 'whatsapp group', 'whatsapp', 'whatsapp created'],
    membersCount: ['members count', 'members', 'member count', 'number of members', 'no of members'],
    status: ['status', 'progress status'],
    lastReportDate: ['last report date', 'last report', 'last reported', 'report date'],
    notes: ['notes', 'note', 'remarks', 'comments'],
  },
  parseRow(get) {
    const r = new RowReader<CosField>(get, []);
    const state = r.text('state', 'State', 120);
    if (!get('state')) r.errors.push('State is empty');
    const value: ParsedCos = compact({
      state: state ?? clip(get('state'), 120),
      adminName: r.text('adminName', 'Admin name', 200),
      adminPhone: r.text('adminPhone', 'Admin phone', 60),
      adminEmail: r.email('adminEmail', 'Admin email'),
      whatsappGroupCreated: r.yesNo('whatsappGroupCreated', 'WhatsApp group created'),
      membersCount: r.count('membersCount', 'Members count'),
      status: r.label('status', 'Status', readCosStatus, COS_STATUS_VALUES),
      lastReportDate: r.date('lastReportDate', 'Last report date'),
      notes: r.text('notes', 'Notes', 8000),
    });
    return { value: r.errors.length ? undefined : value, errors: r.errors };
  },
  repeatKey: (v) => v.state.toLowerCase(),
  repeatWhat: 'state',
  templateHeaders: ['State', 'Admin name', 'Admin phone', 'Admin email', 'WhatsApp group created', 'Members count', 'Status', 'Last report date', 'Notes'],
  templateSample: ['Borno', 'Ada Obi', '08012345678', 'ada@example.com', 'yes', '120', 'in progress', '2026-12-01', 'Met the state team'],
};

// ---------- Partnerships ----------

export const PARTNERSHIP_SPEC: KindSpec<PartnershipField, ParsedPartnership> = {
  kind: 'partnerships',
  required: 'organisation',
  requiredMessage: 'No Organisation column found. The first row must be the headings, and one of them must be "Organisation".',
  headings: {
    organisation: ['organisation', 'organization', 'partner', 'partner organisation', 'partner organization', 'name', 'organisation name'],
    contactName: ['contact name', 'contact', 'contact person', 'person'],
    contactEmail: ['contact email', 'email', 'email address', 'contact e mail'],
    category: ['category', 'type', 'sector'],
    currentStatus: ['status', 'current status', 'partnership status'],
    documentStatus: ['document status', 'documents', 'document', 'mou status', 'agreement status'],
    lastContactDate: ['last contact date', 'last contact', 'last contacted', 'date contacted'],
    followUpDate: ['follow up date', 'follow up', 'followup', 'next follow up', 'follow up on'],
    remarks: ['remarks', 'notes', 'note', 'comments'],
    owner: ['owner', 'assigned to', 'assignee', 'responsible', 'lead', 'owner email'],
  },
  parseRow(get, people) {
    const r = new RowReader<PartnershipField>(get, people);
    if (!get('organisation')) r.errors.push('Organisation is empty');
    const value: ParsedPartnership = compact({
      organisation: r.text('organisation', 'Organisation', 300) ?? clip(get('organisation'), 300),
      contactName: r.text('contactName', 'Contact name', 200),
      contactEmail: r.email('contactEmail', 'Contact email'),
      category: r.text('category', 'Category', 120),
      currentStatus: r.label('currentStatus', 'Status', readPartnershipStatus, PARTNERSHIP_STATUS_VALUES),
      documentStatus: r.label('documentStatus', 'Document status', readDocumentStatus, DOCUMENT_STATUS_VALUES),
      lastContactDate: r.date('lastContactDate', 'Last contact date'),
      followUpDate: r.date('followUpDate', 'Follow-up date'),
      remarks: r.text('remarks', 'Remarks', 8000),
      assignedToUserId: r.person('owner', 'Owner'),
    });
    return { value: r.errors.length ? undefined : value, errors: r.errors };
  },
  repeatKey: (v) => `${v.organisation.toLowerCase()}|${(v.contactEmail ?? '').toLowerCase()}`,
  repeatWhat: 'organisation and contact email',
  templateHeaders: ['Organisation', 'Contact name', 'Contact email', 'Category', 'Status', 'Document status', 'Last contact date', 'Follow-up date', 'Remarks', 'Owner'],
  templateSample: ['Acme Foundation', 'Tunde Bello', 'tunde@example.com', 'NGO', 'in discussion', 'draft sent', '2026-11-20', '2026-12-15', 'Sent the draft MOU', 'ada@example.com'],
};

// ---------- Org Database ----------

export const ORG_CONTACT_SPEC: KindSpec<OrgContactField, ParsedOrgContact> = {
  kind: 'org-contacts',
  required: 'visitorName',
  requiredMessage: 'No Visitor name column found. The first row must be the headings, and one of them must be "Visitor name" (or "Name").',
  headings: {
    visitorName: ['visitor name', 'visitor', 'name', 'full name', 'contact name', 'contact'],
    position: ['position', 'job title', 'role', 'designation', 'title'],
    companyOrg: ['company', 'company org', 'company or organisation', 'company organisation', 'organisation', 'organization', 'org'],
    email: ['email', 'email address', 'e mail'],
    phone: ['phone', 'phone number', 'telephone', 'mobile', 'whatsapp number'],
    state: ['state', 'location'],
    staffSize: ['staff size', 'staff', 'size', 'number of staff', 'employees'],
    dateVisited: ['date visited', 'visited', 'visit date', 'date of visit'],
    letterStatus: ['letter status', 'letter'],
    onboardingStatus: ['onboarding status', 'onboarding', 'status'],
    whatsappAdded: ['whatsapp added', 'added to whatsapp', 'whatsapp group added', 'whatsapp'],
    followUpDate: ['follow up date', 'follow up', 'followup', 'next follow up'],
    notes: ['notes', 'note', 'remarks', 'comments'],
    owner: ['owner', 'contact owner', 'assigned to', 'assignee', 'responsible', 'lead', 'owner email'],
  },
  parseRow(get, people) {
    const r = new RowReader<OrgContactField>(get, people);
    if (!get('visitorName')) r.errors.push('Visitor name is empty');
    const value: ParsedOrgContact = compact({
      visitorName: r.text('visitorName', 'Visitor name', 300) ?? clip(get('visitorName'), 300),
      position: r.text('position', 'Position', 200),
      companyOrg: r.text('companyOrg', 'Company', 300),
      email: r.email('email', 'Email'),
      phone: r.text('phone', 'Phone', 60),
      state: r.text('state', 'State', 120),
      staffSize: r.text('staffSize', 'Staff size', 60),
      dateVisited: r.date('dateVisited', 'Date visited'),
      letterStatus: r.label('letterStatus', 'Letter status', readLetterStatus, LETTER_STATUS_VALUES),
      onboardingStatus: r.label('onboardingStatus', 'Onboarding status', readOnboardingStatus, ONBOARDING_STATUS_VALUES),
      whatsappAdded: r.yesNo('whatsappAdded', 'WhatsApp added'),
      followUpDate: r.date('followUpDate', 'Follow-up date'),
      notes: r.text('notes', 'Notes', 8000),
      contactOwnerUserId: r.person('owner', 'Owner'),
    });
    return { value: r.errors.length ? undefined : value, errors: r.errors };
  },
  repeatKey: (v) => (v.email ? `e|${v.email.toLowerCase()}` : `n|${v.visitorName.toLowerCase()}|${(v.companyOrg ?? '').toLowerCase()}`),
  repeatWhat: 'email (or name and company when there is no email)',
  templateHeaders: ['Visitor name', 'Position', 'Company', 'Email', 'Phone', 'State', 'Staff size', 'Date visited', 'Letter status', 'Onboarding status', 'WhatsApp added', 'Follow-up date', 'Notes', 'Owner'],
  templateSample: ['Musa Ibrahim', 'HR Manager', 'Northern Foods Ltd', 'musa@example.com', '08098765432', 'Borno', '45', '2026-11-18', 'sent', 'in progress', 'yes', '2026-12-12', 'Wants a follow-up call', 'ada@example.com'],
};

// ---------- Marketing ----------

export const MARKETING_SPEC: KindSpec<MarketingField, ParsedMarketing> = {
  kind: 'marketing',
  required: 'caption',
  requiredMessage: 'No Caption column found. The first row must be the headings, and one of them must be "Caption".',
  headings: {
    contentType: ['content type', 'type', 'format', 'content'],
    platform: ['platform', 'channel', 'where'],
    caption: ['caption', 'post text', 'copy', 'post', 'text'],
    dueDate: ['due date', 'due', 'post date', 'date', 'publish date', 'go live', 'deadline'],
    status: ['status', 'progress status'],
    postLink: ['post link', 'link', 'url', 'post url'],
    owner: ['owner', 'content owner', 'point of contact', 'assigned to', 'owner email'],
    scriptAssignee: ['script assignee', 'script owner', 'script by', 'script'],
    scriptDeadline: ['script deadline', 'script due', 'script due date'],
    productionAssignee: ['production assignee', 'production owner', 'production by', 'production', 'shoot assignee', 'shoot cast edit assignee'],
    productionDeadline: ['production deadline', 'production due', 'production due date', 'shoot deadline', 'shoot cast edit deadline'],
    smmAssignee: ['smm assignee', 'smm owner', 'smm by', 'smm', 'caption and upload assignee'],
    smmDeadline: ['smm deadline', 'smm due', 'smm due date', 'caption and upload deadline'],
  },
  parseRow(get, people) {
    const r = new RowReader<MarketingField>(get, people);
    if (!get('caption')) r.errors.push('Caption is empty');
    const dueDate = r.date('dueDate', 'Due date');
    const script = { assignedToUserId: r.person('scriptAssignee', 'Script assignee'), deadline: r.deadline('scriptDeadline', 'Script deadline') };
    const production = { assignedToUserId: r.person('productionAssignee', 'Production assignee'), deadline: r.deadline('productionDeadline', 'Production deadline') };
    const smm = { assignedToUserId: r.person('smmAssignee', 'SMM assignee'), deadline: r.deadline('smmDeadline', 'SMM deadline') };
    const value: ParsedMarketing = compact({
      contentType: r.text('contentType', 'Content type', 120),
      platform: r.text('platform', 'Platform', 120),
      caption: r.text('caption', 'Caption', 8000) ?? clip(get('caption'), 8000),
      dueDate,
      status: r.label('status', 'Status', readMarketingStatus, MARKETING_STATUS_VALUES),
      postLink: r.link('postLink', 'Post link'),
      ownerUserId: r.person('owner', 'Owner'),
      // A stage is only sent when the file gave it something, as the form does.
      script: compact(script).assignedToUserId || script.deadline ? compact(script) : undefined,
      production: compact(production).assignedToUserId || production.deadline ? compact(production) : undefined,
      smm: compact(smm).assignedToUserId || smm.deadline ? compact(smm) : undefined,
    });
    return { value: r.errors.length ? undefined : value, errors: r.errors };
  },
  repeatKey: (v) => `${(v.platform ?? '').toLowerCase()}|${v.dueDate ?? ''}|${(v.caption ?? '').toLowerCase()}`,
  repeatWhat: 'platform, due date and caption',
  templateHeaders: [
    'Content type', 'Platform', 'Caption', 'Due date', 'Status', 'Post link', 'Owner',
    'Script assignee', 'Script deadline', 'Production assignee', 'Production deadline', 'SMM assignee', 'SMM deadline',
  ],
  templateSample: [
    'Video', 'Instagram', 'Meet the Borno state team', '2026-12-20', 'planned', '', 'ada@example.com',
    'ada@example.com', '2026-12-08', 'tunde@example.com', '2026-12-14', 'ada@example.com', '2026-12-19',
  ],
};

export const KIND_SPECS: { [K in ImportKind]: KindSpec<string, unknown> } = {
  marketing: MARKETING_SPEC as KindSpec<string, unknown>,
  partnerships: PARTNERSHIP_SPEC as KindSpec<string, unknown>,
  'org-contacts': ORG_CONTACT_SPEC as KindSpec<string, unknown>,
  cos: COS_SPEC as KindSpec<string, unknown>,
};

// ---------- the shared reader ----------

function matchHeadings<F extends string>(headings: string[], spec: KindSpec<F, unknown>) {
  const columns: Partial<Record<F, number>> = {};
  const ignored: string[] = [];
  const fields = Object.keys(spec.headings) as F[];
  headings.forEach((raw, idx) => {
    const h = normaliseHeading(raw);
    if (!h) return;
    const hit = fields.find((f) => columns[f] === undefined && spec.headings[f].includes(h));
    if (hit) columns[hit] = idx;
    else ignored.push(raw.trim());
  });
  return { columns, ignored };
}

/** Read a CSV for one screen and check every row. People are matched against `people`. */
export function readKindCsv<F extends string, T>(csv: string, spec: KindSpec<F, T>, people: Person[]): KindParseResult<T> {
  const fail = (fileError: string, ignoredHeadings: string[] = [], headings: string[] = []): KindParseResult<T> => ({ fileError, rows: [], ignoredHeadings, headings });
  if (csv.length > MAX_CSV_CHARS) return fail('That file is too big. Split it into files of up to 500 rows.');
  const table = parseCsv(csv);
  if (table.length === 0) return fail('The file is empty.');
  const { columns, ignored } = matchHeadings(table[0]!, spec);
  if (columns[spec.required] === undefined) return fail(spec.requiredMessage, ignored, table[0]!);
  const body = table.slice(1);
  if (body.length === 0) return fail('The file has headings but no rows.', ignored, table[0]!);
  if (body.length > MAX_IMPORT_ROWS) {
    return fail(`That file has ${body.length} rows. The limit is ${MAX_IMPORT_ROWS} per upload; split it and upload in parts.`, ignored, table[0]!);
  }

  const rows: KindRow<T>[] = body.map((cells, i) => {
    const get = (f: F) => (columns[f] === undefined ? '' : (cells[columns[f]!] ?? '').trim());
    const { value, errors } = spec.parseRow(get, people);
    const bad = errors.length > 0 || value === undefined;
    return { line: i + 2, title: clip(get(spec.required), 120), outcome: bad ? 'error' : 'ok', errors, parsed: bad ? undefined : value, raw: cells };
  });

  // The same row twice inside the file: the second one is a mistake.
  const seen = new Map<string, number>();
  for (const row of rows) {
    if (row.outcome !== 'ok' || row.parsed === undefined) continue;
    const key = spec.repeatKey(row.parsed);
    const first = seen.get(key);
    if (first !== undefined) {
      row.outcome = 'error';
      row.errors.push(`Same ${spec.repeatWhat} as line ${first}`);
      row.parsed = undefined;
    } else seen.set(key, row.line);
  }
  return { rows, ignoredHeadings: ignored, headings: table[0]! };
}

/** Column headings and one sample row for a screen's template download. */
export function kindTemplate(kind: ImportKind): { headers: string[]; sample: string[] } {
  const s = KIND_SPECS[kind];
  return { headers: s.templateHeaders, sample: s.templateSample };
}
