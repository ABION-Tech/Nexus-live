// Session 63 — /api/v1/finance: who may read, write and post.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const LEADER = { sessionId: 's1', userId: 'u-lead', orgId: 'o1', role: 'leader', name: 'Lead', email: 'l@x.test' };
const MEMBER = { sessionId: 's2', userId: 'u-mem', orgId: 'o1', role: 'team_member', name: 'Mem', email: 'm@x.test' };
const READER = { sessionId: 's3', userId: 'u-read', orgId: 'o1', role: 'team_member', name: 'Reader', email: 'r@x.test' };
const VIEWING_AS = {
  ...LEADER,
  sessionId: 's4',
  impersonatedBy: { impersonationId: 'i1', actorUserId: 'u-admin', actorName: 'Admin', mode: 'write', startedAt: 'x' },
};
const SESSIONS: Record<string, unknown> = { lead: LEADER, mem: MEMBER, read: READER, imp: VIEWING_AS };

vi.mock('../services/sessionService.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../services/sessionService.js');
  return { ...actual, verifySession: vi.fn(async (t: string) => SESSIONS[t] ?? null) };
});
vi.mock('../plugins/rbac.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../plugins/rbac.js');
  return {
    ...actual,
    hasPermission: vi.fn(async (u: { role: string; userId: string }, resource: string, action: string) =>
      u.role === 'leader' || (u.userId === 'u-read' && resource === 'finance' && action === 'read')
    ),
  };
});
vi.mock('../services/auditLogService.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../services/auditLogService.js');
  return { ...actual, logOrgActionSafely: vi.fn(async () => undefined) };
});
vi.mock('../services/financeService.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../services/financeService.js');
  const entry = { id: 'e1', number: 'JE-0001', entryDate: '2026-11-23', memo: '', sourceKind: 'manual', status: 'posted', total: 100 };
  return {
    ...actual,
    getSummary: vi.fn(async () => ({ chartSeeded: true, bank: 0 })),
    listDepartments: vi.fn(async () => []),
    createJournal: vi.fn(async () => entry),
    reverseJournal: vi.fn(async () => ({ ...entry, id: 'e2', number: 'JE-0002', reversesId: 'e1' })),
    getTrialBalance: vi.fn(async () => ({ asOf: '2026-11-23', rows: [], totalDebit: 0, totalCredit: 0, balanced: true })),
    getProfitAndLoss: vi.fn(async () => ({})),
  };
});

import { createJournal, getProfitAndLoss, getTrialBalance, reverseJournal } from '../services/financeService.js';
import { logOrgActionSafely } from '../services/auditLogService.js';

const E1 = '11111111-1111-4111-8111-111111111111';

describe('Session 63 — finance routes', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    process.env.COOKIE_SECRET = 'test-secret';
    const { buildServer } = await import('../server.js');
    app = buildServer({ logger: false });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    vi.clearAllMocks();
  });

  const as = (who: string) => ({ cookies: { nexus_session: who } });
  const journal = {
    entryDate: '2026-11-23',
    lines: [
      { accountId: 'a1', debit: 100 },
      { accountId: 'a2', credit: 100 },
    ],
  };

  it('needs a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/summary' })).statusCode).toBe(401);
  });

  it('a member without a finance grant sees no books, but can list departments', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/summary', ...as('mem') })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/reports/trial-balance', ...as('mem') })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/departments', ...as('mem') })).statusCode).toBe(200);
  });

  it('finance.read can read reports but not post', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/summary', ...as('read') })).statusCode).toBe(200);
    const post = await app.inject({ method: 'POST', url: '/api/v1/finance/journals', payload: journal, ...as('read') });
    expect(post.statusCode).toBe(403);
    expect(createJournal).not.toHaveBeenCalled();
  });

  it('a leader posts a journal, and it is written to the audit log', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/finance/journals', payload: journal, ...as('lead') });
    expect(res.statusCode).toBe(201);
    expect(createJournal).toHaveBeenCalledWith('o1', 'u-lead', journal);
    expect(logOrgActionSafely).toHaveBeenCalledWith('o1', expect.objectContaining({ action: 'finance.journal.post', resourceId: 'e1' }));
  });

  it('an unbalanced journal is refused with a clear message (real validation)', async () => {
    vi.mocked(createJournal).mockImplementationOnce(async (...args) => {
      const actual = await vi.importActual<typeof import('../services/financeReports.js')>('../services/financeReports.js');
      actual.validateJournal(args[2]);
      throw new Error('unreachable');
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/finance/journals',
      payload: { ...journal, lines: [{ accountId: 'a1', debit: 100 }, { accountId: 'a2', credit: 90 }] },
      ...as('lead'),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/must be equal/);
  });

  it('nobody can post or reverse while viewing as someone else', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/v1/finance/journals', payload: journal, ...as('imp') })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/v1/finance/journals/${E1}/reverse`, ...as('imp') })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/summary', ...as('imp') })).statusCode).toBe(200);
    expect(reverseJournal).not.toHaveBeenCalled();
  });

  it('reverse calls the service with the entry id', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/v1/finance/journals/${E1}/reverse`, payload: { entryDate: '2026-11-24' }, ...as('lead') });
    expect(res.statusCode).toBe(201);
    expect(reverseJournal).toHaveBeenCalledWith('o1', 'u-lead', E1, { entryDate: '2026-11-24' });
  });

  it('reports check their dates and pass filters through', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/reports/trial-balance?asOf=2026-02-30', ...as('lead') })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/reports/profit-and-loss?from=2026-12-01&to=2026-11-01', ...as('lead') })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/v1/finance/reports/trial-balance?departmentId=nope', ...as('lead') })).statusCode).toBe(400);
    await app.inject({ method: 'GET', url: `/api/v1/finance/reports/trial-balance?asOf=2026-11-30&departmentId=${E1}`, ...as('lead') });
    expect(getTrialBalance).toHaveBeenCalledWith('o1', '2026-11-30', { departmentId: E1 });
    await app.inject({ method: 'GET', url: '/api/v1/finance/reports/profit-and-loss?to=2026-11-30', ...as('lead') });
    expect(getProfitAndLoss).toHaveBeenCalledWith('o1', '2026-01-01', '2026-11-30', {});
  });
});
