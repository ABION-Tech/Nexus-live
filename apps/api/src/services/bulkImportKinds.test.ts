// Session 65 — the rules for the Marketing, Partnerships, Org Database and
// State Network uploads (pure: no database).
import { describe, expect, it } from 'vitest';
import { COS_SPEC, IMPORT_KINDS, KIND_SPECS, MARKETING_SPEC, ORG_CONTACT_SPEC, PARTNERSHIP_SPEC, kindTemplate, readKindCsv } from './bulkImportKinds.js';

const people = [
  { id: 'u1', name: 'Ada Obi', email: 'ada@example.com' },
  { id: 'u2', name: 'Tunde Bello', email: 'tunde@example.com' },
  { id: 'u3', name: 'Sam Lee', email: 'sam1@x.com' },
  { id: 'u4', name: 'Sam Lee', email: 'sam2@x.com' },
];
const cell = (c: string) => (/[",]/.test(c) ? `"${c}"` : c);

describe('Session 65 — templates', () => {
  it.each(IMPORT_KINDS)('the %s template reads back with no problems and no unused columns', (kind) => {
    const t = kindTemplate(kind);
    const csv = [t.headers, t.sample].map((r) => r.map(cell).join(',')).join('\n');
    const r = readKindCsv(csv, KIND_SPECS[kind], people);
    expect(r.fileError).toBeUndefined();
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!.errors).toEqual([]);
    expect(r.ignoredHeadings).toEqual([]);
  });
});

describe('Session 65 — State Network', () => {
  it('reads values the way the form would send them', () => {
    const r = readKindCsv('State,Status,WhatsApp group created,Members count,Last report date\n Borno ,follow_up_needed,yes,"1,200",31/12/2026', COS_SPEC, []);
    expect(r.rows[0]!.parsed).toEqual({ state: 'Borno', status: 'follow_up_needed', whatsappGroupCreated: true, membersCount: 1200, lastReportDate: '2026-12-31' });
  });
  it('refuses words that are not the screen’s own labels, and bad yes/no, counts and dates', () => {
    const r = readKindCsv('State,Status,WhatsApp,Members,Last report\nA,talking,maybe,-3,12/31/2026', COS_SPEC, []);
    expect(r.rows[0]!.errors).toHaveLength(4);
  });
  it('needs a State column', () => {
    expect(readKindCsv('Name\nx', COS_SPEC, []).fileError).toMatch(/No State column/);
  });
  it('flags the same state twice in one file (ignoring case and spaces)', () => {
    const r = readKindCsv('State\nBorno\nborno \nYobe', COS_SPEC, []);
    expect(r.rows.map((x) => x.outcome)).toEqual(['ok', 'error', 'ok']);
    expect(r.rows[1]!.errors[0]).toBe('Same state as line 2');
  });
});

describe('Session 65 — Partnerships', () => {
  it('reads labels, N/A, day-first dates and the owner', () => {
    const r = readKindCsv('Organization,Contact email,Status,Document status,Owner,Follow up\nAcme,T@X.com,in discussion,N/A,ada@example.com,05/01/2027', PARTNERSHIP_SPEC, people);
    expect(r.rows[0]!.errors).toEqual([]);
    expect(r.rows[0]!.parsed).toEqual({ organisation: 'Acme', contactEmail: 'T@X.com', currentStatus: 'in_discussion', documentStatus: 'na', assignedToUserId: 'u1', followUpDate: '2027-01-05' });
  });
  it('flags an owner who is ambiguous or not in the company, never guesses', () => {
    const r = readKindCsv('Organisation,Owner\nA,Sam Lee\nB,Nobody\nC,Tunde Bello', PARTNERSHIP_SPEC, people);
    expect(r.rows[0]!.errors[0]).toMatch(/matches 2 people/);
    expect(r.rows[1]!.errors[0]).toMatch(/isn't a member/);
    expect(r.rows[2]!.parsed!.assignedToUserId).toBe('u2');
  });
  it('ignores case, spaces, hyphens and underscores in labels, but adds no synonyms', () => {
    const r = readKindCsv('Organisation,Status\nA,talking\nB,Active\nC,in-discussion', PARTNERSHIP_SPEC, people);
    expect(r.rows[0]!.outcome).toBe('error');
    expect(r.rows[1]!.parsed!.currentStatus).toBe('active');
    expect(r.rows[2]!.parsed!.currentStatus).toBe('in_discussion');
  });
  it('treats the same organisation with a different contact email as a different row', () => {
    const r = readKindCsv('Organisation,Contact email\nA,a@x.com\nA,b@x.com\nA,a@X.com', PARTNERSHIP_SPEC, people);
    expect(r.rows.map((x) => x.outcome)).toEqual(['ok', 'ok', 'error']);
  });
  it('refuses something that is not an email address', () => {
    expect(readKindCsv('Organisation,Email\nA,not-an-email', PARTNERSHIP_SPEC, people).rows[0]!.errors[0]).toMatch(/isn't an email/);
  });
});

describe('Session 65 — Org Database', () => {
  it('reads a contact', () => {
    const r = readKindCsv('Name,Company,Email,Letter status,Onboarding,WhatsApp added\nMusa,NF Ltd,m@x.com,Not sent,in progress,no', ORG_CONTACT_SPEC, people);
    expect(r.rows[0]!.parsed).toEqual({ visitorName: 'Musa', companyOrg: 'NF Ltd', email: 'm@x.com', letterStatus: 'not_sent', onboardingStatus: 'in_progress', whatsappAdded: false });
  });
  it('matches repeats in a file by email, or by name and company when there is no email', () => {
    const r = readKindCsv('Name,Company,Email\nA,X,\na,x,\nA,Y,\nB,,b@x.com\nC,,B@x.com', ORG_CONTACT_SPEC, people);
    expect(r.rows.map((x) => x.outcome)).toEqual(['ok', 'error', 'ok', 'ok', 'error']);
  });
});

describe('Session 65 — Marketing', () => {
  it('reads the three stages, with a bare deadline at 17:00 in Abuja', () => {
    const r = readKindCsv('Caption,Platform,Due date,Script assignee,Script deadline,SMM deadline,Post link\nHello,Instagram,20/12/2026,ada@example.com,2026-12-08,2026-12-19 10:30,https://x.com/p', MARKETING_SPEC, people);
    const p = r.rows[0]!.parsed!;
    expect(r.rows[0]!.errors).toEqual([]);
    expect(p.dueDate).toBe('2026-12-20');
    expect(p.script).toEqual({ assignedToUserId: 'u1', deadline: '2026-12-08T17:00:00+01:00' });
    expect(p.smm).toEqual({ deadline: '2026-12-19T10:30:00+01:00' });
    expect(p.production).toBeUndefined();
  });
  it('sends no stage at all when the file gives none', () => {
    expect(readKindCsv('Caption\nHi', MARKETING_SPEC, people).rows[0]!.parsed).toEqual({ caption: 'Hi' });
  });
  it('refuses a link that is not http(s), a made-up status and impossible dates', () => {
    const r = readKindCsv('Caption,Post link,Status,Due date,Production deadline\nHi,javascript:alert(1),finished,31/02/2026,tomorrow', MARKETING_SPEC, people);
    expect(r.rows[0]!.errors).toHaveLength(4);
  });
  it('matches repeats in a file by platform, due date and caption', () => {
    const r = readKindCsv('Caption,Platform,Due date\nHi,IG,2026-12-01\nhi,ig,2026-12-01\nHi,IG,2026-12-02', MARKETING_SPEC, people);
    expect(r.rows.map((x) => x.outcome)).toEqual(['ok', 'error', 'ok']);
  });
});

describe('Session 65 — whole-file refusals and reading', () => {
  it('refuses an empty file, headings only, too many rows and too much text', () => {
    expect(readKindCsv('', COS_SPEC, []).fileError).toBe('The file is empty.');
    expect(readKindCsv('State', COS_SPEC, []).fileError).toMatch(/no rows/);
    const many = 'State\n' + Array.from({ length: 501 }, (_, i) => `S${i}`).join('\n');
    expect(readKindCsv(many, COS_SPEC, []).fileError).toMatch(/501 rows/);
    expect(readKindCsv('x'.repeat(900_001), COS_SPEC, []).fileError).toMatch(/too big/);
  });
  it('reads a semicolon file, reports unused headings and real line numbers', () => {
    const r = readKindCsv('State;Mood\nBorno;sad\n;x', COS_SPEC, []);
    expect(r.ignoredHeadings).toEqual(['Mood']);
    expect(r.rows.map((x) => x.line)).toEqual([2, 3]);
    expect(r.rows[1]!.errors[0]).toBe('State is empty');
  });
});
