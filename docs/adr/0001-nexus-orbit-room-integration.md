# ADR-0001: Nexus–Orbit room integration

- **Status:** Proposed; not approved for production implementation
- **Date:** 2026-12-27
- **Related:** Nexus-live issue #4

## Context

Nexus is the ABION business operating environment. Orbit is a specialised marketing and growth room within it. They are complementary products, not competitors.

The repositories currently represent separate application and identity boundaries:

- Nexus is a React/TypeScript/Vite application with a Fastify API. Production login uses an opaque HTTP-only session cookie and organisation-scoped authorization.
- Orbit is a Node application with a server API, Supabase Auth token verification, workspace membership/roles, and Supabase/Postgres row-level security.
- Nexus production data is in Railway PostgreSQL. Orbit data is in Supabase/Postgres.

Both products must remain independently deployable and independently usable. An Orbit failure must not make Nexus unavailable. A browser must never connect directly to the other product's database.

## Decision proposal

Adopt a federated room integration. Nexus owns parent navigation and authoritative Nexus organisation context; Orbit owns its marketing domain, workspace data, content, channels, campaign workflow and Orbit-specific permissions. Integrate through versioned HTTPS APIs and signed, versioned events. Do not merge databases.

This ADR is a design proposal. It does not authorize production credentials, schema changes, auth changes or deployment.

## 1. Identity linking and room launch

### Identity rules

1. Do not link accounts solely because email strings match.
2. A user must prove control of both existing accounts during an explicit account-linking ceremony.
3. Store a durable mapping of Nexus user ID, Orbit user ID, status, linked time, linked by and revoked time in the integration boundary. Never copy passwords, session cookies, Supabase refresh tokens or provider secrets between products.
4. Unlinking revokes room-launch grants and future integration access. It must not silently delete either product account or business data.
5. If either account is disabled or removed, access through the link is suspended and reconciled.

### Room launch flow

Nexus should initiate room entry from an authenticated session. It must not pass its session cookie or a long-lived bearer token to Orbit.

Proposed flow:

1. Nexus API creates a cryptographically random, single-use room launch code with a maximum 60-second lifetime, bound to user, Nexus organisation, intended Orbit workspace, audience and nonce.
2. Browser redirects to Orbit with the code only. The code is not an access token and must be redacted from logs and analytics.
3. Orbit backend redeems the code server-to-server over TLS using its own registered client credential.
4. Nexus validates the client, code, expiry, audience, nonce, user status, organisation membership and room entitlement. It atomically consumes the code and returns a narrowly scoped assertion with stable subject and organisation identifiers.
5. Orbit validates the assertion and its own workspace membership/role before creating its own short-lived Orbit session. A valid Nexus assertion does not override Orbit resource-level authorization.
6. Both sides record a correlation ID, outcome and audit event. Codes are single-use; replay is rejected.

The exact token format and key-distribution mechanism (asymmetric signed assertion or authenticated introspection) must be selected during implementation. Prefer asymmetric signing with key IDs and rotation if operationally supportable. Do not reuse the Orbit Supabase publishable key or any user token as a service credential.

## 2. Organisation and workspace mapping

Use an explicit mapping table in the integration boundary:

- nexus_org_id — stable Nexus organisation identifier
- orbit_workspace_id — stable Orbit workspace identifier
- status — pending, active, suspended or revoked
- created_at, updated_at, created_by
- optional mapping_source and migration reference

Rules:

- A Nexus organisation may map to one Orbit workspace for the initial pilot. Any future multi-workspace relationship requires an explicit product decision and schema support.
- Mapping creation requires an authorised Nexus organisation administrator and an Orbit workspace owner/admin confirmation.
- Never infer ownership from matching names or email domains.
- Existing Orbit workspaces are not automatically merged. Resolve duplicates with an explicit owner decision and a recorded migration/reconciliation plan.
- A user can enter a mapped workspace only if both Nexus organisation membership and Orbit workspace membership are active.
- Suspension or revocation blocks new room launches and server-side actions; it does not delete either side's records.

## 3. Service authentication and permissions

- Use separate service identities for development, staging and production.
- Credentials are stored only in server-side secret stores, never in browser bundles, repository files, query strings or logs.
- Credentials are audience-bound, scoped, revocable and rotated. Do not use a shared all-powerful API key.
- Every request carries a request ID, caller identity, user subject, organisation/workspace context, issued-at time and expiry.
- Nexus authorizes Nexus resources using its existing organisation-scoped permissions. Orbit authorizes Orbit resources using its own workspace membership and role model.
- A cross-product request must pass both the caller's room entitlement and the target resource permission check.
- Apply rate limits, schema validation, replay protection, timestamp tolerance, key rotation, audit logging and least-privilege scopes.
- Never trust user_id, org_id, workspace_id or role values supplied only by the browser.

## 4. First business workflow: Orbit campaign to Nexus task

The first pilot should be deliberately narrow: an Orbit user explicitly approves a campaign action and chooses to create a corresponding Nexus task.

Proposed command: POST /api/v1/integrations/orbit/v1/tasks

Required request fields:

- idempotency_key — unique per originating action
- source — fixed value orbit
- source_campaign_id
- source_content_id (optional)
- title
- description (optional)
- due_at (optional ISO-8601 timestamp)
- assignee_ref (optional; must resolve to an active linked Nexus user)
- nexus_org_id
- requested_by — derived from the verified assertion, not trusted from payload

Nexus must validate the active organisation/workspace mapping and linked user; check task-creation permission; validate assignee membership and due-date constraints; persist the source reference and idempotency key; return the existing task for a repeated key rather than create duplicates; return a stable task ID and canonical URL; and emit an audit record.

