// Session 64 — POST /api/v1/import/tasks: who may upload, preview vs commit.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const LEADER = { sessionId: 's1', userId: 'u-lead', orgId: 'o1', role: 'leader', name: 'Lead', email: 'l@x.test' };
const MEMBER = { sessionId: 's2', userId: 'u-mem', orgId: 'o1', role: 'team_member', name: 'Mem', email: 'm@x.test' };
const VIEWING_AS = { ...LEADER, sessionId: 's3', impersonatedBy: { impersonationId: 'i1', actorUserId: 'u-admin', actorName: 'Admin', mode: 'write', startedAt: 'x' } };
const SESSIONS: Record<string, unknown> = { lead: LEADER, mem: MEMBER, imp: VIEWING_AS };

vi.mock('../services/sessionService.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../services/sessionService.js');
  return { ...actual, verifySession: vi.fn(async (t: string) => SESSIONS[t] ?? null) };
});
vi.mock('../plugins/rbac.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../plugins/rbac.js');
  return { ...actual, hasPermission: vi.fn(async (u: { role: string }) => u.role === 'leader') };
});
vi.mock('../services/auditLogService.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../services/auditLogService.js');
  return { ...actual, logOrgActionSafely: vi.fn(async () => undefined) };
});
vi.mock('../services/bulkImportService.js', () => ({
  importTasksFromCsv: vi.fn(async (_u: string, _o: string, _csv: string, commit: boolean) => ({
    committed: commit, total: 2, newCount: 1, duplicateCount: 0, errorCount: 1, createdIds: commit ? ['t1'] : [], rows: [], ignoredHeadings: [],
  })),
}));

import { importTasksFromCsv } from '../services/bulkImportService.js';
import { logOrgActionSafely } from '../services/auditLogService.js';

describe('Session 64 — bulk upload route', () => {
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
  const post = (who: string | null, payload: unknown) =>
    app.inject({ method: 'POST', url: '/api/v1/import/tasks', cookies: who ? { nexus_session: who } : {}, payload: payload as object });

  it('needs a signed-in person', async () => {
    expect((await post(null, { csv: 'Title\nX' })).statusCode).toBe(401);
    expect(importTasksFromCsv).not.toHaveBeenCalled();
  });

  it('refuses someone who may not create tasks', async () => {
    expect((await post('mem', { csv: 'Title\nX' })).statusCode).toBe(403);
    expect(importTasksFromCsv).not.toHaveBeenCalled();
  });

  it('needs the file text', async () => {
    expect((await post('lead', {})).statusCode).toBe(400);
    expect((await post('lead', { csv: '   ' })).statusCode).toBe(400);
    expect((await post('lead', { csv: 123 })).statusCode).toBe(400);
  });

  it("a preview checks the rows but doesn't save or log", async () => {
    const res = await post('lead', { csv: 'Title\nX' });
    expect(res.statusCode).toBe(200);
    expect(importTasksFromCsv).toHaveBeenCalledWith('u-lead', 'o1', 'Title\nX', false);
    expect(res.json().committed).toBe(false);
    expect(logOrgActionSafely).not.toHaveBeenCalled();
  });

  it('a commit saves into the session company and is audited', async () => {
    const res = await post('lead', { csv: 'Title\nX', commit: true });
    expect(res.statusCode).toBe(200);
    expect(importTasksFromCsv).toHaveBeenCalledWith('u-lead', 'o1', 'Title\nX', true);
    expect(logOrgActionSafely).toHaveBeenCalledWith('o1', expect.objectContaining({ action: 'tasks.bulk_import', metadata: expect.objectContaining({ created: 1, errors: 1 }) }));
  });

  it('an admin viewing as someone can preview but not commit', async () => {
    expect((await post('imp', { csv: 'Title\nX' })).statusCode).toBe(200);
    expect((await post('imp', { csv: 'Title\nX', commit: true })).statusCode).toBe(403);
  });
});
