# Production security and core stabilization: engineering report

Date: 2026-12-27. Scope: local repository implementation and isolated tests. **Status: NO-GO for production deployment.** No VPS deployment, DNS change, live migration, real outbound call, or production-data operation was performed.

## 1. Findings addressed

| Audit ID | Result | Evidence |
| --- | --- | --- |
| C1 | Resolved in code and local runtime | Node 24.13.0 is pinned in `package.json`, `.nvmrc`, `.node-version`, and CI. Native WebSocket is checked. Callback integration tests pass on Node 24.13.0. |
| C2 | Remediation prepared; live finding remains open | The local Supabase config disables signup, migration 010 removes the auto-profile trigger, and only an existing admin can provision an invited user through an audited RPC. Live Auth settings and migration still need approval and verification. |
| H1 | Repository review and isolated verification complete; live finding remains open | All 24 migrations apply in disposable PostgreSQL. SQL tests cover RLS, role, cross-agent, and call admission boundaries. The live schema and Auth configuration have not been compared. |
| H8 | Resolved locally | The vulnerable npm registry `xlsx` 0.18.5 was replaced with the [official SheetJS distribution](https://docs.sheetjs.com/docs/getting-started/installation/frameworks/), pinned to its versioned 0.20.3 CDN tarball and lockfile integrity hash. Both `.xlsx` and `.xls` synthetic fixtures parse. |
| M1 | Resolved locally | Next's transitive PostCSS is overridden to 8.5.23; final `npm audit` reports zero advisories. |
| M6 | Migration prepared; live finding remains open | Profile/Auth and call-history/lead foreign keys become `ON DELETE RESTRICT`; synthetic deletion test proves call history is retained. |
| M7 | Implemented locally; live finding remains open | Hashed Vobiz nonce and payload receipts reject changed-body replay while allowing exact provider retries. Requires migration 010 in live Supabase. |
| M8 | Resolved at application layer | All API JSON, text, and form bodies are bounded before parsing; staff, AI, callback, dialing, and media routes have bounded in-process rate limits. Public ingress limits still need configuration. |
| H2 | Mitigated for production startup | Dialing defaults off, callback URLs must use `voice.vaiket.in`, and startup rejects local `.env` files. Existing developer `.env.local` was not changed. |

## 2. Remaining findings and deployment blockers

1. **C2/H1:** Live Supabase signup state, actual grants/RLS, migration ledger, and staff ownership remain unverified. Migration 010 has not been applied. Existing and first-admin profiles need a controlled live check.
2. **C3/H3:** `command.vaiket.in` and `voice.vaiket.in` ingress/DNS, persistent tunnel routing, TLS/WSS, and service restart supervision are not deployed or verified.
3. **H4:** Database and recording object-storage backup, restore tests, and rollback operations remain unproven.
4. **H5/H6/H7:** AI cost budgets, recording upload failure reconciliation, edge media memory and call concurrency limits require a later milestone and load testing. The recording API now limits concurrent uploads to two per process, but the edge still buffers call audio.
5. **M7/M8:** Production nonce receipts depend on migration 010. Application rate limits are per process; configure shared ingress limits and verify legitimate callback burst/retry behavior.
6. Monitoring/alerting, live provider connectivity, and real customer audio remain unverified. There is no active payment or card-data integration to test.

The local working tree contains a pre-existing `.env.local` with development dialing settings. The production startup check rejects any `.env.local` in the release directory. The local Supabase CLI files were already untracked before this milestone; `supabase/config.jsonc` was edited but is still untracked and must be reviewed for inclusion.

## 3. Database plan and preservation

Migration proposal: `supabase/migrations/202612270010_production_security.sql`. It drops only the automatic signup trigger/function, changes two foreign keys to `RESTRICT`, revokes authenticated profile creation/deletion, and adds an employee provision audit table, a service-only transactional provisioning RPC, and hash-only webhook receipts. It does not delete, reset, or truncate production data. No live migration has been applied. The review, backup, validation, forward correction, and separate live verification steps are in `docs/production-security-milestone.md`.

## 4. Before and after verification

| Check | Before audit | After this milestone (local only) |
| --- | --- | --- |
| Node | 20.18.0, unsupported for this Supabase WebSocket path | 24.13.0 pinned; runtime check passes |
| Callback integration | Failed on Node 20 WebSocket | 3/3 pass on Node 24, including changed-body replay |
| Unit | 16 pass when run explicitly; wildcard npm script failed on Windows | 25/25 pass through portable script |
| Production build | Passed before remediation | Passed after remediation; 43 pages generated |
| TypeScript and lint | Passed before remediation | Pass with zero errors/warnings |
| Vobiz mocked media, AI stream, call start | Passed before remediation | All pass; no real call |
| Isolated SQL/RLS | Repository migration chain previously checked | 24 migrations and full security/concurrency suite pass; second synthetic customer/security suite passes; disposable databases dropped |
| Spreadsheet import | Old parser vulnerable | Synthetic `.xlsx` and `.xls` import regression tests pass |
| npm advisories | Vulnerable spreadsheet and PostCSS dependencies | 0 total vulnerabilities in final `npm audit` |

CI now uses the pinned Node runtime. Live production verification remains separate and outstanding.

## 5. Files changed

Runtime, dependencies, and configuration: `.nvmrc`, `.node-version`, `.npmrc`, `.github/workflows/verify.yml`, `package.json`, `package-lock.json`, `tsconfig.json`, `.env.example`, `backend/.env.example`, `README.md`, `scripts/check-runtime.mjs`, `scripts/check-production-env.mjs`, `scripts/run-tests.mjs`, `scripts/run-db-smoke.mjs`, `tests/run-db-tests.ps1`, `backend/vobiz-edge/server.ts`, `lib/api.ts` (removed), `supabase/config.jsonc` (pre-existing untracked file, edited).

Auth, API, and data: `lib/server/auth.ts`, `lib/server/knowledge.ts`, `lib/server/rate-limit.ts`, `lib/server/request-body.ts`, `lib/telephony/webhook-replay.ts`, `lib/supabase/database.types.ts`, `supabase/migrations/202612270010_production_security.sql`, `app/api/employees/provision/route.ts`, `app/login/page.tsx`, `app/leads/page.tsx`, `app/api/leads/import/route.ts`, `app/api/leads/import/[id]/compensate/route.ts`, `app/api/ai-agents/route.ts`, `app/api/ai-agents/[id]/route.ts`, `app/api/ai-agents/[id]/knowledge/route.ts`, `app/api/ai-agents/ensure-seller-success/route.ts`, `app/api/ai-agents/respond/route.ts`, `app/api/ai-agents/sessions/route.ts`, `app/api/ai-agents/synthesize/route.ts`, `app/api/ai-agents/synthesize-stream/route.ts`, `app/api/ai-agents/transcribe/route.ts`, `app/api/knowledge-base/route.ts`, `app/api/knowledge-base/[id]/route.ts`, `app/api/knowledge-base/[id]/categories/route.ts`, `app/api/knowledge-base/[id]/tags/route.ts`, `app/api/telephony/vobiz/answer/route.ts`, `app/api/telephony/vobiz/events/route.ts`, `app/api/telephony/vobiz/calls/route.ts`, `app/api/telephony/vobiz/control/route.ts`, `app/api/telephony/vobiz/media-event/route.ts`, `app/api/telephony/vobiz/media-turn/route.ts`, `app/api/telephony/vobiz/recording/route.ts`.

Tests and documentation: `tests/unit/api-boundary.test.ts`, `tests/unit/production-env.test.ts`, `tests/unit/request-security.test.ts`, `tests/unit/spreadsheet-import.test.ts`, `tests/integration/vobiz-replay.test.ts`, `tests/sql/production_security.sql`, `tests/sql/milestone01_security_calls.sql`, `tests/sql/milestone01_access_queue.sql`, `tests/sql/milestone02_customer_fixture.sql`, `docs/production-security-milestone.md`, this report.

`supabase/.gitignore` and `supabase/README.md` were untracked before this milestone and were not modified.

## 6. Readiness and next milestone

**58/100, NO-GO** (previously 35/100). The increase reflects tested local runtime compatibility, a green build and test suite, zero known npm advisories, controlled employee provisioning code, and isolated RLS/retention proof. The score remains below deployment threshold because live Auth/RLS, migration, DNS/tunnel, backups, monitoring, and voice provider behavior have not been verified.

Next milestone: approve and execute the non-destructive live migration only after backup/restore rehearsal and schema comparison; then configure persistent HTTPS/WSS ingress and service supervision with dialing disabled, run live permission and callback checks, and prove backup/recording recovery before considering any real call.