Orbit should keep a local delivery record with pending, delivered, retryable-failure or terminal-failure state. It must not mark the hand-off complete until Nexus confirms it. Retries use the same idempotency key. A timeout is an unknown outcome, not proof of failure; Orbit should retry safely or query by idempotency key.

The first pilot is one-way (Orbit to Nexus). Do not implement bidirectional task synchronization until conflict ownership and update semantics are separately agreed.

## 5. Lead hand-off to Nexus Network

Defer lead synchronization until the campaign-to-task pilot is stable. The later contract must define explicit user action and lawful basis/consent; minimum necessary lead fields and data classification; deduplication and stable source references; lead ownership and reassignment; retention, deletion and correction propagation; and conflict handling where the same lead exists in both products.

Do not silently copy Orbit CRM contacts into Nexus Network.

## 6. Shared context for Orbit AI

Do not give Orbit AI direct access to Nexus tables or unrestricted organisation-wide context.

Provide a purpose-built, read-only context projection from Nexus, scoped to the active organisation, user role, room entitlement and declared purpose. The response should carry schema_version, nexus_org_id, requested_for_user_id, purpose, data_classification, generated_at and expires_at, plus only explicitly allowlisted profile, goals and brand/context fields.

Exclude private HR/personnel records, financial details, personal notes, sensitive records and unrelated communications unless a separate, explicit permission and product purpose is approved. Log access and support revocation. Orbit must treat the context as untrusted input and must not let it override system or developer instructions.

## 7. Events, delivery and observability

Use a versioned envelope with these fields:

    {
      "event_id": "uuid",
      "event_type": "orbit.campaign.action_approved",
      "schema_version": "1.0",
      "occurred_at": "2026-12-27T00:00:00Z",
      "producer": "orbit",
      "tenant": {
        "nexus_org_id": "uuid",
        "orbit_workspace_id": "uuid"
      },
      "actor": {
        "nexus_user_id": "uuid"
      },
      "correlation_id": "uuid",
      "data": {}
    }

Requirements:

- At-least-once delivery with consumer-side idempotency.
- Exponential backoff with jitter; bounded retries and dead-letter/reconciliation visibility.
- Schema compatibility rules and explicit major-version changes.
- No secrets, access tokens or unnecessary personal data in event payloads.
- Correlation IDs across both services; metrics for success, latency, retries, rejects and dead letters.
- Each product remains operational when the other is unavailable.

## 8. Entitlements, billing and metering

Nexus should own the parent commercial relationship and room entitlement decision. Orbit continues to enforce its local feature/role permissions. A room entitlement must be explicit and checkable server-side.

Do not introduce duplicate subscriptions or independent charges for the same Nexus organisation without a deliberate packaging decision. Metering should report Orbit usage to Nexus using idempotent usage events. Pricing, trial rules, plan mapping, quotas, overages and billing ownership remain open product decisions.

## 9. Rollout and rollback

### Phase 0 — contract and test fixtures

- Approve this ADR and the OpenAPI/event schemas.
- Define identity-link and organisation-mapping tables with unique constraints.
- Add fixtures for linked/unlinked, active/suspended, duplicate mapping and revoked access.
- Add tenant-isolation, replay, expiry, idempotency and permission tests.

### Phase 1 — room launch pilot

- Implement the single-use room launch exchange in staging.
- Support a small, explicitly mapped test organisation.
- Verify browser navigation, session expiry, logout, unlink and revocation.

### Phase 2 — campaign-to-task pilot

- Implement the narrow task hand-off.
- Test retries, duplicate delivery, timeout-after-commit, invalid assignee and disabled organisation.
- Reconcile Orbit delivery records against Nexus source references.

### Rollback

- Disable the Orbit room entry/entitlement flag and revoke service credentials.
- Stop accepting new integration requests while leaving both products' native functionality available.
- Preserve pending delivery records for later reconciliation; do not delete source records.
- Re-enable only after the cause is fixed and replay/reconciliation has been tested.

## 10. Acceptance criteria

- Approved OpenAPI and event schemas with versioning policy.
- Explicit account-link and organisation/workspace mapping flows.
- No email-only account linking.
- No direct browser-to-database or cross-database access.
- Service credentials are scoped, revocable and rotated.
- Tenant isolation, permission, replay, expiry and idempotency tests pass.
- A user can enter Orbit from Nexus without sharing a long-lived token or creating duplicate sessions.
- An approved Orbit campaign action creates exactly one Nexus task with source and correlation metadata.
- Orbit outage does not impair Nexus core functionality.
- Rollback and reconciliation are documented and exercised in staging.

## Open decisions before implementation

1. Confirm whether Nexus organisation-to-Orbit workspace is one-to-one for the first commercial release.
2. Select the launch assertion mechanism and key-management approach.
3. Decide whether the first pilot uses pre-provisioned links or a self-service dual-account linking ceremony.
4. Define which Nexus roles may enter Orbit and which Orbit roles may create Nexus tasks.
5. Agree the initial campaign/task field mapping and task ownership defaults.
6. Approve the data allowlist for AI context.
7. Define the first paid room entitlement and metering unit.

## Non-goals

- Merging Railway PostgreSQL and Supabase/Postgres.
- Replacing either product's existing authentication system in this phase.
- Automatically migrating or merging existing Orbit workspaces.
- Full CRM synchronization.
- Bidirectional task/project synchronization.
- Giving Orbit unrestricted access to Nexus data.
- Changing production infrastructure or deploying code.
