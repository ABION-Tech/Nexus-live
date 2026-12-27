# Production — live setup (Session 52, domains updated Session 54)

| Piece | Where | Address |
|---|---|---|
| Landing page | Vercel project `nexus` (repo `ABION-Tech/Nexus-landing`, branch `master`) | **https://nexusabion.com** (www redirects here) |
| Web app (PWA) | Vercel project `nexus-live` (root `apps/web`) | **https://app.nexusabion.com** (the old `nexus-live-neon.vercel.app` redirects here) |
| API | Railway project `nexus`, service `api` (`apps/api/Dockerfile`) | https://api-production-6e64.up.railway.app |
| Scheduler | Railway service `scheduler` (`apps/scheduler/Dockerfile`) | private only — calls `api.railway.internal:3001` |
| Database | Railway `Postgres` (PostgreSQL 18 image, volume in `iad`) | private endpoint available; public TCP proxy remains enabled pending consumer audit (issue #3) |
| File storage | Railway bucket `nexus-files` (S3-compatible, `iad`) | presigned URLs only |

**How the pieces talk.** The browser only ever talks to the Vercel
address. `apps/web/vercel.json` rewrites `/api/*` to the Railway API, so
the session cookie is first-party. Cross-site cookies between
`*.vercel.app` and `*.up.railway.app` are blocked by Safari and other
browsers, which is why the web app does not call Railway directly. The
Android app does call the Railway API directly (`SameSite=None`, see
`routes/auth.ts`).

**Deploys.** Pushing to `main` on `ABION-Tech/Nexus-live` deploys all
three. On every API deploy, Railway runs, before the new version starts:
`migrate.js` (applies new migrations, then sets the `nexus_app` role's
password from `NEXUS_APP_DB_PASSWORD`), then `ensureStorageCors.js`
(applies the bucket CORS rule for `WEB_ORIGIN` + `CORS_EXTRA_ORIGINS`),
then `ensurePlatformAdmins.js` (makes every address in
`PLATFORM_ADMIN_EMAILS` a Super Admin: granted directly if they have an
account, otherwise a Super Admin invite that applies on first sign-in;
additive only, never removes anyone).

**Domain and email.** `nexusabion.com` (registered at Spaceship, DNS at
Spaceship): apex A records to Vercel, `www` and `app` CNAMEs to Vercel, plus the
Resend records (`resend._domainkey`, `send` MX/TXT, `rsend`, `_dmarc`).
Email goes out through Resend as `NEXUS <no-reply@nexusabion.com>` with a
send-only API key restricted to that domain.

**Why the landing page is served through `nexus-live`.** The apex and
`www` were first attached to the `nexus-live` project, and no tool here
can detach a domain from a project. So `nexus-live` carries two
project-level routing rules (Vercel → project → Routing, not
`vercel.json`): `www.nexusabion.com` → 308 to the apex, and
`nexusabion.com/*` → rewrite to the landing project
(`https://nexus-cyan-nu.vercel.app/*`). If the domains are later moved to
the `nexus` project in the dashboard, delete those two rules.
The app connects as the RLS-restricted `nexus_app` role. Only the
migration step uses the Postgres superuser (`MIGRATION_DATABASE_URL`).

**Secrets** live only in Railway/Vercel variables, never in the repo.
`COOKIE_SECRET`, `NEXUS_APP_DB_PASSWORD`, the calendar/automation/billing
maintenance secrets and the VAPID keys were generated for production.
The scheduler references the API's maintenance secrets
(`${{api.…}}`) rather than holding copies.

## Still to switch on

1. **Google sign-in (optional since Session 54 — email + password works
   without it).** In Google Cloud Console →
   APIs & Services → Credentials → *Create OAuth client ID* → Web
   application:
   - Authorised JavaScript origin: `https://app.nexusabion.com`
   - Authorised redirect URIs:
     `https://app.nexusabion.com/api/v1/auth/google/callback` and
     `https://app.nexusabion.com/api/v1/calendar/oauth/callback`
   - Put the client ID and secret into the Railway `api` service as
     `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`.
2. ~~Email~~ — live (Session 53), see "Domain and email" above.
3. **Paystack** (`PAYSTACK_SECRET_KEY`, plan codes) when billing goes live.
4. ~~First platform admin~~ — handled by `PLATFORM_ADMIN_EMAILS` (Session 53).
5. **AI.** Each organization sets its own AI provider in Settings >
   Integrations (OpenAI-compatible base URL + API key + model). Until it
   does, AI features answer from a built-in stub, not a real model.

---

# Deployment — Database

NEXUS talks to Postgres directly (`apps/api/src/db.ts`, plain `pg`, no
Supabase SDK, no ORM). That's deliberate: whoever hosts the Postgres
instance is a `DATABASE_URL` decision, not a code dependency. Auth is
also self-contained (PRD §10.1 — Google OAuth + NEXUS's own sessions
table), so there's no Supabase Auth/Storage/Realtime coupling to unwind
later either. This doc is the two supported paths and how to move
between them.

## Path A — Supabase Cloud (recommended to start)

Zero infrastructure to run yourself. Free tier is enough to launch on —
500MB database is a lot of headroom for structured relational data at
70 users, and there's no idle-pause risk once the app is in constant use.

1. Create a project at supabase.com (free tier, no card required).
2. Settings → Database → Connection string → copy the `URI` form.
3. Set that as `DATABASE_URL` in `apps/api/.env`.
4. `npm run migrate -w apps/api`.

Upgrade to Pro ($25/mo) only when you actually approach the 500MB/50k
MAU ceiling, not preemptively — see SESSION_LOG for the reasoning.

## Path B — Self-hosted Postgres (no vendor, own the box)

Same `DATABASE_URL` shape, pointed at Postgres you run yourself. Two
sub-options:

**B1 — this repo's `docker-compose.yml` on any VPS** (Hetzner, Oracle
Cloud Always Free tier, Railway, a spare machine). Plain Postgres only —
no GoTrue/PostgREST/Realtime containers, since NEXUS doesn't use them.

