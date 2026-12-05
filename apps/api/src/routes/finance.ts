// Session 63 — Finance, Phase 1: the books. /api/v1/finance.
//
// Permissions use the existing grants under a new resource, `finance`
// (PRD "Permissions, security and audit"). Leaders hold every grant, as
// everywhere else in NEXUS.
//   finance.read    summary, accounts, journals, periods, settings, reports
//   finance.create  set up the books, add accounts and departments, post
//                   and reverse journals
//   finance.update  edit accounts, departments, settings, open/close periods
// Listing departments needs only a signed-in member: tasks and requests
// (Phase 2) pick from it.
//
// An admin viewing as someone (impersonation) can read but never write
// here: nothing posted to the books should carry the wrong person's name.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasPermission, type PermissionAction } from '../plugins/rbac.js';
import { logOrgActionSafely } from '../services/auditLogService.js';
import {
  FinanceError,
  createAccount,
  createDepartment,
  createJournal,
  getBalanceSheet,
  getGeneralLedger,
  getJournal,
  getProfitAndLoss,
  getSettings,
  getSummary,
  getTrialBalance,
  listAccounts,
  listDepartments,
  listJournals,
  listPeriods,
  reverseJournal,
  seedChart,
  setPeriodStatus,
  todayLagos,
  updateAccount,
  updateDepartment,
  updateSettings,
} from '../services/financeService.js';
import { JournalInputError, isIsoDate } from '../services/financeReports.js';
import type { FinPeriodStatus, FinReportFilter } from '@nexus/shared';

