// Session 65 — POST /api/v1/import/{marketing,partnerships,org-contacts,cos}:
// each follows its own screen's create grant, previews without saving,
// audits a commit, and refuses a commit while viewing as someone else.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const LEADER = { sessionId: 's1', userId: 'u-lead', orgId: 'o1', role: 'leader', name: 'Lead', email: 'l@x.test' };
const VIEWING_AS = { ...LEADER, sessionId: 's3', impersonatedBy: { impersonationId: 'i1', actorUserId: 'u-admin', actorName: 'Admin', mode: 'write', startedAt: 'x' } };
const SESSIONS: Record<string, unknown> = { lead: LEADER, imp: VIEWING_AS };
// Which grants the signed-in person has, so each route's own resource is what decides.
const GRANTED = new Set<string>();

vi.mock('../services/sessionService.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../services/sessionService.js');
  return { ...actual, verifySession: vi.fn(async (t: string) => SESSIONS[t] ?? null) };
});
vi.mock('../plugins/rbac.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../plugins/rbac.js');
  return { ...actual, hasPermission: vi.fn(async (_u: unknown, resource: string, action: string) => GRANTED.has(`${resource}:${action}`)) };
});
vi.mock('../services/auditLogService.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../services/auditLogService.js');
  return { ...actual, logOrgActionSafely: vi.fn(async () => undefined) };
});
vi.mock('../services/bulkImportKindsService.js', () => ({
  importKindFromCsv: vi.fn(async (_k: string, _u: string, _o: string, _csv: string, commit: boolean) => ({
    committed: commit, total: 2, newCount: 1, duplicateCount: 1, errorCount: 0, createdIds: commit ? ['x1'] : [], rows: [], ignoredHeadings: [],
  })),
}));

import { importKindFromCsv } from '../services/bulkImportKindsService.js';
import { logOrgActionSafely } from '../services/auditLogService.js';

const KINDS = [
  { kind: 'marketing', resource: 'marketing', action: 'marketing.bulk_import' },
  { kind: 'partnerships', resource: 'network.partnerships', action: 'partnerships.bulk_import' },
  { kind: 'org-contacts', resource: 'network.org', action: 'org_contacts.bulk_import' },
  { kind: 'cos', resource: 'network.cos', action: 'cos.bulk_import' },
] as const;

describe('Session 65 — bulk upload routes', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    process.env.COOKIE_SECRET = 'test-secret';
    GRANTED.clear();
    const { buildServer } = await import('../server.js');
    app = buildServer({ logger: false });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    vi.clearAllMocks();
  });
  const post = (kind: string, who: string | null, payload: unknown) =>
    app.inject({ method: 'POST', url: `/api/v1/import/${kind}`, cookies: who ? { nexus_session: who } : {}, payload: payload as object });

  describe.each(KINDS)('$kind', ({ kind, resource, action }) => {
    it('needs a signed-in person', async () => {
      expect((await post(kind, null, { csv: 'x' })).statusCode).toBe(401);
      expect(importKindFromCsv).not.toHaveBeenCalled();
    });

    it(`refuses someone without create on '${resource}' (another screen's grant does not count)`, async () => {
      for (const other of KINDS) if (other.resource !== resource) GRANTED.add(`${other.resource}:create`);
      GRANTED.add(`${resource}:read`);
      expect((await post(kind, 'lead', { csv: 'x' })).statusCode).toBe(403);
      expect(importKindFromCsv).not.toHaveBeenCalled();
    });

    it('needs the file text', async () => {
      GRANTED.add(`${resource}:create`);
      expect((await post(kind, 'lead', {})).statusCode).toBe(400);
      expect((await post(kind, 'lead', { csv: '  ' })).statusCode).toBe(400);
    });

    it("a preview checks but doesn't save or log", async () => {
      GRANTED.add(`${resource}:create`);
      const res = await post(kind, 'lead', { csv: 'x' });
      expect(res.statusCode).toBe(200);
      expect(importKindFromCsv).toHaveBeenCalledWith(kind, 'u-lead', 'o1', 'x', false);
      expect(logOrgActionSafely).not.toHaveBeenCalled();
    });

    it('a commit goes into the session company and is audited', async () => {
      GRANTED.add(`${resource}:create`);
      expect((await post(kind, 'lead', { csv: 'x', commit: true })).statusCode).toBe(200);
      expect(importKindFromCsv).toHaveBeenCalledWith(kind, 'u-lead', 'o1', 'x', true);
      expect(logOrgActionSafely).toHaveBeenCalledWith('o1', expect.objectContaining({ action, resourceType: resource, metadata: expect.objectContaining({ created: 1, duplicates: 1 }) }));
    });

    it('viewing as someone can preview but not commit', async () => {
      GRANTED.add(`${resource}:create`);
      expect((await post(kind, 'imp', { csv: 'x' })).statusCode).toBe(200);
      expect((await post(kind, 'imp', { csv: 'x', commit: true })).statusCode).toBe(403);
    });
  });
});
