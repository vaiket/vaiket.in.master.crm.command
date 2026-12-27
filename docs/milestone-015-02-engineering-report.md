# Vaiket CRM Command — Milestone 01.5 / 02 engineering report

> Architecture correction (2026-12-27): Vaiket CRM Command serves one internal organization. References to tenant budgets or tenant isolation in earlier revisions of this report are superseded by company-wide, department, agent, and model usage governance. Version control retains the earlier wording for traceability.

## Status

**Partial implementation; not ready for Milestone 03 or production rollout.** This work started from Milestone 01 commit `7d18557` on the dedicated `codex/milestone-015-02` review branch. No production deployment, live migration, live call, or customer communication was performed.

Implementation commits: `7187e8a` (Customer 360 workspace), `53041ad` (synthetic QA and scoring), and `077709e` (advanced filters). This report is committed separately.

An authorized isolated Supabase staging project and approved synthetic telephony environment were not available. The local PostgreSQL test cluster is disposable and was stopped after the checks below. It is not a substitute for Supabase Auth, PostgREST, Storage, or deployed-provider validation.

## 1. Implemented features

- A three-panel `/customers` workspace shows a paginated, searchable customer list; central CRM profile and chronological timeline; and a right-side evidence panel. It has stage, city, and phone-presence filters, Ctrl/Command+K search focus, arrow-key list navigation, responsive layouts, and loading, empty, error, and inaccessible-record states.
- Customer detail reads existing leads, businesses, phones, contacts, duplicate candidates, calls, recordings, transcripts, call analyses, conversations, messages, follow-ups, memory, and activity. It loads related records in bounded batches through the existing Supabase client and existing row visibility rules.
- Call evidence supports a ready recording through the existing short-lived playback URL and highlights timestamped transcript segments when segment data exists. Missing recordings and transcripts are explicitly labeled.
- The lead score is deterministic and explains each factor using recorded CRM events. It returns no score without evidence and handles converted and unqualified outcomes explicitly. Conversion probability is shown as unavailable because no calibrated model exists.
- Prior AI call summaries show their source call, timestamp, model where stored, and confidence where stored. Legacy memory is marked unverified. WhatsApp and email histories are shown as unavailable rather than fabricated.
- A follow-up form creates a human task only. The screen does not initiate a call or message and states that eligibility must be checked at communication time.
- A synthetic local SQL fixture and a repeatable timeline benchmark were added. All fixture names and content are labeled synthetic, and the fixture contains no usable recording audio.

## 2. Changed files

- `app/customers/page.tsx`: workspace UI, filters, playback, transcript view, follow-up task form, and state handling.
- `components/crm-shell.tsx`: Customer 360 navigation entry.
- `lib/crm/customer360.ts`: bounded queries, timeline mapping, and deterministic score.
- `tests/unit/customer360.test.ts`: score and chronology checks.
- `tests/sql/milestone02_customer_fixture.sql`: local synthetic records and fixture consistency assertion.
- `scripts/benchmark-customer360.ts`: synthetic in-process timeline measurement.
- `docs/milestone-015-02-engineering-report.md`: this report.

## 3. Database migrations

**No new schema migration was committed.** Milestone 01's existing nine migrations and earlier migrations applied successfully to a fresh disposable local PostgreSQL database during this work. The SQL fixture is test data, not a migration, and was applied only to that disposable database. No Supabase project was changed.

## 4. Architecture decisions

- Customer 360 uses existing customer-linked tables and their current visibility behavior. The UI keeps unsupported channels and intelligence unavailable instead of adding a speculative storage model.
- Timeline and score logic are pure functions so they can be checked with synthetic data. Customer queries use a 30-row page and bounded related-record queries; details are loaded only for the selected customer.
- Structured evidence-backed insights, versioned/correctable AI memory, calibrated conversion estimates, human approval records, and internal AI budgets require reviewed schema and ownership decisions. They have not been represented as operational features.
- A broad attempt to parameterize all Supabase SDK clients with the generated `Database` type surfaced legacy query and RPC typing errors. That experiment was reverted; the application type-checks and the generated row types remain available. Full SDK adoption remains open.