```
docker compose up -d
# MIGRATION_DATABASE_URL=postgresql://nexus:<password-you-set>@<host>:5432/nexus
npm run migrate -w apps/api
# nexus_app now exists (created by 0001_init.sql) — point the app's own
# DATABASE_URL at it, never at the `nexus` role above:
# DATABASE_URL=postgresql://nexus_app:<password-from-0001_init.sql-or-your-own-ALTER-ROLE>@<host>:5432/nexus
```

`nexus` (the container's `POSTGRES_USER`) is a Postgres superuser by
construction — fine for running migrations, but RLS has no effect on a
superuser connection at all (DECISIONS.md §3). Pointing the *app's*
`DATABASE_URL` at `nexus` instead of `nexus_app` doesn't error or warn
anywhere — every tenant-isolation guarantee in this schema just silently
stops applying. Verified empirically during the Session 9 hardening
pass: identical query, `nexus` returns every org in the table with no
`app.current_org_id` set at all; `nexus_app` returns zero, as designed.
Change `POSTGRES_PASSWORD` in `docker-compose.yml`, and change
`nexus_app`'s password (`ALTER ROLE nexus_app WITH PASSWORD '...'`, then
update `DATABASE_URL` to match) before running this anywhere but a
laptop — `0001_init.sql`'s `change_me_in_env` default is exactly what it
says it is.

**B2 — full self-hosted Supabase stack**, if you specifically want
Supabase's Studio dashboard or plan to adopt Supabase Auth/Storage later.
Follow Supabase's own self-hosting docs (Docker Compose, ~10 containers).
Point `DATABASE_URL` at the Postgres container it stands up; everything
else in this repo is unaffected either way.

Either self-hosted option makes you responsible for backups, patching,
and uptime — budget real time for that, not just the server bill (PRD
§13.12 requires verified daily backups regardless of hosting choice).

## Moving between A and B later

Change `DATABASE_URL`, run `npm run migrate -w apps/api` against the new
target, move data over with `pg_dump` / `pg_restore` (or Supabase's own
export tool if migrating off Supabase Cloud). No application code changes
either direction — that portability is the point of not depending on a
Supabase-specific SDK in the first place.

## Backups (PRD §13.12)

`.github/workflows/backup.yml` runs a nightly `pg_dump` (custom format,
restorable with `pg_restore`) against `MIGRATION_DATABASE_URL` and
uploads it to a dedicated Cloudflare R2 bucket. Deliberately **not** the
app's own `STORAGE_*` bucket/creds — PRD §13.12 requires backup access
isolated from production application credentials, so a compromised app
credential can't also delete the backups.

**Railway plan limitation:** I attempted to enable a daily Railway volume
backup schedule. Railway refused because manual backups and backup
schedules are available only on Pro workspaces; no schedule was created.
The current workspace therefore needs the repository's isolated R2
backup workflow restored, or a Railway plan upgrade before relying on
Railway-managed schedules.

