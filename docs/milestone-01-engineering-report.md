# Vaiket CRM 2.0 — Milestone 01 engineering report

## Outcome

The Next.js/Supabase implementation now has server-verified staff authorization, ownership-aware RLS, database-enforced call eligibility, atomic Vobiz admission, durable callback storage, transactional imports and knowledge writes, and an isolated database test harness. All nine new migrations passed on a fresh local PostgreSQL 18 database. The existing mocked Vobiz regressions, new unit and API tests, TypeScript, ESLint, and production build passed. No production deployment, live database migration, or live call was performed.

The code is ready for a reviewed staging rollout. Production readiness remains conditional on applying the migrations to a staged copy of the actual Supabase schema, reviewing existing ownership assignments and grants, and testing provider callbacks and media with approved non-customer test data. Cellular audio and Asterisk/SIP remain unverified.

## Implemented

### Architecture and authorization

- `app/api` and Supabase are the primary runtime. `backend/app`, `backend/alembic`, and `backend/worker` are marked inactive in `backend/README.md`; `backend/vobiz-edge` remains the active Node media edge.
- `lib/server/auth.ts` verifies a server session and reads the authoritative profile role. Manager-only API mutations use it. Database roles cannot update `profiles.role`; authenticated users can update only `full_name`.
- Customer, call, recording, transcript, conversation, message, memory, import, and consent-event policies use assigned lead ownership or manager access. Business profile edit/archive RPCs now require ownership. Sensitive provider and configuration writes are restricted.
- `scripts/generate-db-types.mjs` generates table row/insert shapes, enum values, and RPC signatures from the complete local migration chain into `lib/supabase/database.types.ts`. The SDK clients remain unparameterized because wiring the generated schema into the installed Supabase SDK surfaced broad legacy query typing errors; this is a type-safety follow-up.

### Customer identity and consent

- Added `customer_contacts`, `identity_merge_candidates`, `business_profiles.created_by_import_id`, and import compensation state. Duplicate phones or name/city matches become review candidates; no automatic customer merge occurs.
- `crm_import_business_dataset` commits an import and audit rows together. A failed row rolls the transaction back. `crm_compensate_import` archives untouched imported businesses and retains leads, phones, import rows, and history; businesses with calls, verification, or activity require review.
- `crm_list_businesses` serves paginated, ownership-filtered results and facets. The leads screen uses it instead of loading the entire business table.
- `crm_call_eligibility` is the common decision for manual Vobiz admission, queue insertion, and smart-list readiness. It checks exact phone identity, consent evidence, DNC and opt-out, business archival, local contact windows, retry/cooldown, and recent attempts. Direct authenticated consent edits are blocked by triggers; consent changes run through evidence-producing RPCs.

### Telephony and AI history

- `call_attempts` stores a request ID and CRM call identity. A database transaction lock admits one active manual call globally; the service-role RPC enforces the verified staff actor and assigned lead ownership. Repeated request IDs return the existing attempt without another provider POST.
- Vobiz start and answer callbacks have signed context, validated provider/edge signatures, bounded callback bodies, durable `provider_webhook_events`, duplicate keys, out-of-order state guards, and inbound conversation deduplication. Pending callbacks are reconciled after call start and through a manager-only reconciliation endpoint. Unconfirmed/stale calls remain blocked for review; no automatic redial occurs.
- `lib/telephony/provider.ts` defines a transport boundary and `vobiz-provider.ts` retains the current Vobiz request behavior. No Asterisk/SIP adapter was claimed as functional.
- Knowledge documents, FAQs, base/category/tag configuration, agent scopes, retrieval source logs, and browser test turns use atomic SQL procedures. Version snapshots and audit rows remain attached to each saved version. AI response API validates session ownership and input bounds before provider use and surfaces a tracking warning if post-response history persistence fails.
- Dashboard call and consent metrics use exact counts. Smart-list counts now use live database rules. Recording storage summary uses a database aggregate.
- Placeholder sections and WhatsApp demo content are labeled. Queue status controls are described as status changes; they do not imply an operating dialer or retry worker.

## Changed files

- Database: `supabase/migrations/202612270001_milestone01_security_calls.sql` through `202612270009_milestone01_ai_history.sql`.
- Server: `lib/server/auth.ts`, `lib/server/knowledge.ts`, `lib/telephony/{callback-context,provider,vobiz-callback,vobiz-provider}.ts`, `lib/ai/knowledge.ts`, `lib/crm/queue.ts`, `lib/supabase/database.types.ts`, and the affected `app/api/` routes for Vobiz, AI agents, knowledge, recordings, storage, imports, and business listing.
- UI and documentation: `app/{leads,live-calling,smart-lists,calling-queue,whatsapp}/page.tsx`, `app/page.tsx`, `app/[section]/page.tsx`, `components/leads/business-actions.tsx`, `.env.example`, `README.md`, `backend/README.md`, and this report.
- Tests and tooling: `tests/sql/`, `tests/unit/`, `tests/integration/`, `tests/run-db-tests.ps1`, `scripts/generate-db-types.mjs`, and `package.json`.

