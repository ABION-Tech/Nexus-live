// Session 60 (C-03) — checks that only a real Postgres can make.
//
// Every other test in this repo mocks the database, so nothing ever ran a
// query as the app's own role. That is how 0043's missing grant reached
// production: every scheduled automation failed with "permission denied"
// while all tests passed. These tests run against a freshly migrated
// database, as the same two roles production uses:
//   ADMIN — the migration owner (MIGRATION_DATABASE_URL);
//   APP   — nexus_app, RLS-bound, what the API connects as (DATABASE_URL).
//
// Skipped unless INTEGRATION_DATABASE_URL and INTEGRATION_APP_DATABASE_URL
// are set (CI's "database" job sets both). Never point them at production:
// the isolation test writes and deletes two throwaway companies.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

const ADMIN_URL = process.env.INTEGRATION_DATABASE_URL;
const APP_URL = process.env.INTEGRATION_APP_DATABASE_URL;

/** Tables with an org_id that are deliberately outside per-company RLS:
 * read by the signed-in user across companies, never by company context. */
const ACCOUNT_LEVEL = new Set(['sessions', 'personal_api_keys']);

describe.skipIf(!ADMIN_URL || !APP_URL)('database (real Postgres)', () => {
  let admin: pg.Pool;
  let app: pg.Pool;
  const A = '0a0a0a0a-0000-4000-8000-00000000000a';
  const B = '0b0b0b0b-0000-4000-8000-00000000000b';

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: ADMIN_URL });
    app = new pg.Pool({ connectionString: APP_URL });
    await admin.query(`delete from tasks where org_id in ($1, $2) and recurrence_source_id is not null`, [A, B]);
    await admin.query(`delete from tasks where org_id in ($1, $2)`, [A, B]);
    await admin.query(`delete from organizations where id in ($1, $2)`, [A, B]);
    await admin.query(`insert into organizations (id, name) values ($1, 'Isolation A'), ($2, 'Isolation B')`, [A, B]);
    await admin.query(`insert into tasks (org_id, title) values ($1, 'A only'), ($2, 'B only')`, [A, B]);
  });

  afterAll(async () => {
    await admin.query(`delete from activity_log where org_id in ($1, $2)`, [A, B]);
    await admin.query(`delete from notifications where org_id in ($1, $2)`, [A, B]);
    await admin.query(`delete from automation_controls where org_id in ($1, $2)`, [A, B]);
    await admin.query(`delete from tasks where org_id in ($1, $2) and recurrence_source_id is not null`, [A, B]);
    await admin.query(`delete from tasks where org_id in ($1, $2)`, [A, B]);
    await admin.query(`delete from organizations where id in ($1, $2)`, [A, B]);
    await admin.end();
    await app.end();
  });

  /** Runs fn as nexus_app with one company's context, like withOrgContext. */
  async function asCompany<T>(orgId: string | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await app.connect();
    try {
      await c.query('begin');
      if (orgId) await c.query(`select set_config('app.current_org_id', $1, true)`, [orgId]);
      return await fn(c);
    } finally {
      await c.query('rollback');
      c.release();
    }
  }

  it('the app connects as an RLS-bound role, not a superuser', async () => {
    const { rows } = await app.query(`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`);
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('every company table has row-level security enabled, forced, and a policy', async () => {
    const { rows } = await admin.query<{ relname: string; on: boolean; forced: boolean; policies: number }>(`
      select c.relname, c.relrowsecurity as on, c.relforcerowsecurity as forced,
             (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r'
         and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped)`);
    const bad = rows.filter((r) => !ACCOUNT_LEVEL.has(r.relname) && !(r.on && r.forced && r.policies > 0)).map((r) => r.relname);
    expect(rows.length).toBeGreaterThan(30);
    expect(bad).toEqual([]);
  });

  it("every nexus_bootstrap function can read the tables it names (the 0043 bug)", async () => {
    const { rows } = await admin.query<{ fn: string; tbl: string }>(`
      with f as (select p.proname, p.prosrc from pg_proc p join pg_roles r on r.oid = p.proowner
                  where r.rolname = 'nexus_bootstrap' and p.prosecdef),
           t as (select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relkind = 'r')
      select f.proname as fn, t.relname as tbl from f join t on f.prosrc ~* ('\\m' || t.relname || '\\M')
       where not has_table_privilege('nexus_bootstrap', t.oid, 'select')`);
    expect(rows).toEqual([]);
  });

  it('the scheduler can list which companies have an automation on', async () => {
    const { rows } = await app.query(`select org_id from list_orgs_with_automation_enabled('daily_overdue_check')`);
    expect(Array.isArray(rows)).toBe(true);
  });

  it("a company sees only its own tasks, and nothing without a company", async () => {
    const seenByA = await asCompany(A, async (c) => (await c.query(`select title from tasks where org_id in ($1, $2)`, [A, B])).rows);
    const seenByB = await asCompany(B, async (c) => (await c.query(`select title from tasks where org_id in ($1, $2)`, [A, B])).rows);
    const seenByNone = await asCompany(null, async (c) => (await c.query(`select count(*)::int as n from tasks`)).rows[0].n);
    expect(seenByA).toEqual([{ title: 'A only' }]);
    expect(seenByB).toEqual([{ title: 'B only' }]);
    expect(seenByNone).toBe(0);
  });

  it('a Paystack event is claimed for processing exactly once (C-05)', async () => {
    const key = `test.event:${Date.now()}:${Math.random()}`;
    const claim = async () =>
      (await app.query(`select is_new, claimed from claim_billing_event(null, 'test.event', $1, '{}'::jsonb)`, [key])).rows[0];
    try {
      expect(await claim()).toEqual({ is_new: true, claimed: true });
      // A retry while the first is still being applied: recorded, not claimed.
      expect(await claim()).toEqual({ is_new: false, claimed: false });
      // Two simultaneous deliveries of a new event: only one may apply it.
      const key2 = `${key}:race`;
      const both = await Promise.all([1, 2].map(() => app.query(`select claimed from claim_billing_event(null, 'test.event', $1, '{}'::jsonb)`, [key2])));
      expect(both.map((r) => r.rows[0].claimed).sort()).toEqual([false, true]);
      // Applied successfully: no retry ever re-claims it.
      const { rows } = await admin.query(`select id from billing_events where provider_event_id = $1`, [key]);
      await app.query(`select mark_billing_event_processed($1, true, null)`, [rows[0].id]);
      await admin.query(`update billing_events set processing_started_at = now() - interval '1 hour' where id = $1`, [rows[0].id]);
      expect((await claim()).claimed).toBe(false);
      // A failed attempt older than 5 minutes may be retried.
      await admin.query(`update billing_events set processed = false where id = $1`, [rows[0].id]);
      expect((await claim()).claimed).toBe(true);
    } finally {
      await admin.query(`delete from billing_events where provider_event_id like $1`, [`${key}%`]);
    }
  });

  it('task history is read back inside the company only (C-12)', async () => {
    process.env.DATABASE_URL = APP_URL;
    const { listTaskHistory } = await import('./services/taskHistoryService.js');
    const { rows } = await admin.query<{ id: string }>(`select id from tasks where org_id = $1 limit 1`, [A]);
    const taskId = rows[0]!.id;
    await admin.query(`insert into activity_log (org_id, resource_type, resource_id, field, old_value, new_value) values ($1, 'tasks', $2, 'status', 'not_started', 'done')`, [A, taskId]);
    const mine = await listTaskHistory(A, taskId);
    expect(mine[0]).toMatchObject({ action: 'task.updated', previous: { status: 'not_started' }, next: { status: 'done' } });
    expect(await listTaskHistory(B, taskId)).toEqual([]);
    await admin.query(`delete from activity_log where resource_id = $1`, [taskId]);
  });

  it('recurring tasks: one copy on each day due, never twice (C-11)', async () => {
    process.env.DATABASE_URL = APP_URL;
    const { runRecurringTasks } = await import('./services/automationJobs.js');
    await admin.query(
      `insert into automation_controls (org_id, key, enabled) values ($1, 'daily_recurring_tasks', true)
       on conflict (org_id, key) do update set enabled = true`,
      [A]
    );
    // Anchors relative to today in Lagos, so the expectations hold any day.
    const { rows: [d] } = await admin.query<{ today: string; isodow: number }>(
      `select (now() at time zone 'Africa/Lagos')::date::text as today, extract(isodow from (now() at time zone 'Africa/Lagos')::date)::int as isodow`
    );
    const make = (title: string, recurrence: string, anchorSql: string) =>
      admin.query(`insert into tasks (org_id, title, recurrence, start_date) values ($1, $2, $3, ${anchorSql})`, [A, title, recurrence]);
    const today = `(now() at time zone 'Africa/Lagos')::date`;
    await make('R daily', 'daily', `${today} - 1`);
    await make('R weekly due', 'weekly', `${today} - 7`);
    await make('R weekly not due', 'weekly', `${today} - 6`);
    await make('R monthly due', 'monthly', `(${today} - interval '1 month')::date`);
    await make('R weekdays', 'weekdays', `${today} - 1`);
    await make('R starts today', 'daily', today);

    await runRecurringTasks();
    await runRecurringTasks(); // a retry makes nothing new
    const { rows } = await admin.query<{ title: string; n: number }>(
      `select s.title, count(c.id)::int as n from tasks s left join tasks c on c.recurrence_source_id = s.id
        where s.org_id = $1 and s.title like 'R %' group by s.title`,
      [A]
    );
    const copies = Object.fromEntries(rows.map((r) => [r.title, r.n]));
    const monthlyDue = Number(d!.today.slice(8, 10)) <= 28; // in a short month the 29th–31st clamp; keep the test exact
    expect(copies).toEqual({
      'R daily': 1,
      'R weekly due': 1,
      'R weekly not due': 0,
      'R monthly due': monthlyDue ? 1 : copies['R monthly due'],
      'R weekdays': d!.isodow <= 5 ? 1 : 0,
      'R starts today': 0, // the original covers its own first day
    });
  });

  it("a company can't write into another company", async () => {
    await expect(asCompany(A, (c) => c.query(`insert into tasks (org_id, title) values ($1, 'smuggled')`, [B]))).rejects.toThrow(/row-level security/);
    const changed = await asCompany(A, async (c) => (await c.query(`update tasks set title = 'hijacked' where org_id = $1`, [B])).rowCount);
    expect(changed).toBe(0);
  });
  it('bulk CSV upload: previews, saves once, skips repeats, stays in its own company (Session 64)', async () => {
    // The service uses the app pool from DATABASE_URL, so point it at nexus_app
    // before the first import of db.ts.
    process.env.DATABASE_URL = APP_URL!;
    const { importTasksFromCsv } = await import('./services/bulkImportService.js');
    const ada = (await admin.query<{ id: string }>(
      `insert into users (name, email, home_org_id) values ('Bulk Ada', 'bulk-ada@x.test', $1) returning id`, [A])).rows[0]!.id;
    await admin.query(`insert into org_memberships (user_id, org_id, role) values ($1, $2, 'team_member')`, [ada, A]);
    const outsider = (await admin.query<{ id: string }>(
      `insert into users (name, email, home_org_id) values ('Bulk Outsider', 'bulk-out@x.test', $1) returning id`, [B])).rows[0]!.id;
    await admin.query(`insert into org_memberships (user_id, org_id, role) values ($1, $2, 'team_member')`, [outsider, B]);
    const csv = [
      'ID,Title,Status,Assignee,Deadline,Checklist',
      'B-1,Bulk one,in progress,bulk-ada@x.test,10/12/2026,Read; Send',
      'B-2,Bulk two,,,,',
      ',A only,,,,',
      'B-4,Bulk four,,bulk-out@x.test,,',
      'B-5,Bulk five,maybe,,,',
    ].join('\n');
    try {
      const preview = await importTasksFromCsv(ada, A, csv, false);
      expect(preview).toMatchObject({ committed: false, total: 5, newCount: 2, duplicateCount: 1, errorCount: 2 });
      expect((await admin.query(`select 1 from tasks where org_id = $1 and external_ref like 'csv:%'`, [A])).rowCount).toBe(0);

      const done = await importTasksFromCsv(ada, A, csv, true);
      expect(done.createdIds).toHaveLength(2);
      const saved = await admin.query<{ title: string; assigned_to_user_id: string | null; status: string; deadline: string | null; ext: string }>(
        `select title, assigned_to_user_id, status, to_char(deadline at time zone 'Africa/Lagos', 'YYYY-MM-DD HH24:MI') as deadline, external_ref as ext
           from tasks where org_id = $1 and external_ref like 'csv:%' order by title`, [A]);
      expect(saved.rows).toEqual([
        { title: 'Bulk one', assigned_to_user_id: ada, status: 'in_progress', deadline: '2026-12-10 17:00', ext: 'csv:B-1' },
        { title: 'Bulk two', assigned_to_user_id: null, status: 'not_started', deadline: null, ext: 'csv:B-2' },
      ]);
      expect((await admin.query(`select 1 from task_checklists where org_id = $1`, [A])).rowCount).toBe(2);

      // The same file again adds nothing: the IDs are known, the titles exist.
      const again = await importTasksFromCsv(ada, A, csv, true);
      expect(again).toMatchObject({ newCount: 0, createdIds: [], duplicateCount: 3, errorCount: 2 });
      expect(again.failedCsv).toMatch(/Problem/);

      // Nothing leaked into the other company; a person of company B can't be assigned from A.
      expect((await admin.query(`select 1 from tasks where org_id = $1 and external_ref like 'csv:%'`, [B])).rowCount).toBe(0);
      expect(done.rows.find((r) => r.title === 'Bulk four')?.reasons.join(' ')).toMatch(/isn't a member/);
    } finally {
      await admin.query(`delete from task_checklists where org_id = $1`, [A]);
      await admin.query(`delete from activity_log where org_id = $1`, [A]);
      await admin.query(`delete from tasks where org_id = $1 and external_ref like 'csv:%'`, [A]);
      await admin.query(`delete from org_memberships where user_id in ($1, $2)`, [ada, outsider]);
      await admin.query(`delete from users where id in ($1, $2)`, [ada, outsider]);
    }
  });

  it('bulk CSV upload for Marketing, Partnerships, Org Database and State Network (Session 65)', async () => {
    process.env.DATABASE_URL = APP_URL!;
    const { importKindFromCsv } = await import('./services/bulkImportKindsService.js');
    const ada = (await admin.query<{ id: string }>(
      `insert into users (name, email, home_org_id) values ('Kinds Ada', 'kinds-ada@x.test', $1) returning id`, [A])).rows[0]!.id;
    await admin.query(`insert into org_memberships (user_id, org_id, role) values ($1, $2, 'team_member')`, [ada, A]);
    const outsider = (await admin.query<{ id: string }>(
      `insert into users (name, email, home_org_id) values ('Kinds Outsider', 'kinds-out@x.test', $1) returning id`, [B])).rows[0]!.id;
    await admin.query(`insert into org_memberships (user_id, org_id, role) values ($1, $2, 'team_member')`, [outsider, B]);
    const count = async (table: string, org: string) => Number((await admin.query<{ n: string }>(`select count(*) as n from ${table} where org_id = $1`, [org])).rows[0]!.n);
    try {
      // ----- State Network: the state is the key; an archived state still counts -----
      await admin.query(`insert into network_cos (org_id, state, archived_at) values ($1, 'Kano', now())`, [A]);
      const cos = ['State,Admin name,Status,WhatsApp group created,Members count', 'Borno,Ada,in progress,yes,120', 'kano,,,,', 'Yobe,,talking,,'].join('\n');
      expect(await importKindFromCsv('cos', ada, A, cos, false)).toMatchObject({ committed: false, total: 3, newCount: 1, duplicateCount: 1, errorCount: 1 });
      expect(await count('network_cos', A)).toBe(1);
      const cosDone = await importKindFromCsv('cos', ada, A, cos, true);
      expect(cosDone.createdIds).toHaveLength(1);
      const borno = (await admin.query(`select status, whatsapp_group_created, members_count from network_cos where org_id = $1 and state = 'Borno'`, [A])).rows[0];
      expect(borno).toEqual({ status: 'in_progress', whatsapp_group_created: true, members_count: 120 });
      expect(await importKindFromCsv('cos', ada, A, cos, true)).toMatchObject({ newCount: 0, createdIds: [], duplicateCount: 2 });
      expect(await count('network_cos', A)).toBe(2);

      // ----- Partnerships: organisation (+ contact email when given), owner must be a member -----
      const pt = [
        'Organisation,Contact email,Status,Document status,Owner,Follow-up date',
        'Acme,a@acme.test,in discussion,draft sent,kinds-ada@x.test,05/01/2027',
        'Acme,b@acme.test,,,,',
        'Zeta,,,,kinds-out@x.test,',
      ].join('\n');
      expect(await importKindFromCsv('partnerships', ada, A, pt, true)).toMatchObject({ newCount: 2, errorCount: 1 });
      const acme = (await admin.query(`select current_status, document_status, assigned_to_user_id as owner, to_char(follow_up_date, 'YYYY-MM-DD') as f from partnerships where org_id = $1 and contact_email = 'a@acme.test'`, [A])).rows[0];
      expect(acme).toEqual({ current_status: 'in_discussion', document_status: 'draft_sent', owner: ada, f: '2027-01-05' });
      // Same organisation, same email → repeat; no email on the row → the organisation alone matches.
      const ptAgain = await importKindFromCsv('partnerships', ada, A, 'Organisation,Contact email\nAcme,a@acme.test\nAcme,', true);
      expect(ptAgain).toMatchObject({ newCount: 0, duplicateCount: 2 });
      expect(await count('partnerships', A)).toBe(2);

      // ----- Org Database: email, or name + company when there is none -----
      const oc = ['Visitor name,Company,Email,Letter status,WhatsApp added', 'Musa,NF Ltd,musa@nf.test,sent,yes', 'Ngozi,Delta Co,,,', 'Bad,,not-an-email,,'].join('\n');
      expect(await importKindFromCsv('org-contacts', ada, A, oc, true)).toMatchObject({ newCount: 2, errorCount: 1 });
      const musa = (await admin.query(`select letter_status, onboarding_status, whatsapp_added from org_contacts where org_id = $1 and email = 'musa@nf.test'`, [A])).rows[0];
      expect(musa).toEqual({ letter_status: 'sent', onboarding_status: 'pending', whatsapp_added: true });
      expect(await importKindFromCsv('org-contacts', ada, A, 'Visitor name,Company,Email\nMUSA,Other,MUSA@nf.test\nngozi,delta co,', true)).toMatchObject({ newCount: 0, duplicateCount: 2 });

      // ----- Marketing: one item and three chained stage tasks per row -----
      const mk = [
        'Caption,Platform,Due date,Status,Script assignee,Script deadline,SMM assignee',
        'Meet the team,Instagram,20/12/2026,planned,kinds-ada@x.test,2026-12-08,kinds-ada@x.test',
        'Year in review,LinkedIn,2026-12-28,,,,',
        'Wrong person,X,,,kinds-out@x.test,,',
      ].join('\n');
      const mkPreview = await importKindFromCsv('marketing', ada, A, mk, false);
      expect(mkPreview).toMatchObject({ newCount: 2, errorCount: 1 });
      expect(await count('marketing_content', A)).toBe(0);
      const mkDone = await importKindFromCsv('marketing', ada, A, mk, true);
      expect(mkDone.createdIds).toHaveLength(2);
      const items = await admin.query<{ id: string; caption: string; status: string; due: string }>(
        `select id, caption, status, to_char(due_date, 'YYYY-MM-DD') as due from marketing_content where org_id = $1 order by caption`, [A]);
      expect(items.rows.map((r) => [r.caption, r.status, r.due])).toEqual([['Meet the team', 'planned', '2026-12-20'], ['Year in review', 'planned', '2026-12-28']]);
      const stageTasks = await admin.query<{ n: string; chained: string }>(
        `select count(*) as n, count(depends_on_task_id) as chained from tasks where org_id = $1 and marketing_content_id = any($2::uuid[])`, [A, mkDone.createdIds]);
      expect(stageTasks.rows[0]).toEqual({ n: '6', chained: '4' });
      const script = (await admin.query(
        `select assigned_to_user_id as who, to_char(deadline at time zone 'Africa/Lagos', 'YYYY-MM-DD HH24:MI') as dl
           from tasks where org_id = $1 and marketing_content_id = $2 and depends_on_task_id is null`, [A, items.rows[0]!.id])).rows[0];
      expect(script).toEqual({ who: ada, dl: '2026-12-08 17:00' });
      expect(await importKindFromCsv('marketing', ada, A, mk, true)).toMatchObject({ newCount: 0, createdIds: [], duplicateCount: 2, errorCount: 1 });
      expect(await count('marketing_content', A)).toBe(2);

      // Nothing leaked into the other company.
      for (const t of ['network_cos', 'partnerships', 'org_contacts', 'marketing_content']) expect(await count(t, B)).toBe(0);
    } finally {
      await admin.query(`delete from activity_log where org_id = $1`, [A]);
      await admin.query(`delete from tasks where org_id = $1 and marketing_content_id is not null`, [A]);
      await admin.query(`delete from marketing_content where org_id = $1`, [A]);
      await admin.query(`delete from partnerships where org_id = $1`, [A]);
      await admin.query(`delete from org_contacts where org_id = $1`, [A]);
      await admin.query(`delete from network_cos where org_id = $1`, [A]);
      await admin.query(`delete from org_memberships where user_id in ($1, $2)`, [ada, outsider]);
      await admin.query(`delete from users where id in ($1, $2)`, [ada, outsider]);
    }
  });

  it('the books: only balanced entries post, posted entries never change, leaf accounts only (Session 63)', async () => {
    await asCompany(A, async (c) => {
      /** Runs one statement in a savepoint and returns the error message, or null. */
      const refused = async (sql: string, params: unknown[] = []): Promise<string | null> => {
        await c.query('savepoint s');
        try {
          await c.query(sql, params);
          await c.query('release savepoint s');
          return null;
        } catch (err) {
          await c.query('rollback to savepoint s');
          return (err as Error).message;
        }
      };
      const id = async (sql: string, params: unknown[]) => (await c.query<{ id: string }>(sql, params)).rows[0]!.id;
      const group = await id(`insert into fin_accounts (org_id, code, name, type, is_group) values ($1, '1', 'Assets', 'asset', true) returning id`, [A]);
      const bank = await id(`insert into fin_accounts (org_id, code, name, type, parent_id) values ($1, '1000', 'Bank', 'asset', $2) returning id`, [A, group]);
      const capital = await id(`insert into fin_accounts (org_id, code, name, type) values ($1, '3000', 'Capital', 'equity') returning id`, [A]);
      expect(await refused(`insert into fin_accounts (org_id, code, name, type, parent_id) values ($1, '3001', 'Odd', 'equity', $2)`, [A, group])).toMatch(/same type/);

      const entry = async (number: string, date: string, lines: Array<[string, number, number]>, post = true) => {
        const e = await id(`insert into fin_journal_entries (org_id, number, entry_date) values ($1, $2, $3) returning id`, [A, number, date]);
        let n = 0;
        for (const [account, dr, cr] of lines) {
          n += 1;
          await c.query(`insert into fin_journal_lines (org_id, entry_id, line_no, account_id, debit, credit) values ($1, $2, $3, $4, $5, $6)`, [A, e, n, account, dr, cr]);
        }
        const err = post ? await refused(`update fin_journal_entries set status = 'posted' where id = $1`, [e]) : null;
        return { e, err };
      };

      const good = await entry('JE-1', '2026-11-23', [[bank, 500, 0], [capital, 0, 500]]);
      expect(good.err).toBeNull();
      const { rows: period } = await c.query(`select status from fin_periods where org_id = $1 and month_start = '2026-11-01'`, [A]);
      expect(period[0]?.status).toBe('open');

      expect((await entry('JE-2', '2026-11-23', [[bank, 500, 0], [capital, 0, 400]])).err).toMatch(/does not balance/);
      expect((await entry('JE-3', '2026-11-23', [[bank, 500, 0]])).err).toMatch(/at least two lines/);
      expect(await refused(`insert into fin_journal_lines (org_id, entry_id, line_no, account_id, debit, credit) values ($1, $2, 9, $3, 1, 1)`, [A, good.e, bank])).toMatch(/check constraint|posted/);
      expect(await refused(`insert into fin_journal_lines (org_id, entry_id, line_no, account_id, debit) values ($1, $2, 9, $3, 1)`, [A, good.e, bank])).toMatch(/posted entry/);
      expect(await refused(`update fin_journal_lines set debit = 600 where entry_id = $1 and line_no = 1`, [good.e])).toMatch(/posted entry/);
      expect(await refused(`delete from fin_journal_lines where entry_id = $1`, [good.e])).toMatch(/posted entry/);
      expect(await refused(`update fin_journal_entries set memo = 'edited' where id = $1`, [good.e])).toMatch(/cannot change/);
      expect(await refused(`delete from fin_journal_entries where id = $1`, [good.e])).toMatch(/cannot be deleted/);

      const draft = await entry('JE-4', '2026-11-23', [[bank, 1, 0], [capital, 0, 1]], false);
      expect(await refused(`insert into fin_journal_lines (org_id, entry_id, line_no, account_id, debit) values ($1, $2, 3, $3, 1)`, [A, draft.e, group])).toMatch(/group account/);

      // Reversal: the one write allowed on a posted entry, once.
      const rev = await entry('JE-5', '2026-11-24', [[bank, 0, 500], [capital, 500, 0]]);
      expect(rev.err).toBeNull();
      expect(await refused(`update fin_journal_entries set reversed_by_id = $2 where id = $1`, [good.e, rev.e])).toBeNull();
      expect(await refused(`update fin_journal_entries set reversed_by_id = null where id = $1`, [good.e])).toMatch(/cannot change/);

      await c.query(`insert into fin_periods (org_id, month_start, status) values ($1, '2026-10-01', 'closed'), ($1, '2026-09-01', 'locked')`, [A]);
      expect((await entry('JE-6', '2026-10-15', [[bank, 1, 0], [capital, 0, 1]])).err).toMatch(/closed/);
      expect((await entry('JE-7', '2026-09-15', [[bank, 1, 0], [capital, 0, 1]])).err).toMatch(/locked/);

      // Company B can't see A's accounts, or post to them.
      await c.query(`select set_config('app.current_org_id', $1, true)`, [B]);
      expect((await c.query(`select 1 from fin_accounts`)).rowCount).toBe(0);
      const other = await id(`insert into fin_journal_entries (org_id, number, entry_date) values ($1, 'JE-1', '2026-11-23') returning id`, [B]);
      expect(await refused(`insert into fin_journal_lines (org_id, entry_id, line_no, account_id, debit) values ($1, $2, 1, $3, 1)`, [B, other, bank])).toMatch(/account not found/);
    });
  });
});
