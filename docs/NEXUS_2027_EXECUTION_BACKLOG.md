# Nexus 2027 Engineering Execution Backlog

**Baseline date:** 27 December 2026  
**Source of truth:** `ABION-Tech/Nexus-live` (`main`) plus live Railway production inspection.  
**Strategic model:** Nexus is the operating environment; Orbit is its first specialised marketing and growth room.

This backlog starts with protecting production data and controlling access. Cross-room integration follows only after the core production foundation is dependable. It is evidence-led: repository documentation, CI files and live infrastructure are not always in agreement, so live state is recorded separately from older documentation.

## 0. Verified production baseline

| Area | Observed state on 27 Dec 2026 | Priority |
|---|---|---|
| Main repository | `ABION-Tech/Nexus-live`, default branch `main`; no open issues existed before this backlog was created. | Baseline |
| Railway production | API, scheduler and Postgres latest deployments report `SUCCESS`; no pending staged work was reported. | Monitor |
| Database | Railway Postgres service uses image `ghcr.io/railwayapp-templates/postgres-ssl:18`; volume mounted at `/var/lib/postgresql/data`. | P0 |
| Backups | Railway reports zero backups and zero backup schedules. Nightly GitHub workflow failed for every recorded run 17–26 Dec. | **P0 blocker** |
| Railway plan | Railway refused to create a DAILY volume backup schedule because the workspace is not on Pro; no schedule was created. | Backup plan decision |
| Backup failure root cause | 26 Dec job failed before connecting: GitHub Actions secret `MIGRATION_DATABASE_URL` is missing. R2 upload step was skipped. | **P0 blocker** |
| Backup client version | Workflow used `postgres:16` while live DB image is major version 18. PostgreSQL states that pg_dump cannot dump from a server newer than its own major version. | **P0 fix** |
| Database exposure | An ACTIVE public TCP proxy exists on production Postgres port 5432. | **P0 security hardening** |
| Scheduler | Railway scheduler service is deployed; 26–27 Dec runtime logs show repeated `maintenance run succeeded` entries at approximately 30-minute intervals. | Verify per-job results |
| Documentation drift | `DEPLOYMENT.md` identified PG17 and said the internal scheduler was not deployed; `NEXT_STEPS.md` also said scheduler was not deployed. Live infrastructure supersedes those statements. | Corrected in this branch |
| CI | CI includes typecheck, lint, unit tests, build and real-Postgres migration/RLS tests. Its database service image was PG16 and did not match production PG18. | Align and verify |

**Important:** Railway's `MIGRATION_DATABASE_URL` variable and the GitHub repository's Actions secret are separate stores. The workflow cannot inherit a Railway service variable automatically. Do not paste database URLs, passwords, R2 keys or provider tokens into GitHub issues, this document, chat or source control.

## 1. P0 — Protect production data and reduce exposure

### P0.1 Restore the nightly backup pipeline — GitHub issue #2

- [ ] Add the GitHub Actions secret `MIGRATION_DATABASE_URL` from the approved Railway migration credential.
- [ ] Confirm `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY`, `BACKUP_R2_ENDPOINT` and `BACKUP_BUCKET` exist and point to a dedicated backup bucket.
- [ ] Confirm R2 lifecycle retention is at least 30 days.
- [ ] Decide whether to upgrade Railway to Pro for native daily volume backups; otherwise restore and independently verify the existing R2 workflow (preferred short-term path if upgrade is not justified).
- [x] Align the backup workflow's pg_dump client to PostgreSQL 18 in this branch.
- [ ] Run workflow_dispatch manually after secrets are in place.
- [ ] Verify a dated, non-empty dump appears in R2 and `pg_restore -l` can read it.
- [ ] Restore into a disposable PostgreSQL 18 instance and compare key table counts.
- [ ] Record measured RPO, restore duration (RTO), restore date and result.
- [ ] Add an alert for a failed or missing nightly backup.

**Done means:** at least one manual and one scheduled backup succeed; an isolated restore rehearsal passes; retention and failure alerts are verified. Until then, paid-customer onboarding remains blocked.

### P0.2 Audit and remove public Postgres TCP access — GitHub issue #3

- [ ] Identify all external clients, developer scripts, monitoring systems and vendor integrations using the public proxy.
- [ ] Move any required access to approved private networking or a controlled, time-limited access path.
- [ ] Confirm API and scheduler reach Postgres using the Railway private endpoint.
- [ ] Remove the public TCP proxy only after dependency audit and a controlled validation window.
- [ ] Re-test API health, scheduler runs and migrations after removal.

**Do not remove the proxy before the dependency audit.** This issue requires a planned change window, not an unannounced production cut.

### P0.3 Verify release safety

- [ ] Run the full CI workflow on the current main commit and on the PR branch.
- [ ] Confirm whether GitHub branch protection requires successful CI before merge.
- [ ] Confirm whether Railway deploys on every main push independently of CI; prevent a failed CI run from being treated as a deploy gate.
- [ ] Add a production smoke test for auth/session, organisation scoping, core tasks, meetings, file storage and scheduler health.
- [ ] Confirm tenant isolation on the production app role, including group/company boundaries.
- [ ] Define a rollback owner and procedure for API, frontend and migration releases.

