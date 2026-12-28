# Consolidated Vaiket CRM source release — 2026-12-28

This document records the reviewed source handoff on the existing `codex/milestone-02-completion` branch. It is not a deployment approval or a production activation record. The operator will update the existing production installation manually. This source review did not access the VPS, deploy services, create a VPS release directory, or initiate a call.

## Integrated source

- Merged the supplied local VPS authentication archive into the login and Supabase session source. Login destinations are constrained to local paths, session redirects use the configured canonical `https://command.vaiket.in` origin, refreshed cookies survive redirects, and protected routes fail closed when Supabase configuration is absent. Added focused unit tests. The archive itself is excluded from Git.
- Kept production CRM and internal Voice-to-CRM traffic on loopback port 5000, Voice on 8787, and the independent SaaS on port 3000. The CRM production preflight now requires `CRM_PUBLIC_ORIGIN=https://command.vaiket.in`; the public example includes the setting.
- Integrated call-state recovery, AI budget readiness, voice diagnostics, recording association, transcript ordering, spool lifecycle, and English media regressions. The CDR reader accepts an explicit terminal status or a matching answered CDR with end time and `NORMAL_CLEARING`. Unknown or incomplete CDRs remain unresolved.
- Included the manual test-number exception and CDR migrations with their isolated SQL regressions. Static English WAV files are test fixtures required by the offline media regression.

## Final local checks

| Check | Result |
| --- | --- |
| `npm test` | Passed: media simulation, one-session limit, fake Sarvam stream, mocked call start, 64 unit tests, 3 API integration tests. No live provider request or call. |
| TypeScript and ESLint | `tsc --noEmit --incremental false` and `npm run lint` passed. |
| Clean source build | Passed under Node 24.13.0 with 43 static pages and no environment files copied into the build source. Placeholder public Supabase values were used. Next emitted its existing Supabase Edge Runtime `process.version` warning. |
| Isolated SQL | `run-db-smoke.mjs cdr-after-004` passed with 003 applied after 004, unchanged eligibility/admission functions, CDR regression, and function-only rollback. `npm run test:db:smoke` passed all 30 migrations and synthetic security/budget/customer tests. Disposable databases were dropped and the local cluster stopped. |
| Local Ubuntu deployment mocks | Shell syntax, 10 activation cases, 6 preparation cases, and draft archive integrity passed. The mock tests touched no VPS or SaaS service. |
| Production dependency audit | `npm audit --omit=dev --audit-level=high` returned 0 vulnerabilities for the current lockfile. |
| Source screening | Pending text files had no match for private-key, token, JWT, or direct credential-assignment patterns. Git ignores local environment files, backups, `.runtime`, build output, dependencies, and the supplied authentication archive. |

## Production migration and operator handoff

The production database was previously observed with the manual test-number exception from `202612280004_manual_test_number_exception.sql` present and `crm_finalize_vobiz_cdr` absent. **Only `202612280003_vobiz_cdr_reconciliation.sql` remains required for the CDR code path in that live schema; do not reapply 004.** The operator must compare the live schema again and follow the reviewed backup, restore, and migration procedure before any DDL. A fresh database applies both files in filename order as part of the full migration chain.

The operator must set `CRM_PUBLIC_ORIGIN` in the external CRM runtime environment, verify its effective public URL and Supabase keys without copying secrets into the release, and confirm the intended dialing and AI spending switches. The source handoff does not change runtime flags. The existing one-concurrent-call guard, consent, DNC, ownership, authentication, and history rules remain in place.

The signed callback 401 reported in earlier evidence and the latest completed call's future CRM `ended_at` timestamp require operator investigation and a controlled acceptance check. The isolated build and mocked regressions do not establish live provider behavior or authorize a production call.

## Exclusions

No `.env*` credentials, private backups, local production budget change record, `.runtime` content, supplied authentication archive, temporary source archive, `node_modules`, `.next`, or generated TypeScript build artifacts belong in the commit. The English WAV files are intentional test fixtures used by the offline regression.
