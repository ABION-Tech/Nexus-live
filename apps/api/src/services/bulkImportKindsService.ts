// Session 65 — the database side of the Marketing, Partnerships, Org
// Database and State Network uploads (rules in bulkImportKinds.ts).
//
// Same shape as Session 64's Tasks upload (bulkImportService.ts):
//  - one request either previews (nothing saved) or commits, and both run
//    the same checks, so what the preview promises is what the import does;
//  - everything runs inside withOrgContext, so row-level security keeps it
//    to the one company, and member lookups only see that company's people;
//  - the good rows are saved in one transaction (all go in, or on a
//    database error none do); problem rows are skipped and handed back as a
//    CSV with a Problem column, ready to fix and upload again.
//
// Rows are created by the same insert the screen's own form uses
// (insertNetworkCos / insertPartnership / insertOrgContact in
// networkService.ts, createMarketingContentIn in marketingService.ts), so
// column defaults, status defaults and the stage tasks behind a Marketing
// item are exactly what a hand-made row gets.
//
// "Already there" — none of these tables has an external-ref column (Tasks
// has one from migration 0042), so each is matched on what identifies it:
//  - State Network: the state. The database already allows one row per
//    state per company, archived rows included, so an archived state counts.
//  - Partnerships: the organisation, plus the contact email when the row
//    has one. Archived rows don't count.
//  - Org Database: the email; with no email, the visitor name plus company.
//    Archived rows don't count.
//  - Marketing: platform + due date + caption. Archived rows don't count.
// Existing rows are never changed by an upload.
import type { PoolClient } from 'pg';
import { withOrgContext } from '../db.js';
import { createMarketingContentIn } from './marketingService.js';
import { insertNetworkCos, insertOrgContact, insertPartnership } from './networkService.js';
import { toCsv, type Person } from './bulkImport.js';
import type { ImportRowReport, TaskImportReport } from './bulkImportService.js';
import {
  COS_SPEC,
  MARKETING_SPEC,
  ORG_CONTACT_SPEC,
  PARTNERSHIP_SPEC,
  readKindCsv,
  type CosField,
  type ImportKind,
  type KindParseResult,
  type KindRow,
  type KindSpec,
  type MarketingField,
  type OrgContactField,
  type ParsedCos,
  type ParsedOrgContact,
  type ParsedPartnership,
  type PartnershipField,
} from './bulkImportKinds.js';
import type { CreateMarketingContentInput } from '@nexus/shared';

export type KindImportReport = TaskImportReport;

interface KindRunner<F extends string, T> {
  spec: KindSpec<F, T>;
  needsPeople: boolean;
  /** line → why that row is already there. */
  findDuplicates(c: PoolClient, orgId: string, rows: KindRow<T>[]): Promise<Map<number, string>>;
  insert(c: PoolClient, orgId: string, userId: string, value: T): Promise<string>;
}

const lower = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
const okRows = <T>(rows: KindRow<T>[]) => rows.filter((r): r is KindRow<T> & { parsed: T } => r.outcome === 'ok' && !!r.parsed);

// ---------- State Network ----------
const cosRunner: KindRunner<CosField, ParsedCos> = {
  spec: COS_SPEC,
  needsPeople: false,
  async findDuplicates(c, orgId, rows) {
    const out = new Map<number, string>();
    const states = okRows(rows).map((r) => lower(r.parsed.state));
    if (!states.length) return out;
    const { rows: found } = await c.query<{ s: string; archived: boolean }>(
      `select lower(btrim(state)) as s, archived_at is not null as archived
         from network_cos where org_id = $1 and lower(btrim(state)) = any($2::text[])`,
      [orgId, states]
    );
    const byState = new Map(found.map((f) => [f.s, f.archived]));
    for (const r of okRows(rows)) {
      const archived = byState.get(lower(r.parsed.state));
      if (archived !== undefined) out.set(r.line, archived ? 'This state is already in the Network (archived)' : 'This state is already in the Network');
    }
    return out;
  },
  async insert(c, orgId, _userId, v) {
    return (await insertNetworkCos(c, orgId, v)).id;
  },
};

// ---------- Partnerships ----------
const partnershipRunner: KindRunner<PartnershipField, ParsedPartnership> = {
  spec: PARTNERSHIP_SPEC,
  needsPeople: true,
  async findDuplicates(c, orgId, rows) {
    const out = new Map<number, string>();
    const orgs = okRows(rows).map((r) => lower(r.parsed.organisation));
    if (!orgs.length) return out;
    const { rows: found } = await c.query<{ o: string; e: string | null }>(
      `select lower(btrim(organisation)) as o, lower(btrim(contact_email)) as e
         from partnerships where org_id = $1 and archived_at is null and lower(btrim(organisation)) = any($2::text[])`,
      [orgId, orgs]
    );
    for (const r of okRows(rows)) {
      const o = lower(r.parsed.organisation);
      const e = lower(r.parsed.contactEmail);
      const hit = found.some((f) => f.o === o && (!e || (f.e ?? '') === e));
      if (hit) out.set(r.line, e ? 'This organisation with this contact email is already in Partnerships' : 'This organisation is already in Partnerships');
    }
    return out;
  },
  async insert(c, orgId, _userId, v) {
    return (await insertPartnership(c, orgId, v)).id;
  },
};

