// Session 64 — POST /api/v1/import/tasks: bulk upload of tasks from a CSV.
// Session 65 — the same for /marketing, /partnerships, /org-contacts and /cos.
//
// Body: { csv: string, commit?: boolean }
//   commit false (default) → a preview: every row checked, nothing saved.
//   commit true            → the same checks, then the good rows are saved.
//
// Who: anyone who may create tasks (`tasks.create`), into the company
// they're working in. The grant is checked here, the company is the
// session's, and row-level security keeps the writes inside it. An admin
// viewing as someone else can preview but never import. Every committed
// upload goes in the company's audit log.
//
// Session 65: each of the other four follows the grant its own screen's
// "create" uses (marketing, network.partnerships, network.org,
// network.cos) — someone who may only edit their own rows can't import.
import type { FastifyInstance } from 'fastify';
import { hasPermission } from '../plugins/rbac.js';
import { logOrgActionSafely } from '../services/auditLogService.js';
import { importTasksFromCsv } from '../services/bulkImportService.js';
import { MAX_CSV_CHARS } from '../services/bulkImport.js';
import { importKindFromCsv } from '../services/bulkImportKindsService.js';
import type { ImportKind } from '../services/bulkImportKinds.js';

/** Session 65: path, the screen's create grant, and what the upload is called in messages and the audit log. */
const KIND_ROUTES: { kind: ImportKind; path: string; resource: string; label: string; action: string }[] = [
  { kind: 'marketing', path: '/marketing', resource: 'marketing', label: 'Marketing content', action: 'marketing.bulk_import' },
  { kind: 'partnerships', path: '/partnerships', resource: 'network.partnerships', label: 'Partnerships', action: 'partnerships.bulk_import' },
  { kind: 'org-contacts', path: '/org-contacts', resource: 'network.org', label: 'Org Database contacts', action: 'org_contacts.bulk_import' },
  { kind: 'cos', path: '/cos', resource: 'network.cos', label: 'State Network rows', action: 'cos.bulk_import' },
];

export async function registerBulkImportRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.requireAuth);

  app.post('/tasks', { bodyLimit: 1_200_000, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const user = req.sessionUser!;
    const body = (req.body ?? {}) as { csv?: unknown; commit?: unknown };
    const commit = body.commit === true;

    if (typeof body.csv !== 'string' || !body.csv.trim()) {
      reply.status(400).send({ error: 'invalid_body', message: 'Send the file text as "csv".' });
      return;
    }
    if (body.csv.length > MAX_CSV_CHARS) {
      reply.status(413).send({ error: 'too_big', message: 'That file is too big. Split it into files of up to 500 rows.' });
      return;
    }
    if (!(await hasPermission(user, 'tasks', 'create'))) {
      reply.status(403).send({ error: 'forbidden', message: "Missing 'create' permission on 'tasks'." });
      return;
    }
    if (commit && user.impersonatedBy) {
      reply.status(403).send({ error: 'impersonating', message: 'Tasks cannot be uploaded while viewing as someone else.' });
      return;
    }

    const report = await importTasksFromCsv(user.userId, user.orgId, body.csv, commit);

    if (commit && !report.fileError) {
      await logOrgActionSafely(user.orgId, {
        userId: user.userId,
        action: 'tasks.bulk_import',
        resourceType: 'tasks',
        result: 'success',
        metadata: { rows: report.total, created: report.newCount, duplicates: report.duplicateCount, errors: report.errorCount },
      });
    }
    reply.send(report);
  });
  // Session 65 — same request and answer as /tasks, one route per screen.
  for (const k of KIND_ROUTES) {
    app.post(k.path, { bodyLimit: 1_200_000, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
      const user = req.sessionUser!;
      const body = (req.body ?? {}) as { csv?: unknown; commit?: unknown };
      const commit = body.commit === true;

      if (typeof body.csv !== 'string' || !body.csv.trim()) {
        reply.status(400).send({ error: 'invalid_body', message: 'Send the file text as "csv".' });
        return;
      }
      if (body.csv.length > MAX_CSV_CHARS) {
        reply.status(413).send({ error: 'too_big', message: 'That file is too big. Split it into files of up to 500 rows.' });
        return;
      }
      if (!(await hasPermission(user, k.resource, 'create'))) {
        reply.status(403).send({ error: 'forbidden', message: `Missing 'create' permission on '${k.resource}'.` });
        return;
      }
      if (commit && user.impersonatedBy) {
        reply.status(403).send({ error: 'impersonating', message: `${k.label} cannot be uploaded while viewing as someone else.` });
        return;
      }

      const report = await importKindFromCsv(k.kind, user.userId, user.orgId, body.csv, commit);

      if (commit && !report.fileError) {
        await logOrgActionSafely(user.orgId, {
          userId: user.userId,
          action: k.action,
          resourceType: k.resource,
          result: 'success',
          metadata: { rows: report.total, created: report.newCount, duplicates: report.duplicateCount, errors: report.errorCount },
        });
      }
      reply.send(report);
    });
  }
}