## 2. P1 — Complete core commercial readiness

### P1.1 Billing and payment lifecycle

- [ ] Add Paystack test credentials and plan codes in the correct Railway environment.
- [ ] Test checkout, successful payment, failed payment, duplicate webhook, signature verification, renewal/cancellation and entitlement updates.
- [ ] Add missing test coverage for billing routes, billing webhook service and provider signature verification.
- [ ] Verify customer-facing plan limits, AI usage limits and subscription state.
- [ ] Only switch live billing on after test-mode acceptance.

### P1.2 AI and integrations

- [ ] Run an end-to-end organisation-scoped AI request with a real configured provider.
- [ ] Verify provider failure, timeout, rate-limit and budget-exhaustion handling.
- [ ] Confirm model usage is metered by organisation and visible to administrators.
- [ ] Test Resend invitation delivery and failure handling.
- [ ] Test Google Calendar OAuth/sync and webhook lifecycle where enabled.
- [ ] Test object storage upload/download, signed URL expiry, access checks and deletion.
- [ ] Verify each maintenance job's result—not only the scheduler process's top-level success message.

## 3. P1 — Define the Nexus–Orbit room contract

Track this in GitHub issue #4. Preserve independent deployment and the existing data stores initially.

- [ ] Document Nexus user ↔ Orbit user linking and account recovery/unlink behaviour.
- [ ] Define authoritative organisation/company IDs and Orbit workspace mapping.
- [ ] Specify service authentication, scoped permissions and revocation.
- [ ] Define the Orbit entry/exit navigation and session behaviour.
- [ ] Specify campaign-to-Nexus-task/project APIs and idempotency.
- [ ] Define Orbit lead ↔ Nexus Network hand-off, duplicate detection and ownership.
- [ ] Define which business profile and goal fields Orbit AI may consume.
- [ ] Define room entitlements, billing and usage meters.
- [ ] Specify event names, versions, retries, reconciliation and audit references.
- [ ] Build a pilot: an approved Orbit campaign action creates a Nexus task, with source metadata and correct ownership.
- [ ] Test that an Orbit outage does not make Nexus core unavailable.

**Architecture decision:** do not merge databases as the first integration step. Use versioned APIs/events and a documented organisation mapping. Preserve room boundaries and permission checks.

## 4. P2 — Product intelligence after foundations

- [ ] Meeting notes → decisions → proposed tasks, with source references and human confirmation.
- [ ] Operations Monitor: explainable overdue/dependency detection before model-based risk ranking.
- [ ] Executive Brief: source-linked work, risks, decisions required and recommended next actions.
- [ ] Relationship Health: transparent follow-up signals from authorised CRM data.
- [ ] Cross-room growth brief combining Orbit campaign outcomes and Nexus operational execution.
- [ ] Evaluate false positives, user acceptance, time saved and agent run costs before expanding autonomy.

People-related analytics must remain limited to transparent workload/collaboration signals. Do not produce unsupported psychological or character judgements about employees.

## 5. Execution order and release gates

| Sequence | Exit condition | Blocks |
|---|---|---|
| 1. Backup recovery | Successful backup + isolated restore + retention + alert. | Paid onboarding |
| 2. Database exposure | Public proxy removed after consumer audit; private clients verified. | Broader production rollout |
| 3. Release safety | CI verified, merge gate defined, production smoke and tenant tests pass. | Paid beta |
| 4. Commercial readiness | Paystack lifecycle, AI costs, email and storage pass end-to-end checks. | Paid beta |
| 5. Room contract | Identity/org mapping and versioned APIs/events accepted. | Orbit inside Nexus |
| 6. Cross-room pilot | Orbit campaign action → Nexus task succeeds with permissions and provenance. | Wider integration |
| 7. Intelligence pilot | Meeting-to-task + executive brief produces useful source-grounded outcomes. | Agent expansion |

## 6. Operating rules

1. Do not edit production secrets in source code or share them in chat/issues.
2. Do not make destructive database, networking or billing changes without a reviewed plan and rollback.
3. Keep Nexus core stable while Orbit integrates as a specialised room.
4. Every feature must have acceptance criteria, tenant-scope tests, observability and an owner.
5. Do not mark a service complete because a deployment is green; verify real user and data workflows.
6. Update this backlog when live evidence changes. The live Railway configuration and logs take precedence over stale documentation.

## Related GitHub issues

- [#2 — Restore and verify the production Postgres backup pipeline](https://github.com/ABION-Tech/Nexus-live/issues/2)
- [#3 — Audit and remove public PostgreSQL TCP exposure](https://github.com/ABION-Tech/Nexus-live/issues/3)
- [#4 — Specify the Nexus–Orbit room integration contract](https://github.com/ABION-Tech/Nexus-live/issues/4)
