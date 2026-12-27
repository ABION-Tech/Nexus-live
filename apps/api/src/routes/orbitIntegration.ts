import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { pool } from '../db.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ORBIT_ORIGIN = () => (process.env.ORBIT_API_ORIGIN || 'https://orbit-abion.vercel.app').replace(/\/$/, '');
const secret = () => process.env.ORBIT_INTEGRATION_SECRET || '';
const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

function signedHeaders(method: string, path: string, body: unknown) {
  const key = secret();
  if (key.length < 32) throw fail('Orbit integration is not configured on this server.', 503);
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(24).toString('base64url');
  const canonical = [timestamp, nonce, method.toUpperCase(), path, JSON.stringify(body ?? {})].join('\n');
  const signature = crypto.createHmac('sha256', key).update(canonical).digest('hex');
  return {
    'x-nexus-timestamp': timestamp,
    'x-nexus-nonce': nonce,
    'x-nexus-signature': signature,
  };
}

async function callOrbit(method: string, path: string, body: unknown = {}, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = {
    ...signedHeaders(method, path, body),
    'content-type': 'application/json',
    ...extraHeaders,
  };
  let response: Response;
  try {
    response = await fetch(ORBIT_ORIGIN() + path, {
      method,
      headers,
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw fail('Orbit could not be reached. Please try again.', 503);
  }
  let payload: any = {};
  try { payload = await response.json(); } catch { /* handled as a safe generic peer error below */ }
  if (!response.ok) {
    const status = response.status === 401 ? 502 : response.status;
    throw fail(typeof payload.message === 'string' ? payload.message : 'Orbit rejected the integration request.', status);
  }
  return payload;
}

function requireSignedInUser(req: any, reply: any): boolean {
  const user = req.sessionUser!;
  if (user.impersonatedBy) {
    reply.status(403).send({ error: 'forbidden', message: 'Account linking cannot be approved while impersonating another user.' });
    return false;
  }
  return true;
}

export async function registerOrbitIntegrationRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.requireAuth);

  // Read-only preview. The one-time request proof is sent in a POST body, never in a URL or access log.
  app.post('/link-intents/:id/preview', async (req, reply) => {
    if (!requireSignedInUser(req, reply)) return;
    const { id } = req.params as { id: string };
    const { request } = (req.body as { request?: string }) ?? {};
    if (!UUID.test(id) || !request) return reply.status(404).send({ error: 'not_found', message: 'That Orbit connection request is invalid or expired.' });
    try {
      const result = await callOrbit('GET', '/api/integrations/nexus/link-intents/' + id, {}, { 'x-nexus-link-request': request });
      return reply.send(result);
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      return reply.status(e.statusCode || 502).send({ error: 'orbit_integration_error', message: e.message });
    }
  });

  // Approval is an explicit authenticated user action by the same Nexus identity. Leader status is not required for personal account linking; persist the approval id before calling Orbit,
  // so a retry after a timeout reuses the same idempotency identity.
  app.post('/link-intents/:id/approve', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req, reply) => {
    if (!requireSignedInUser(req, reply)) return;
    const { id } = req.params as { id: string };
    const { request } = (req.body as { request?: string }) ?? {};
    if (!UUID.test(id) || typeof request !== 'string' || request.length < 30 || request.length > 100) {
      return reply.status(400).send({ error: 'invalid_body', message: 'A valid Orbit one-time request is required.' });
    }
    const user = req.sessionUser!;
    try {
      const intent = await callOrbit('GET', '/api/integrations/nexus/link-intents/' + id, {}, { 'x-nexus-link-request': request });
      const requestHash = crypto.createHash('sha256').update(request).digest('hex');
      await pool.query(
        'insert into nexus_orbit_identity_refs(nexus_user_id) values ($1) on conflict (nexus_user_id) do nothing',
        [user.userId]
      );
      const identity = await pool.query(
        'select nexus_user_ref from nexus_orbit_identity_refs where nexus_user_id = $1',
        [user.userId]
      );
      const nexusUserRef = identity.rows[0]?.nexus_user_ref;
      if (!nexusUserRef) throw fail('Could not establish the Nexus identity reference.', 503);
      await pool.query(
        "update orbit_account_links set status = 'revoked', revoked_at = now() where nexus_user_id = $1 and status = 'pending' and expires_at <= now()",
        [user.userId]
      );
      const approvalId = crypto.randomUUID();
      const { rows } = await pool.query(
        `insert into orbit_account_links(orbit_link_intent_id, orbit_request_hash, approval_id, nexus_user_id, nexus_user_ref, nexus_org_id, orbit_workspace_name, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8)
         on conflict (orbit_link_intent_id) do nothing
         returning approval_id, nexus_user_ref, status, orbit_link_id`,
        [id, requestHash, approvalId, user.userId, nexusUserRef, user.orgId, String(intent.workspace_name || 'Orbit workspace').slice(0, 120), new Date(intent.expires_at)]
      );
      let record = rows[0];
      if (!record) {
        const existing = await pool.query(
          'select approval_id, nexus_user_ref, status, orbit_link_id, nexus_user_id, nexus_org_id, orbit_request_hash from orbit_account_links where orbit_link_intent_id = $1',
          [id]
        );
        record = existing.rows[0];
        if (!record || record.nexus_user_id !== user.userId || record.orbit_request_hash !== requestHash) {
          return reply.status(409).send({ error: 'link_conflict', message: 'This Orbit request has already been claimed by a different account or organisation.' });
        }
        if (record.status === 'revoked') return reply.status(409).send({ error: 'link_revoked', message: 'This connection request was revoked.' });
        if (record.status === 'confirmed' && record.orbit_link_id) {
          return reply.send({ link_id: record.orbit_link_id, status: 'confirmed', replay: true });
        }
      }
      const result = await callOrbit('POST', '/api/integrations/nexus/link-intents/' + id + '/complete', {
        approval_id: record.approval_id,
        nexus_user_ref: record.nexus_user_ref,
        request,
      });
      await pool.query(
        "update orbit_account_links set status = 'confirmed', orbit_link_id = $2, confirmed_at = coalesce(confirmed_at, now()) where orbit_link_intent_id = $1",
        [id, result.link_id]
      );
      return reply.send({ link_id: result.link_id, status: 'confirmed', linked_at: result.linked_at, return_url: intent.return_url });
    } catch (err) {
      const e = err as Error & { statusCode?: number; code?: string };
      req.log.error({ err: e.message, intentId: id }, 'Orbit account link approval failed');
      const status = e.statusCode || (e.code === '23505' ? 409 : 502);
      return reply.status(status).send({ error: e.code === '23505' ? 'link_conflict' : 'orbit_integration_error', message: e.code === '23505' ? 'This Nexus account already has an active or pending Orbit connection.' : e.message });
    }
  });

  app.get('/links', async (req, reply) => {
    const user = req.sessionUser!;
    const { rows } = await pool.query(
      'select orbit_link_id as link_id, orbit_workspace_name as workspace_name, status, created_at, confirmed_at, revoked_at from orbit_account_links where nexus_user_id = $1 order by created_at desc',
      [user.userId]
    );
    return reply.send({ links: rows });
  });

  app.post('/links/:id/revoke', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return reply.status(404).send({ error: 'not_found', message: 'Link not found.' });
    const user = req.sessionUser!;
    if (user.impersonatedBy) return reply.status(403).send({ error: 'forbidden', message: 'Cannot revoke a link while impersonating.' });
    const found = await pool.query(
      'select orbit_link_intent_id, nexus_user_id, nexus_org_id, status from orbit_account_links where orbit_link_id = $1',
      [id]
    );
    const record = found.rows[0];
    if (!record || (record.nexus_user_id !== user.userId && !(user.role === 'leader' && record.nexus_org_id === user.orgId))) {
      return reply.status(404).send({ error: 'not_found', message: 'Link not found.' });
    }
    if (record.status === 'revoked') return reply.send({ link_id: id, status: 'revoked', replay: true });
    try {
      const result = await callOrbit('POST', '/api/integrations/nexus/links/' + id + '/revoke', {});
      await pool.query("update orbit_account_links set status = 'revoked', revoked_at = now() where orbit_link_id = $1", [id]);
      return reply.send(result);
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      return reply.status(e.statusCode || 502).send({ error: 'orbit_integration_error', message: e.message });
    }
  });
}