const ERROR_STATUS: Record<FinanceError['code'], number> = {
  not_found: 404,
  invalid: 400,
  rejected: 422,
  conflict: 409,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function allowed(req: FastifyRequest, reply: FastifyReply, action: PermissionAction): Promise<boolean> {
  const user = req.sessionUser!;
  if (action !== 'read' && user.impersonatedBy) {
    reply.status(403).send({ error: 'impersonating', message: 'Finance changes cannot be made while viewing as someone else.' });
    return false;
  }
  if (!(await hasPermission(user, 'finance', action))) {
    reply.status(403).send({ error: 'forbidden', message: `Missing '${action}' permission on 'finance'.` });
    return false;
  }
  return true;
}

function sendError(reply: FastifyReply, err: unknown): void {
  if (err instanceof FinanceError) {
    reply.status(ERROR_STATUS[err.code]).send({ error: err.code, message: err.message });
    return;
  }
  if (err instanceof JournalInputError) {
    reply.status(400).send({ error: 'invalid', message: err.message });
    return;
  }
  throw err;
}

function audit(req: FastifyRequest, action: string, resourceType: string, resourceId: string | undefined, values: { previousValue?: unknown; newValue?: unknown }) {
  const user = req.sessionUser!;
  return logOrgActionSafely(user.orgId, {
    userId: user.userId,
    action,
    resourceType,
    resourceId,
    result: 'success',
    sessionId: user.sessionId,
    ...values,
  });
}

function filterFrom(q: Record<string, string | undefined>): FinReportFilter | string {
  const filter: FinReportFilter = {};
  if (q.departmentId) {
    if (!UUID.test(q.departmentId)) return 'departmentId must be an id.';
    filter.departmentId = q.departmentId;
  }
  if (q.projectId) {
    if (!UUID.test(q.projectId)) return 'projectId must be an id.';
    filter.projectId = q.projectId;
  }
  if (q.business) filter.business = q.business;
  return filter;
}

function yearStart(today: string): string {
  return `${today.slice(0, 4)}-01-01`;
}

export async function registerFinanceRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.requireAuth);

  // ---- summary and settings -------------------------------------------
  app.get('/summary', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    reply.send(await getSummary(req.sessionUser!.orgId));
  });

  app.get('/settings', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    reply.send(await getSettings(req.sessionUser!.orgId));
  });

  app.patch('/settings', async (req, reply) => {
    if (!(await allowed(req, reply, 'update'))) return;
    const body = (req.body ?? {}) as { fiscalYearStartMonth?: number; vatRateBp?: number | null; whtRateBp?: number | null };
    try {
      const before = await getSettings(req.sessionUser!.orgId);
      const after = await updateSettings(req.sessionUser!.orgId, body);
      await audit(req, 'finance.settings.update', 'fin_settings', undefined, { previousValue: before, newValue: after });
      reply.send(after);
    } catch (err) {
      sendError(reply, err);
    }
  });

  // ---- chart of accounts ----------------------------------------------
  app.get('/accounts', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    reply.send({ accounts: await listAccounts(req.sessionUser!.orgId) });
  });

  app.post('/accounts/seed', async (req, reply) => {
    if (!(await allowed(req, reply, 'create'))) return;
    try {
      const result = await seedChart(req.sessionUser!.orgId);
      await audit(req, 'finance.chart.seed', 'fin_accounts', undefined, { newValue: result });
      reply.send(result);
    } catch (err) {
      sendError(reply, err);
    }
  });

  app.post('/accounts', async (req, reply) => {
    if (!(await allowed(req, reply, 'create'))) return;
    try {
      const account = await createAccount(req.sessionUser!.orgId, (req.body ?? {}) as never);
      await audit(req, 'finance.account.create', 'fin_account', account.id, { newValue: account });
      reply.status(201).send(account);
    } catch (err) {
      sendError(reply, err);
    }
  });

  app.patch('/accounts/:id', async (req, reply) => {
    if (!(await allowed(req, reply, 'update'))) return;
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return reply.status(404).send({ error: 'not_found', message: 'Account not found.' });
    try {
      const { before, after } = await updateAccount(req.sessionUser!.orgId, id, (req.body ?? {}) as never);
      await audit(req, 'finance.account.update', 'fin_account', id, { previousValue: before, newValue: after });
      reply.send(after);
    } catch (err) {
      sendError(reply, err);
    }
  });

  // ---- departments ----------------------------------------------------
  app.get('/departments', async (req, reply) => {
    reply.send({ departments: await listDepartments(req.sessionUser!.orgId) });
  });

  app.post('/departments', async (req, reply) => {
    if (!(await allowed(req, reply, 'create'))) return;
    try {
      const department = await createDepartment(req.sessionUser!.orgId, (req.body ?? {}) as never);
      await audit(req, 'finance.department.create', 'department', department.id, { newValue: department });
      reply.status(201).send(department);
    } catch (err) {
      sendError(reply, err);
    }
  });

  app.patch('/departments/:id', async (req, reply) => {
    if (!(await allowed(req, reply, 'update'))) return;
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return reply.status(404).send({ error: 'not_found', message: 'Department not found.' });
    try {
      const { before, after } = await updateDepartment(req.sessionUser!.orgId, id, (req.body ?? {}) as never);
      await audit(req, 'finance.department.update', 'department', id, { previousValue: before, newValue: after });
      reply.send(after);
    } catch (err) {
      sendError(reply, err);
    }
  });

  // ---- periods --------------------------------------------------------
  app.get('/periods', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    reply.send({ periods: await listPeriods(req.sessionUser!.orgId) });
  });

  app.put('/periods/:monthStart', async (req, reply) => {
    if (!(await allowed(req, reply, 'update'))) return;
    const { monthStart } = req.params as { monthStart: string };
    const { status } = (req.body ?? {}) as { status?: FinPeriodStatus };
    try {
      const period = await setPeriodStatus(req.sessionUser!.orgId, monthStart, status as FinPeriodStatus, req.sessionUser!.userId);
      await audit(req, 'finance.period.set', 'fin_period', undefined, { newValue: period });
      reply.send(period);
    } catch (err) {
      sendError(reply, err);
    }
  });

  // ---- journals -------------------------------------------------------
  app.get('/journals', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    const q = req.query as { from?: string; to?: string; accountId?: string; limit?: string; offset?: string };
    if ((q.from && !isIsoDate(q.from)) || (q.to && !isIsoDate(q.to))) {
      return reply.status(400).send({ error: 'invalid', message: 'from and to must be dates (YYYY-MM-DD).' });
    }
    if (q.accountId && !UUID.test(q.accountId)) return reply.status(400).send({ error: 'invalid', message: 'accountId must be an id.' });
    reply.send(
      await listJournals(req.sessionUser!.orgId, {
        from: q.from,
        to: q.to,
        accountId: q.accountId,
        limit: q.limit ? Number(q.limit) || undefined : undefined,
        offset: q.offset ? Number(q.offset) || undefined : undefined,
      })
    );
  });

  app.get('/journals/:id', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    const { id } = req.params as { id: string };
    const entry = UUID.test(id) ? await getJournal(req.sessionUser!.orgId, id) : null;
    if (!entry) return reply.status(404).send({ error: 'not_found', message: 'Entry not found.' });
    reply.send(entry);
  });

  app.post('/journals', async (req, reply) => {
    if (!(await allowed(req, reply, 'create'))) return;
    try {
      const entry = await createJournal(req.sessionUser!.orgId, req.sessionUser!.userId, (req.body ?? undefined) as never);
      await audit(req, 'finance.journal.post', 'fin_journal_entry', entry.id, { newValue: entry });
      reply.status(201).send(entry);
    } catch (err) {
      sendError(reply, err);
    }
  });

  app.post('/journals/:id/reverse', async (req, reply) => {
    if (!(await allowed(req, reply, 'create'))) return;
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return reply.status(404).send({ error: 'not_found', message: 'Entry not found.' });
    const body = (req.body ?? {}) as { entryDate?: string; memo?: string };
    try {
      const entry = await reverseJournal(req.sessionUser!.orgId, req.sessionUser!.userId, id, body);
      await audit(req, 'finance.journal.reverse', 'fin_journal_entry', entry.id, { newValue: { reverses: id, entry } });
      reply.status(201).send(entry);
    } catch (err) {
      sendError(reply, err);
    }
  });

  // ---- reports --------------------------------------------------------
  app.get('/reports/trial-balance', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    const q = req.query as Record<string, string | undefined>;
    const asOf = q.asOf ?? todayLagos();
    if (!isIsoDate(asOf)) return reply.status(400).send({ error: 'invalid', message: 'asOf must be a date (YYYY-MM-DD).' });
    const filter = filterFrom(q);
    if (typeof filter === 'string') return reply.status(400).send({ error: 'invalid', message: filter });
    reply.send(await getTrialBalance(req.sessionUser!.orgId, asOf, filter));
  });

  app.get('/reports/profit-and-loss', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    const q = req.query as Record<string, string | undefined>;
    const to = q.to ?? todayLagos();
    const from = q.from ?? yearStart(to);
    if (!isIsoDate(from) || !isIsoDate(to) || from > to) return reply.status(400).send({ error: 'invalid', message: 'from and to must be dates (YYYY-MM-DD), from not after to.' });
    const filter = filterFrom(q);
    if (typeof filter === 'string') return reply.status(400).send({ error: 'invalid', message: filter });
    reply.send(await getProfitAndLoss(req.sessionUser!.orgId, from, to, filter));
  });

  app.get('/reports/balance-sheet', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    const q = req.query as Record<string, string | undefined>;
    const asOf = q.asOf ?? todayLagos();
    if (!isIsoDate(asOf)) return reply.status(400).send({ error: 'invalid', message: 'asOf must be a date (YYYY-MM-DD).' });
    const filter = filterFrom(q);
    if (typeof filter === 'string') return reply.status(400).send({ error: 'invalid', message: filter });
    reply.send(await getBalanceSheet(req.sessionUser!.orgId, asOf, filter));
  });

  app.get('/reports/ledger/:accountId', async (req, reply) => {
    if (!(await allowed(req, reply, 'read'))) return;
    const { accountId } = req.params as { accountId: string };
    const q = req.query as Record<string, string | undefined>;
    const to = q.to ?? todayLagos();
    const from = q.from ?? yearStart(to);
    if (!isIsoDate(from) || !isIsoDate(to) || from > to) return reply.status(400).send({ error: 'invalid', message: 'from and to must be dates (YYYY-MM-DD), from not after to.' });
    if (!UUID.test(accountId)) return reply.status(404).send({ error: 'not_found', message: 'Account not found.' });
    try {
      reply.send(await getGeneralLedger(req.sessionUser!.orgId, accountId, from, to));
    } catch (err) {
      sendError(reply, err);
    }
  });
}