// ---------- Org Database ----------
const orgContactRunner: KindRunner<OrgContactField, ParsedOrgContact> = {
  spec: ORG_CONTACT_SPEC,
  needsPeople: true,
  async findDuplicates(c, orgId, rows) {
    const out = new Map<number, string>();
    const emails = okRows(rows).map((r) => lower(r.parsed.email)).filter(Boolean);
    const names = okRows(rows).filter((r) => !r.parsed.email).map((r) => lower(r.parsed.visitorName));
    if (!emails.length && !names.length) return out;
    const { rows: found } = await c.query<{ n: string; co: string; e: string }>(
      `select lower(btrim(visitor_name)) as n, lower(btrim(coalesce(company_org, ''))) as co, lower(btrim(coalesce(email, ''))) as e
         from org_contacts
        where org_id = $1 and archived_at is null
          and (lower(btrim(email)) = any($2::text[]) or lower(btrim(visitor_name)) = any($3::text[]))`,
      [orgId, emails, names]
    );
    for (const r of okRows(rows)) {
      const e = lower(r.parsed.email);
      if (e) {
        if (found.some((f) => f.e === e)) out.set(r.line, 'This email is already in the Org Database');
      } else if (found.some((f) => f.n === lower(r.parsed.visitorName) && f.co === lower(r.parsed.companyOrg))) {
        out.set(r.line, 'This name and company are already in the Org Database');
      }
    }
    return out;
  },
  async insert(c, orgId, _userId, v) {
    return (await insertOrgContact(c, orgId, v)).id;
  },
};

// ---------- Marketing ----------
const marketingRunner: KindRunner<MarketingField, CreateMarketingContentInput> = {
  spec: MARKETING_SPEC,
  needsPeople: true,
  async findDuplicates(c, orgId, rows) {
    const out = new Map<number, string>();
    const captions = okRows(rows).map((r) => lower(r.parsed.caption));
    if (!captions.length) return out;
    const { rows: found } = await c.query<{ p: string; d: string | null; cap: string }>(
      `select lower(btrim(coalesce(platform, ''))) as p, to_char(due_date, 'YYYY-MM-DD') as d, lower(btrim(coalesce(caption, ''))) as cap
         from marketing_content
        where org_id = $1 and archived_at is null and lower(btrim(coalesce(caption, ''))) = any($2::text[])`,
      [orgId, captions]
    );
    for (const r of okRows(rows)) {
      const hit = found.some((f) => f.p === lower(r.parsed.platform) && (f.d ?? '') === (r.parsed.dueDate ?? '') && f.cap === lower(r.parsed.caption));
      if (hit) out.set(r.line, 'Content with this platform, due date and caption is already in the calendar');
    }
    return out;
  },
  async insert(c, orgId, userId, v) {
    return (await createMarketingContentIn(c, orgId, v, userId)).id;
  },
};

const RUNNERS = {
  marketing: marketingRunner,
  partnerships: partnershipRunner,
  'org-contacts': orgContactRunner,
  cos: cosRunner,
} as const;

async function run<F extends string, T>(
  c: PoolClient, runner: KindRunner<F, T>, userId: string, orgId: string, csv: string, commit: boolean
): Promise<KindImportReport> {
  let people: Person[] = [];
  if (runner.needsPeople) {
    const res = await c.query<{ id: string; name: string; email: string }>(
      `select u.id, u.name, u.email
         from users u
         join org_memberships m on m.user_id = u.id and m.org_id = $1`,
      [orgId]
    );
    people = res.rows;
  }

  const parsed: KindParseResult<T> = readKindCsv(csv, runner.spec, people);
  if (parsed.fileError) {
    return { committed: false, fileError: parsed.fileError, total: 0, newCount: 0, duplicateCount: 0, errorCount: 0, createdIds: [], rows: [], ignoredHeadings: parsed.ignoredHeadings };
  }

  const duplicates = await runner.findDuplicates(c, orgId, parsed.rows);
  const report: ImportRowReport[] = [];
  const toCreate: T[] = [];
  for (const r of parsed.rows) {
    if (r.outcome === 'error' || !r.parsed) {
      report.push({ line: r.line, title: r.title, outcome: 'error', reasons: r.errors });
    } else if (duplicates.has(r.line)) {
      report.push({ line: r.line, title: r.title, outcome: 'duplicate', reasons: [duplicates.get(r.line)!] });
    } else {
      report.push({ line: r.line, title: r.title, outcome: 'new', reasons: [] });
      toCreate.push(r.parsed);
    }
  }

  const createdIds: string[] = [];
  if (commit) for (const value of toCreate) createdIds.push(await runner.insert(c, orgId, userId, value));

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
}

export async function importKindFromCsv(kind: ImportKind, userId: string, orgId: string, csv: string, commit: boolean): Promise<KindImportReport> {
  const runner = RUNNERS[kind];
  return withOrgContext(orgId, (c) => run(c, runner as KindRunner<string, unknown>, userId, orgId, csv, commit));
}
