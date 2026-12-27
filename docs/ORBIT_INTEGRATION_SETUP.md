# Nexus ↔ Orbit integration: Nexus-side setup

This is the first identity-linking slice only. It does not enable Orbit room navigation, tenant mapping, task hand-off or unified billing.

## Server-side environment

Configure these variables only in the Nexus API deployment:

- `ORBIT_API_ORIGIN`: canonical Orbit API origin (for example, the Orbit Vercel project domain).
- `ORBIT_INTEGRATION_SECRET`: same high-entropy value as Orbit's `NEXUS_INTEGRATION_SECRET`, at least 32 characters.

Use separate values for preview/staging and production. Never place this value in a browser variable, Vite bundle, repository, URL or log. This bootstrap uses one shared HMAC secret; key IDs and overlap-based rotation should be added before a production pilot.

## Database migration

`database/migrations/0043_orbit_account_links.sql` adds server-managed Nexus identity-reference and approval-state tables. It grants access only to `nexus_app`. It does not modify existing users, organisations, subscriptions or Orbit workspaces.

Review migration order and run the repository's database CI before any manual deployment migration. No production migration has been run by this change.

## Routes

Registered under `/api/v1/integrations/orbit`:

- `POST /link-intents/:id/preview` — authenticated Nexus user previews the Orbit workspace and expiry; the one-time proof is sent in the JSON body, not a URL.
- `POST /link-intents/:id/approve` — authenticated user explicitly approves linking their own Nexus identity to the Orbit identity that initiated the request.
- `GET /links` — lists the signed-in user's Orbit identity links.
- `POST /links/:id/revoke` — linked user or current organisation leader may revoke the connection.

Personal account linking does not require organisation-leader status. A future organisation-to-workspace mapping must be a separate, explicitly approved leader action.

Nexus creates a stable pseudonymous reference for each Nexus user. It does not send the internal Nexus user ID to Orbit. Approval IDs are persisted before the peer call so a retry after timeout reuses the same approval identity. The same HMAC-SHA256 canonical request format, timestamp tolerance and one-use nonce rules are enforced by Orbit.

## Not yet implemented

The draft PRs now include the Nexus approval page and Orbit Settings → Nexus connection control. These have not been deployed or exercised end-to-end against staging credentials.

- Organisation/workspace mapping.
- Nexus room launch and session exchange.
- Campaign-to-task hand-off.
- Staging secrets, end-to-end tests and production rollout.
