# Legacy FastAPI service

`backend/app`, `backend/alembic`, and `backend/worker` are retained for historical reference. They are outside the supported CRM runtime. Do not run Alembic against the Supabase database or deploy the FastAPI service alongside the Next.js API: it has a separate schema, authentication model, and business rules.

The active application is Next.js in `app/` with versioned Supabase migrations in `supabase/migrations/`. The Vobiz media edge in `backend/vobiz-edge/` remains an active, separate Node process and is not part of this legacy FastAPI service.

For historical reproduction only, the FastAPI dependencies are listed in `backend/requirements.txt`. Its `.env.example` is a template; no production credentials belong in this directory.
