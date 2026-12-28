# Production manual test-number exception — 2026-12-28

Project: `siqeyxyszsohgidpuyjm`. Migration: `202612280004_manual_test_number_exception.sql`.

The existing lead for `+917992458570` already had a `00:00`–`24:00` Asia/Kolkata contact window and recorded consent. The migration added one enabled configuration row and one migration audit row. Only `crm_admit_vobiz_call` now uses `crm_manual_call_eligibility`. The original `crm_call_eligibility` function remains unchanged for campaigns and queue insertion. The manual function lifts only the three-calls-in-24-hours decision for the configured phone and lead. It still checks the 15-minute cooldown, consent, DNC, opt-out, staff access, contact window, and the existing one-active-call guard.

## Metadata backup and validation

No customer rows or complete production dump were exported. The metadata-only snapshot is in `.runtime/production-reconciliation/test-number-metadata-20261228-v2/`:

- `pre-migration-functions.sql` — live definitions of `crm_call_eligibility` and `crm_admit_vobiz_call`, including their original grants. SHA-256: `29ddd0d68363a15492c8a0d9247e9be99eac8e0a30cbb61a7eb9b98467e93e22`.
- `rollback.sql` — disables the exception, adds an audit row, restores the original admission definition and grants, and keeps call history and existing audit rows. SHA-256: `4e62aacf8375b1a3f3839033eb9333874b732a9ea9f575cf520e0854de5a8625`.
- `manifest.json` — project reference, capture time, original function source hashes, grants, and the fact that the exception objects did not exist before migration.

The hashes were checked, and the migration, backup restore, and rollback SQL were exercised in an isolated PostgreSQL 18 database. The full migration chain and `tests/sql/manual_test_number_exception.sql` passed. TypeScript and lint passed.

## Live result

At 07:07 UTC, manual eligibility for `+917992458570` was `eligible: true`, reason `manual_test_exception`. Standard eligibility for the same number remained `daily_attempt_limit`. All 29 other phone-bearing leads had identical manual and standard decisions, and the migration transaction compared their standard decisions before and after. Call history remained at 32 rows, including 13 for the test number. There were zero active calls. An authenticated check using the lead's assigned agent returned the same manual eligibility result; that role could not update the exception table directly.

No automatic dialing, redial, campaign execution, or provider call was started. The database has one `agent` profile and no `admin` profile at this time; the admin-only toggle RPC is available in the schema but needs an admin account for future interactive changes. The audited rollback SQL remains operable through the verified database connection.

## Rollback

1. Verify the database and API URLs still identify project `siqeyxyszsohgidpuyjm`, then verify `rollback.sql` against the SHA-256 above.
2. Run `.runtime/production-reconciliation/test-number-metadata-20261228-v2/rollback.sql` against that database with `psql -X -v ON_ERROR_STOP=1 -f <path>`. The file is transactional. It disables the one configuration row, inserts a rollback audit row, and restores the original admission function and service-role-only grant. It does not delete call history or the configuration and audit tables.
3. Verify `md5(prosrc)` for `crm_admit_vobiz_call(uuid,uuid,text,uuid)` is `73b53d52e180445bab0ec027a8df97bd`, standard and manual eligibility for the test number both reflect normal restrictions, and call history and active-call counts are intact.
