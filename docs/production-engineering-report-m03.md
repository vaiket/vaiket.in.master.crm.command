# Milestone 03 engineering report

Date: 2026-12-27. **Readiness: 61/100, NO-GO.** Scope: repository changes, a read-only live Supabase inventory, isolated PostgreSQL tests, and local synthetic voice tests. No live migration, VPS deployment, DNS change, real call, or production-data write occurred. The developer `.env.local` was not changed or copied into a release.

## Findings addressed

| Audit ID | Result | Evidence and limit |
| --- | --- | --- |
| H5 | Local implementation complete; live blocked | Service-only atomic reservation/settlement RPCs in migration 011; organization, actor, daily, concurrency and expiry limits; environment kill switch. SQL fixtures and two truly concurrent reservation attempts pass. AI spending is disabled by default. Provider prices and Google TTS cost remain estimates; policy and migration are not live. |
| H6 | Local delivery path prepared; live blocked | Edge writes consented WAV to a persistent checksummed spool before sending. Retry scan runs at startup and every 30 seconds. CRM uses stable object keys, a pending row, object metadata and full GET hash verification before marking ready. Migration 012 grants service updates and permits equal-content recordings. Tigris failure behavior is not live-tested. |
| H7 / M4 | Local bounds added; sustained load outstanding | Default four concurrent sessions, 15-minute lifetime, 90-second idle timeout, 32 MB recording PCM cap, 2 MB utterance cap, WebSocket backpressure termination, cache eviction, and graceful stop. A synthetic one-session media test and an over-limit connection test pass. Four-call sustained CPU/RSS behavior has not been measured. |
| M2 | Partial local monitoring | CRM readiness checks Supabase; edge liveness responds locally; one-minute monitor template checks local/public endpoints, CPU, RAM, disk, spool, stuck calls/recordings and expired AI reservations. Callback, recording and AI budget failures emit fixed-field logs. Units and alert delivery are not installed or verified. |
| C3 / H3 | Configuration prepared | Named tunnel template has both required loopback ingress routes and a 404 catch-all. `cloudflared tunnel ingress validate` and three local route matches pass. DNS, HTTPS/WSS, Access, provider callbacks and restart behavior are unverified live. |
| H4 | Procedure and synthetic rehearsal prepared | `pg_dump` → age script and isolated restore template; independent encrypted recording-object copy plan. Local synthetic dump/restore matched seven table counts. No live encrypted backup or Tigris restore has been performed. |
| Production feature integrity | Partial | Planned navigation entries and inert global search are labeled. Campaign page states automatic dialing is not connected. WhatsApp remains explicitly marked demo. Existing CRM pages and routes were preserved. |

## Live findings and blockers

The read-only live inspection found `disable_signup:false`, an active automatic profile trigger, cascade delete actions on profile/Auth and call-history/lead foreign keys, and no `supabase_migrations.schema_migrations` ledger. The live schema has 40 public tables with RLS enabled, 42 policies, 91 indexes, and only 10 public functions; several call RPCs expected by repository migrations are absent. Live before-migration counts: 1 Auth user/profile, 39 leads, 32 business profiles, 36 business phones, 38 conversations, 208 messages, 29 call-history rows, 1,168 call events, and 16 recordings. See [live compatibility report](live-database-compatibility-m03.md). No live admin/manager/two-agent boundary test was possible with the one existing identity.

Deployment remains blocked by live signup and schema drift (C2/H1/M6), unverified backup and Tigris recovery (H4/H6), unapplied migrations 010–012, absent VPS/systemd and tunnel runtime verification (C3/H3), missing owned alert delivery and sustained voice load data (M2/H7), and AI provider pricing validation (H5). The 76 broad `anon`/`authenticated` `TRUNCATE` grants found in metadata require role/access review; exploitability through the public API was not established. Do not replay all migrations or apply 010–012 in isolation.

## Migration and rollback proposals

- `202612270010_production_security.sql` from the prior milestone is still proposed only; live Auth settings and schema must first be reconciled.
- `202612270011_ai_budget.sql` adds service-only policy/reservation tables and atomic RPCs. Its default policy is disabled with zero limits; enabling it needs an approved spending policy and verified provider rates.
- `202612270012_recording_delivery.sql` grants the service role recording updates and replaces the global unique checksum index with a normal checksum index. Existing rows and object keys remain intact.
- First take and restore-test an encrypted PostgreSQL backup and independent recording object copy. Compare actual object definitions, staff grants, row counts, and foreign keys. Apply a reviewed forward reconciliation migration in a separate approved window. Application rollback changes a symlink only; database rollback requires a separately approved forward correction or recovery plan.