**Current backup status (27 December 2026): NOT VERIFIED.** Railway
reports no database volume backups and no automatic backup schedules.
The latest nightly GitHub Actions run failed because the repository
Actions secret `MIGRATION_DATABASE_URL` is missing; the R2 upload step
was skipped. The `MIGRATION_DATABASE_URL` variable visible in Railway
is separate from GitHub Actions secrets and is not inherited by the
workflow. Configure the repository secret in GitHub → Settings → Secrets
and variables → Actions. Never put the connection string in this file,
an issue, a commit or a chat message. The other four R2 secrets must
also be confirmed. Track recovery and restore verification in issue #2.

**Note on Path A (Supabase Cloud) free tier:** Supabase's own automated
backups are a Pro-tier ($25/mo) feature — the free tier has none by
default. This workflow is what provides backups at all on the free
tier, not a supplement to something Supabase already does for you.
Confirm which situation you're actually in before assuming coverage.

**One-time setup:**

1. Create a Cloudflare R2 bucket for backups only (not the app's file
   storage bucket) and an R2 API token scoped to just that bucket.
2. In the bucket's settings, add a **lifecycle rule**: expire objects
   older than 30 days. This is the PRD §13.12 minimum-30-day retention
   requirement, enforced by R2 itself rather than script logic.
3. In the GitHub repo → Settings → Secrets and variables → Actions, add:
   - `MIGRATION_DATABASE_URL` — the same superuser-level connection
     string used for migrations (Path A or B above), **not** the app's
     runtime `DATABASE_URL`.
   - `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY` — the
     backup-only R2 token from step 1.
   - `BACKUP_R2_ENDPOINT` — your R2 account's S3-compatible endpoint URL.
   - `BACKUP_BUCKET` — the backup bucket name.
4. Trigger the workflow manually once (Actions tab → Nightly Postgres
   Backup → Run workflow) to confirm it succeeds before trusting the
   01:30 UTC schedule.

**Restore-test runbook (do this monthly — PRD §13.12 explicitly
distinguishes "backup exists" from "verified restorable"):**

1. Run the workflow manually so you're testing today's dump, not a
   30-day-old one.
2. Download the latest `.dump` object from the R2 bucket.
3. Spin up a scratch Postgres — either `docker compose up -d` from this
   repo against a throwaway `POSTGRES_DB` name, or a disposable Supabase
   project. Not the real production database.
4. `pg_restore --clean --if-exists -d <scratch-db-url> nexus_backup_<date>.dump`
5. Sanity-check row counts against production for a couple of
   high-traffic tables (`select count(*) from tasks`, `from users`) —
   they should match what production had at backup time.
6. Tear down the scratch instance.
7. Log the date, result, and how long the restore took in
   `SESSION_LOG.md`. The restore time you measure here is your real
   RTO — PRD §13.12 requires this be defined before cutover, and a
   number you've actually measured is worth more than an estimate.

## Scheduler (PRD §12 / §10.6)

**Current production scheduler (verified 27 December 2026).** The
Railway `scheduler` service is deployed from `apps/scheduler/Dockerfile`
in the production environment. Railway reports its latest deployment as
successful. Runtime logs for 26–27 December show repeated
`maintenance run succeeded` entries at approximately 30-minute
intervals. This is live evidence that the scheduler process is running;
it does not replace checking the result of each individual maintenance
job.

Use the Railway scheduler as the single active scheduler for this
environment. Do **not** activate the n8n or cron-job.org alternatives
for the same maintenance jobs at the same time, or jobs may run twice.
The external alternatives in `n8n/nexus-maintenance-schedule.json` and
`scripts/setup-cron-job-org.mjs` are migration options only. Before
switching, plan a controlled handover, disable the current Railway
scheduler, verify no duplicate jobs, and check the new scheduler's
execution history.

Keep job ownership, timezone, retry behaviour and maintenance secrets
documented in one place.

## Personal keys bootstrap (Session 56)

`apps/api/src/scripts/ensurePersonalKeys.ts` runs in the pre-deploy step
after `ensurePlatformAdmins.js`. It registers keys generated elsewhere from
their SHA-256 only, via `PERSONAL_KEY_GRANTS="email|name|prefix|sha256[;…]"`.
Used once to connect Synergia: Synergia's database generated the key and
kept it; Nexus only ever received the fingerprint. Idempotent, additive; a
key revoked in Settings → Account stays revoked. Normal keys are created by
people themselves in Settings → Account.