## Database migrations

1. `202612270001_milestone01_security_calls.sql`: profile role grant, consent guards and eligibility, call attempts, durable callback processing and reconciliation.
2. `202612270002_milestone01_knowledge.sql`: document/FAQ version and audit procedures.
3. `202612270003_milestone01_customer_import.sql`: identity candidates, transactional import, archival compensation, paginated listing.
4. `202612270004_milestone01_access_queue.sql`: sensitive-record RLS, inbound session deduplication, eligible queue procedure, smart-list counts.
5. `202612270005_milestone01_manager_config.sql`: managerial configuration policies.
6. `202612270006_milestone01_knowledge_config.sql`: atomic knowledge and agent configuration procedures.
7. `202612270007_milestone01_consent_evidence.sql`: lead consent events, opt-out timestamps, and owner defaults.
8. `202612270008_milestone01_customer_access.sql`: owner-scoped customer policies and safe profile wrappers.
9. `202612270009_milestone01_ai_history.sql`: atomic AI retrieval and browser test history, exact recording storage aggregate.

These are version-controlled and preserve existing records. They have **not** been applied to Supabase.

## Test evidence

- `tests/run-db-tests.ps1`: passed on a fresh, isolated PostgreSQL 18 database. Applied all original and nine new migrations; passed role escalation, direct consent and call-RPC bypass, ownership/RLS, recorded consent, DNC, contact hours, duplicate/out-of-order callbacks, inbound deduplication, knowledge rollback, import duplicate/compensation, queue eligibility, customer profile workflow, and two concurrent call-admission connections.
- `npm.cmd test`: passed existing mocked Vobiz media, fake Sarvam stream, and call-start suites; 3 new unit and 2 new API integration tests passed. Tests use mock providers and synthetic data.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false`: passed.
- `npm.cmd run lint`: passed with zero warnings.
- `npm.cmd run build`: passed, including all 40 generated static pages and API route compilation.
- `git diff --check`: passed.

The local PostgreSQL bootstrap emulates Supabase auth roles and RLS. It does not replace a staging test against actual Supabase Auth, PostgREST, Storage, and deployed grant configuration.

## Remaining blockers and risks

- The live Supabase schema, existing grants, row ownership, and data distribution were not available to the isolated test cluster. Existing unassigned leads will be manager-visible only until assigned. Review and backfill ownership before rollout.
- Vobiz provider behavior, public webhook ingress, media audio, recordings, and customer-facing communication were not tested live. Manual dialing must remain behind `TELEPHONY_DIALING_ENABLED` until an approved staging check.
- Reconciliation persists and replays callbacks and flags stale calls, but there is no scheduled provider CDR poll or automatic review worker. Unconfirmed calls can block subsequent admission until reviewed.
- Asterisk/SIP and two-way cellular audio have no verified adapter. WhatsApp is a demo. Duplicate candidates have no merge execution UI. Generic CRM sections remain planned for Milestone 02.
- Stored `spending_limits` are not yet an atomic provider budget gate. Usage tracking failures are logged, but deferred media usage writes can still fail after a provider operation. Add durable reservations and monitoring before autonomous, high-volume AI operation.
- Generated schema types are checked in, but the existing Supabase client calls are not yet fully typed against them. Complete the query typing migration alongside the Milestone 02 customer UI work.
- Browser and UI behavior was validated by build and test harnesses, not an end-to-end staging browser session with a populated Supabase project.

## Rollback and rollout

1. Before staging or production application, capture a database backup and record the current deployment commit, RLS policies, grants, and ownership distribution. Review migrations in filename order and test them against a restored staging copy.
2. If application behavior fails before migrations are applied, restore the previous application release. The milestone implementation is committed on `codex/milestone-01`; retain its report and commit for review.
3. If migrations have been applied, keep the new tables and historical rows. Restore the previous application release only after verifying its API calls against the new, stricter grants. Use a reviewed **forward compensation migration** for any policy or grant change that must be rolled back. Do not drop call attempts, consent events, import rows, or knowledge versions to roll back a release.
4. Keep dialing disabled during rollback and reconcile any active/unconfirmed call against the provider before another attempt.

## Milestone 02 readiness

The database now has owned leads, business phones, contacts, merge candidates, calls, recordings, conversations, and audit history for a Customer 360° interface. Milestone 02 should start with staging schema/ownership validation, customer identity review and merge UX, full typed Supabase query adoption, and end-to-end CRM browser tests. Autonomous messaging and calling should wait for provider budget gates, scheduler/reconciliation operations, and approved communication channel verification.