## 5. Test evidence

- `npm.cmd test`: passed the existing mocked Vobiz media, fake streaming, and call-start suites; seven unit tests and two API integration tests passed. No provider or customer communication was made.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false --pretty false`: passed.
- `npm.cmd run lint`: passed with zero warnings.
- `npm.cmd run build`: passed, generating 41 static pages and compiling API routes. `/customers` is present in the route list.
- Disposable PostgreSQL 18 on `127.0.0.1:55432`: bootstrap and the full existing migration chain applied. The explicitly synthetic Customer 360 fixture and the existing import/knowledge history SQL checks passed.
- `npm.cmd run test:db` was blocked by this Windows host's PowerShell script execution policy. The migration and import/knowledge steps above were invoked directly. The full SQL security and concurrent admission suite was not rerun in this milestone.
- No populated Supabase browser workflow, recording playback, accessibility automation, or staging provider test was performed. No screenshot is included; an authenticated synthetic staging UI session was unavailable.

## 6. Security and reliability findings

- The repository represents a single internal organization. It has no department model or department-linked usage records, so department budgets and department-level access remain undefined. No tenant model is required.
- Existing `spending_limits` are provider-wide configuration rows and are not atomic admission reservations. AI budget exhaustion is not a verified enforced gate.
- Milestone 01 has stored callbacks and local reconciliation, but no verified scheduled provider status poll. Provider state after a missed callback still requires human review.
- Existing RLS, ownership assignments, and server authorization were not validated against an authorized Supabase staging copy in this work. Their production behavior must not be inferred from the local PostgreSQL test cluster.
- The Customer 360 UI exposes no autonomous action. It uses the existing call-eligibility result for display; the authoritative check still occurs at call admission.

## 7. Performance measurements

- The production build reports `/customers` route JS at **10.2 kB** and first-load JS at **177 kB** (including shared chunks). These are build output sizes, not field-load timings.
- `node --import tsx scripts/benchmark-customer360.ts` sorted and mapped 600 synthetic events for 100 runs: **0.836 ms median**, **1.597 ms p95** on this machine. This measures only the in-process timeline function. No Supabase query, render, or end-user latency measurement is available.

## 8. Remaining blockers

1. Obtain an authorized isolated Supabase staging project or restored copy, with approved synthetic identities and test records. Validate schema, data ownership, policies, storage, and actual browser workflows there.
2. Define internal department, employee, and AI agent budget ownership. Add company-wide, department, and agent atomic AI cost reservations and settlement before high-volume autonomous AI use.
3. Resolve generated SDK query/RPC typing across legacy pages and API routes before parameterizing all clients.
4. Specify and verify a Vobiz status lookup contract and approved synthetic provider setup before implementing provider polling or claiming callback reconciliation complete.
5. Add source-linked, versioned AI insight and memory records, correction/audit workflow, human recommendation approval, and a calibrated conversion model with outcome data. Existing legacy summaries do not meet that standard.
6. Connect real WhatsApp/email histories only when those integrations and their consent rules are verified. Add browser screenshots, accessibility automation, and populated staging performance measurements.

## 9. Screenshots

None captured. A screenshot of a real customer workspace would disclose live data, while no authenticated synthetic Supabase staging session was available. The build and source verify the interface exists, but do not replace a browser screenshot or interaction test.

## 10. Rollback

- The review branch contains separate Customer 360 implementation and QA commits. Revert those commits in reverse order to remove the workspace without touching Milestone 01. The new files do not introduce a database migration.
- The synthetic fixture was loaded only into the disposable local database. Do not apply it to a live project. The local PostgreSQL server is stopped.
- Retain all existing Milestone 01 tables and historical customer, call, consent, and knowledge records. Keep production dialing disabled during any rollback or staging review.

## 11. Milestone 03 readiness

Not ready. The implemented Customer 360 workspace is a tested foundation, but staging validation, internal department and budget architecture, atomic AI budgets, full typing, provider polling, evidence-backed AI memory, calibrated estimates, browser testing, accessibility evidence, and screenshots remain open.
