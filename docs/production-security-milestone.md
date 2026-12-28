# Production security milestone: review plan

This repository is prepared for review. Nothing here has been deployed to the VPS, applied to live Supabase, or used to place a real call.

## Runtime and configuration

- Use Node.js **24.13.0** for development, CI, tests, the Next.js process, and the Vobiz edge process. The startup check rejects another runtime or a missing native WebSocket.
- Supply process environment through a protected VPS environment file. The release directory must contain no `.env`, `.env.local`, `.env.production`, or `.env.production.local`; the startup check rejects them so Next cannot load unvalidated values after the check. Only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` belong in the browser. `SUPABASE_SECRET_KEY` and all provider credentials stay server side. Do not commit filled environment files.
- Required for the CRM: `NODE_ENV=production`, the two public Supabase values, and `SUPABASE_SECRET_KEY`. The Supabase URL must use HTTPS. `TELEPHONY_DIALING_ENABLED=false` and `VOBIZ_MEDIA_SIMULATION=false` are the initial values.
- Required for the voice edge before it starts: `VOBIZ_AUTH_TOKEN`, `VOBIZ_MEDIA_SECRET`, `VOBIZ_EDGE_SECRET`, `VOBIZ_CRM_INTERNAL_ORIGIN=http://127.0.0.1:5000`, and `VOBIZ_EDGE_PORT=8787`. Public callbacks must be `https://voice.vaiket.in/api/telephony/vobiz/answer`, `https://voice.vaiket.in/api/telephony/vobiz/events`, and `wss://voice.vaiket.in/ws`. The edge listens on loopback; the tunnel or ingress supplies public TLS and WSS. The independent SaaS keeps port 3000.
- Only when outbound dialing is approved: set `TELEPHONY_DIALING_ENABLED=true` and supply `VOBIZ_AUTH_ID`, `VOBIZ_AUTH_TOKEN`, `VOBIZ_FROM_NUMBER`, the three public callback URLs, `VOBIZ_MEDIA_SECRET`, `VOBIZ_CALLBACK_CONTEXT_SECRET`, `VOBIZ_EDGE_SECRET`, and an active AI agent. `VOBIZ_DEFAULT_AGENT_ID` is needed for inbound calls. No call should be made during this milestone.
- AI workflows require provider credentials for the enabled agent: `GROQ_API_KEY` and `SARVAM_API_KEY` for the usual voice path, or the selected OpenAI/Google credentials. Optional model, retry, latency, VAD, and cost settings are documented in the root `.env.example`.
- Recording storage requires `TIGRIS_BUCKET_NAME`, `TIGRIS_ACCESS_KEY_ID`, `TIGRIS_SECRET_ACCESS_KEY`; endpoint, region, and signed URL lifetime have template defaults. Confirm bucket retention and backups before enabling recordings.
- `backend/.env.example` and `backend/app` are legacy FastAPI/Asterisk material, not the Next.js/Vobiz production environment. The unused localhost API client was removed.

`node scripts/check-production-env.mjs` validates the application process environment without printing secret values. Production startup runs it automatically. The production callback checks also reject localhost and temporary tunnel hosts.

## Database migration proposal

`supabase/migrations/202612270010_production_security.sql` is additive and has **not** been applied live. It removes the automatic profile trigger, revokes authenticated profile inserts/deletes, changes Auth user and call-history lead foreign keys to `RESTRICT`, adds an admin-only transactional employee provisioning RPC with an audit table, and adds a hash-only webhook receipt table. The migration deletes no rows and does not reset any table. Existing leads, profiles, conversations, call history, and recordings remain in place.

Before approval to apply live, take and restore-test a PostgreSQL backup and verify object-storage copies. Compare the live migration ledger, grants, RLS policies, row counts, profile roles, and lead ownership with this repository. Check for schema drift and long-running transactions. Apply the migration in a controlled window with dialing disabled, then verify constraints, grants, indexes, and RLS. If a fault appears, stop traffic and use a forward correction; restore from backup only under an approved recovery procedure. Do not drop the new audit or receipt tables to roll back, since they may contain newly written evidence.

Employee provisioning sequence after migration: disable public signups in the **live Supabase Auth dashboard**; have an administrator invite or create an Auth account; then an existing CRM admin calls `POST /api/employees/provision` with the existing `userId`, `fullName`, and role `agent` or `manager`. The RPC creates the profile and audit event in one transaction. Bootstrap and offboarding remain manual: verify the first admin against the existing profile, and disable departed Auth accounts rather than deleting identities. The endpoint cannot create an admin, and an unprovisioned Auth user receives no staff data under RLS.

## Local and live verification

Local checks: `npm test`, `npm run test:db`, `npm run test:db:smoke`, `npx tsc --noEmit`, `npm run lint`, `npm run build`, and `npm audit`. Database runners create uniquely named databases on loopback PostgreSQL and drop them afterward. The SQL fixture tests unprovisioned, agent, manager, and admin boundaries and verifies that customer history survives a blocked lead deletion.

Live verification still required after explicit approval: inspect Auth signup and invitation settings, test an unprovisioned account and two agents with disjoint ownership, check manager/admin writes, inspect RLS and RPC grants through authenticated tokens, verify signed callbacks and legitimate retries through `voice.vaiket.in`, verify `command.vaiket.in` HTTPS, tunnel persistence and restart, recording storage and restore, and monitor logs for PII. Confirm rate limits at the public ingress; the application limiter is per process. Do not use real customer data or place outbound calls during these checks without separate authorization.

There is no payment authentication or card-processing integration in the active application. If one is introduced, review the provider flow, PCI scope, credential storage, webhook verification, and data retention before deployment.