## Before and after local verification

| Check | Prior milestone | Milestone 03 local result |
| --- | --- | --- |
| Production build | 43/43 pages | 43/43 pages, pass |
| TypeScript / lint | pass | pass / pass |
| Unit tests | 25/25 | 27/27, including kill switch and recording retry |
| Callback integration | 3/3 | 3/3 |
| Voice synthetic tests | one mocked media call | mocked media/AI/call-start pass; second concurrent session rejected HTTP 503 |
| Disposable migrations | 24 | 26, full and smoke SQL suites pass |
| Atomic budget race | not covered | one reservation admitted, one denied |
| PostgreSQL restore | not proven | synthetic `pg_dump`/`pg_restore` counts matched `1|1|1|1|1|1|1` |
| Spreadsheet import | `.xlsx`/`.xls` pass | both pass |
| Dependency scan | 0 known npm advisories | `npm audit`: 0 total across 581 dependencies |
| Tunnel ingress | voice example only | two domains and unmatched 404 validate locally |

The production build read the local developer `.env.local` for public build variables, as Next.js reports. This did not initiate calls. A deployment release must contain no local environment files and must receive reviewed public build variables separately. `git diff --check` found no whitespace errors. No Ubuntu `systemd-analyze`, Bash, age, Tigris, Cloudflare live connectivity, live WSS, or measured voice CPU/RSS test was available on this Windows host.

## Files changed in this milestone

- Runtime/configuration and UI: `.env.example`, `README.md`, `package.json`, `components/crm-shell.tsx`, `app/campaigns/page.tsx`, `app/api/health/ready/route.ts`.
- AI: `lib/ai/budget.ts`, `lib/ai/provider-error.ts`, `lib/ai/providers.ts`, `lib/ai/tts.ts`, `app/api/ai-agents/respond/route.ts`, `app/api/ai-agents/transcribe/route.ts`, `app/api/ai-agents/synthesize/route.ts`, `app/api/ai-agents/synthesize-stream/route.ts`, `app/api/telephony/vobiz/media-turn/route.ts`.
- Voice/recording/monitoring: `backend/vobiz-edge/server.ts`, `lib/telephony/recording-spool.ts`, `lib/tigris/server.ts`, `app/api/telephony/vobiz/recording/route.ts`, `app/api/telephony/vobiz/events/route.ts`, `scripts/monitor-local.mjs`.
- Database/tests: `supabase/migrations/202612270011_ai_budget.sql`, `supabase/migrations/202612270012_recording_delivery.sql`, `lib/supabase/database.types.ts` (regenerated), `scripts/run-db-smoke.mjs`, `scripts/test-vobiz-media.mjs`, `scripts/test-vobiz-session-limits.mjs`, `scripts/test-backup-restore.mjs`, `scripts/inspect-live-auth.mjs`, `scripts/inspect-live-readonly.mjs`, `tests/sql/ai_budget.sql`, `tests/integration/concurrent-budget.mjs`, `tests/unit/ai-budget.test.ts`, `tests/unit/recording-spool.test.ts`.
- Infrastructure/documentation: `infra/backup/backup-postgres.sh`, `infra/backup/restore-isolated.sh`, `infra/backup/README.md`, `infra/cloudflared/vaiket-named-tunnel.example.yml`, `infra/deploy/prepare-release.sh`, `infra/deploy/activate-release.sh`, `infra/systemd/vaiket-crm.service`, `infra/systemd/vaiket-voice.service`, `infra/systemd/vaiket-tunnel.service`, `infra/systemd/vaiket-monitor.service`, `infra/systemd/vaiket-monitor.timer`, `infra/systemd/journald-vaiket.example.conf`, `docs/live-database-compatibility-m03.md`, `docs/production-deployment-m03.md`, this report.

The working tree also contains uncommitted changes from the prior milestone, listed in `docs/production-security-report.md`; they were preserved. No git commit or deployment was made.

## Manual verification and next milestone

Obtain an approved age public recipient and independent backup destination, then prove a timed recovery of a scrubbed live PostgreSQL backup plus Tigris objects. Reconcile the live schema and disable public signup in an approved Supabase change; verify unprovisioned/admin/manager/two-agent access with test identities. Validate migration 010–012 preconditions on the restored copy before any live application. On a disposable Ubuntu 24.04 host, verify service units, file permissions, release switch/rollback, journal retention, network recovery, and a four-call synthetic load with measured CPU/RSS. Connect monitoring logs to an owned alert destination. Only then review VPS rollout with dialing disabled, followed by approved DNS/Auth changes and HTTPS/WSS/provider callback checks. Outbound calls and AI spending remain separate approval gates.
