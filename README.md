# Vaiket CRM

Vaiket CRM Command is a [single-organization internal operating system](docs/internal-crm-architecture.md) for Vaiket employees and Vaiket-operated AI agents.

The supported CRM runtime is Next.js App Router with Supabase authentication, PostgreSQL and RLS. Server routes live in `app/api/`; shared server authorization is in `lib/server/`; the database contract is in `supabase/migrations/`. `lib/supabase/database.types.ts` is generated from the complete migration chain on a disposable local PostgreSQL database.

## Local application

Use Node.js 24.13.0 (see `.nvmrc` and `.node-version`). Install dependencies and copy `.env.example` to `.env.local`, then provide the Supabase URL, publishable key, and server-only `SUPABASE_SECRET_KEY` for authorization and trusted RPC calls. Keep the secret key and provider credentials server-side. Public signup must be disabled in the Supabase project; the new migration also removes automatic staff profiling.

```bash
npm install
npm run dev
```

## Schema and validation

Migrations are ordered by filename. The production security, AI budget, and recording delivery proposals are `202612270010` through `202612270012`. They were checked against an isolated local PostgreSQL 18 cluster with the Supabase stand-ins in `tests/sql/bootstrap.sql`. The [live compatibility report](docs/live-database-compatibility-m03.md) found schema drift and public signup still enabled, so do not apply these files to live Supabase without reconciliation and a verified backup. No live migration is part of this repository change.

```bash
npm test
npm run lint
npm run build
# With an isolated PostgreSQL 18 server on localhost:55432:
npm run test:db
npm run test:backup-restore
```

`npm run test:db` creates and drops a disposable local database, applies every migration, runs RLS/consent/knowledge/import tests, tests two concurrent call requests, and refreshes database row types. `npm run test:db:smoke` runs a second synthetic customer and security fixture. Both runners require a loopback PostgreSQL server and must never target a live database.

AI provider requests are budget gated and remain disabled by default. Recording delivery uses a persistent checksummed spool on the voice edge. Production configuration, release, tunnel, backup, and rollback proposals are in the [Milestone 03 deployment plan](docs/production-deployment-m03.md) and [backup runbook](infra/backup/README.md). They have not been deployed.

## Communication status

Manual Vobiz calling is implemented behind `TELEPHONY_DIALING_ENABLED` and database consent admission. It requires a configured Vobiz account, signed callbacks, an active AI agent, recorded consent evidence, and a reachable public media endpoint. Provider behavior and customer audio have not been verified by the local tests. The Vobiz media edge in `backend/vobiz-edge/` is an active Node process for that integration.

Asterisk/SIP and cellular audio injection have no verified call-control and two-way media adapter; the Asterisk status endpoint remains blocked. The WhatsApp screen is an illustrative demo with no provider connection. The generic `[section]` page marks planned screens explicitly. Historical FastAPI and Alembic code in `backend/app` and `backend/alembic` is inactive; see `backend/README.md`.
