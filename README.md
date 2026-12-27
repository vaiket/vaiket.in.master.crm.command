# Vaiket CRM

Vaiket CRM Command is a [single-organization internal operating system](docs/internal-crm-architecture.md) for Vaiket employees and Vaiket-operated AI agents.

The supported CRM runtime is Next.js App Router with Supabase authentication, PostgreSQL and RLS. Server routes live in `app/api/`; shared server authorization is in `lib/server/`; the database contract is in `supabase/migrations/`. `lib/supabase/database.types.ts` is generated from the complete migration chain on a disposable local PostgreSQL database.

## Local application

Use Node.js 18.18 or newer. Install dependencies and copy `.env.example` to `.env.local`, then provide the Supabase URL, publishable key, and server-only `SUPABASE_SECRET_KEY` for authorization and trusted RPC calls. Keep the secret key and provider credentials server-side. Public signup is disabled.

```bash
npm install
npm run dev
```

## Schema and validation

Migrations are ordered by filename. The Milestone 01 migrations start at `202612270001_milestone01_security_calls.sql` and end at `202612270009_milestone01_ai_history.sql`. They were checked against an isolated local PostgreSQL 18 cluster with the Supabase stand-ins in `tests/sql/bootstrap.sql`. Review a database backup, grants, user ownership assignments, and the migration plan before applying to any live Supabase project. No live migration is part of this repository change.

```bash
npm test
npm run lint
npm run build
# With an isolated PostgreSQL 18 server on localhost:55432:
npm run test:db
```

`tests/run-db-tests.ps1` creates a disposable local database, applies every migration, runs RLS/consent/knowledge/import tests, tests two concurrent call requests, and refreshes database row types. It must never target a live database.

## Communication status

Manual Vobiz calling is implemented behind `TELEPHONY_DIALING_ENABLED` and database consent admission. It requires a configured Vobiz account, signed callbacks, an active AI agent, recorded consent evidence, and a reachable public media endpoint. Provider behavior and customer audio have not been verified by the local tests. The Vobiz media edge in `backend/vobiz-edge/` is an active Node process for that integration.

Asterisk/SIP and cellular audio injection have no verified call-control and two-way media adapter; the Asterisk status endpoint remains blocked. The WhatsApp screen is an illustrative demo with no provider connection. The generic `[section]` page marks planned screens explicitly. Historical FastAPI and Alembic code in `backend/app` and `backend/alembic` is inactive; see `backend/README.md`.
