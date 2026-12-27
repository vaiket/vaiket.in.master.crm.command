# Vaiket CRM Command — Milestone 02 completion evidence

> Architecture correction (2026-12-27): This is Vaiket's single-organization internal CRM. Earlier tenant language is superseded. The target is company-wide AI controls with department, agent, and model accounting; no SaaS tenancy layer is planned.

## Decision

**Milestone 02 is not complete. Production and Milestone 03 are not ready.** Work continued from `codex/milestone-015-02` on `codex/milestone-02-completion`. No live migration, deployment, call, message, or customer communication occurred. The implementation below closes selected local UI, scoring, and test-runner gaps. Internal department structure, AI spending admission, memory persistence, provider polling, and authenticated staging verification remain open.

## Severity-ranked findings register

| Severity | Finding and evidence | Disposition |
| --- | --- | --- |
| Critical | `spending_limits` is provider-wide configuration, while `lib/ai/providers.ts` records usage after provider work. No atomic company-wide, department, or agent reservation gate is present. | Open. Do not enable high-volume autonomous AI. |
| High | Existing employee and usage records have no department relationship. Department budgets and access rules are therefore undefined; no tenant identity is needed. | Open; internal department design and staging data review required. |
| High | `customer_memory` is a single mutable row per lead without source-linked versions or correction history. | Open; legacy memory is labeled unverified in UI. |
| High | `crm_reconcile_vobiz_state` replays local stored events, but there is no verified scheduled provider status poll or recording availability worker. | Open; unknown call states require review. |
| High | Customer list/detail requests could resolve out of order and show an older selection. An eligibility lookup failure previously failed the whole profile load. | Fixed with request sequencing and a separate eligibility-unavailable state. |
| Medium | Prior UI scoring had only positive factors and no recency, policy version, source references, or uncertainty label. | Replaced by a versioned deterministic policy. Score snapshots remain open. |
| Medium | `npm run test:db` invokes a `.ps1` script blocked by this Windows host's execution policy. | Added a cross-platform local smoke runner; full suite runner remains open. No OS policy was changed. |
| Medium | Generated database row types exist, but typing all Supabase clients against them still causes legacy query/RPC errors. | Open; no unsafe global cast or suppression added. |
| Medium | WhatsApp is demo mode, and email/WhatsApp history is not connected to Customer 360. | Open and labeled unavailable. |

The findings register is a targeted implementation review of the relevant repository paths, migrations, APIs, components, dependencies, and tests. It is not a completed whole-repository security audit or an authorized staging assessment.

## Implemented architecture and changes

- `lib/crm/intelligence.ts` defines `crm-heuristic-v2.0`, a configurable deterministic score using current pipeline status, a meaningful call, a customer reply, an open staff task, recorded timeline/objection fields, and engagement recency. It includes negative factors, missing-evidence handling, a source ID and timestamp per factor, an evidence-level indicator, and terminal outcome handling. It does not produce a conversion probability.
- The same module proposes an **unexecuted**, human-approved next action. A currently blocked or unavailable eligibility result yields an internal review action, not a call recommendation. A currently eligible result still requires a fresh eligibility check before contact. No communication is sent.
- `components/customer360/intelligence-panel.tsx` extends the existing three-panel UI with a legacy summary and provenance label, score explanation, current recommendation and its evidence, recorded objections, memory/channel limits, and freshness/processing/budget-unavailable states. Historical score changes are explicitly unavailable because no snapshots are persisted.
- `app/customers/page.tsx` now discards stale list/detail responses, shows eligibility lookup failures without suppressing the rest of the profile, and links score evidence to a call detail when available.
- `scripts/run-db-smoke.mjs` replaces PowerShell for a **local smoke subset**. It accepts only loopback PostgreSQL hosts, creates a randomly named disposable database, applies bootstrap and all migrations, loads the synthetic Customer 360 fixture, runs import/knowledge history checks, and drops the database. `package.json` exposes `npm run test:db:smoke`. The original `test:db` command and its broader suites are unchanged.
- `scripts/render-customer360-snapshot.tsx` renders the real intelligence component with visibly labeled synthetic data and built CSS to ignored `.runtime` HTML. This is a reproducible visual fixture, not an authenticated browser test or screenshot.
- `scripts/benchmark-customer360.ts` now measures both timeline mapping and heuristic scoring with 600 synthetic events.

## Commits and files

| Commit | Area | Files |
| --- | --- | --- |
| `96fccd5` | Intelligence and UI | `lib/crm/intelligence.ts`, `lib/crm/customer360.ts`, `components/customer360/intelligence-panel.tsx`, `app/customers/page.tsx`, `tests/unit/customer360.test.ts` |
| `265d319` | Portable local smoke runner | `scripts/run-db-smoke.mjs`, `package.json` |
| `c541dbf` | Synthetic visual fixture | `scripts/render-customer360-snapshot.tsx`, `components/customer360/intelligence-panel.tsx` |
| `da2b8f8` | Performance measurement | `scripts/benchmark-customer360.ts` |

This report is committed separately. **No database migration was added or applied to Supabase.** Existing customer history and Milestone 01 migrations remain unchanged.

## Requirement status matrix

`VERIFIED` means the listed local behavior has executed test evidence, not staging or production validation.

| Requirement | Status | Evidence or limit |
| --- | --- | --- |
| 01: targeted findings register | **VERIFIED** | Relevant repository paths were inspected and ranked above. |
| 01: whole-repository audit and all critical/high resolutions | **NOT IMPLEMENTED** | The targeted review does not cover every repository path or close the critical architecture gaps. |
| 02: portable disposable database smoke tests | **VERIFIED** | Node runner passed 23 migrations, synthetic fixture, import compensation, and knowledge history; database dropped. |
| 02: complete authorization, ownership, consent, concurrency, callback database suite | **NOT IMPLEMENTED** | The original PowerShell runner remains blocked. The new smoke runner does not include those suites. |
| 03: company, department, agent, and model budgets; atomic reservations, settlement, expiry, idempotency, kill switch, audit | **NOT IMPLEMENTED** | No department model or pre-provider budget admission exists. |
| 04: durable provider jobs, polling, retry/backoff, dead letter, stuck/recording recovery | **NOT IMPLEMENTED** | Existing Milestone 01 callback persistence/replay remains; provider polling capability was not established. |
| 05: source-linked versioned customer memory, corrections, contradictions, retention, audit | **NOT IMPLEMENTED** | Existing single-row memory remains; UI labels it unverified. |
| 06: asynchronous structured extraction, validation, incremental recovery, model-independent interface | **NOT IMPLEMENTED** | No extraction worker or persisted evidence schema was added. |
| 07: versioned heuristic factors, positive/negative scoring, decay, missing data, source explanation | **VERIFIED** | Nine unit tests passed; new score policy and panel display the factor sources. |
| 07: persisted score evolution and calibrated conversion probability | **NOT IMPLEMENTED** | No score snapshot table or calibration dataset; UI marks both unavailable. |
| 08: evidence-linked proposed action, objective, channel, contact window, objection, eligibility, human approval | **IMPLEMENTED BUT UNVERIFIED** | Pure recommendation test proves blocked eligibility yields internal review; no authenticated workflow or action execution exists. |
| 08: persistent approvals, frequency scheduling, quiet-hour and withdrawal race checks | **NOT IMPLEMENTED** | UI only consumes current eligibility and requires a fresh check before communication. |
| 09: brief, source labels, score breakdown, recommendation, freshness and unavailable states | **IMPLEMENTED BUT UNVERIFIED** | TypeScript, lint, build, and component rendering pass; no authenticated browser workflow was completed. |
| 09: memory correction, score history, processing workflow, authorized budget display | **NOT IMPLEMENTED** | Underlying storage and workers are absent. |
| 10: synthetic authenticated desktop/mobile browser journeys and screenshots | **BLOCKED** | No isolated Supabase-compatible Auth/PostgREST/Storage stack. Both headless browsers failed GPU startup; computer-use browser kernels failed to initialize. No screenshot was produced. |
| 11: full typed Supabase SDK adoption and API/security cleanup | **NOT IMPLEMENTED** | Broad typed-client attempt from previous phase still has unresolved query/RPC errors; no new unsafe casts were added to mask them. |
| 12: synthetic score/eligibility and existing mocked callback behavior | **VERIFIED** | Unit/API test evidence below. |
| 12: full adversarial security, AI model, budget, worker, and provider-outage matrix | **NOT IMPLEMENTED** | No complete suite or staging evidence. |

## Test and evaluation evidence

- `npm.cmd test`: passed mocked Vobiz media, fake Sarvam stream, mocked call-start, **9 unit tests**, and **2 API integration tests**. These tests make no real customer communication.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false --pretty false`: passed.
- `npm.cmd run lint`: passed with zero warnings.
- `npm.cmd run build`: passed; all **41** static pages generated. `/customers` reports **12.1 kB route JS** and **179 kB first-load JS**.
- `npm.cmd run test:db:smoke`: passed on local PostgreSQL 18; **23 migrations** applied in a disposable database, then synthetic fixture and import/knowledge checks passed; the database was dropped and the local server stopped. This does **not** establish staging compatibility or the full security/concurrency test matrix.
- Deterministic scoring evaluation: tests cover no evidence, positive/negative factors with source IDs, terminal outcomes, stale engagement, and blocked eligibility. No model extraction, hallucination rate, conversion calibration, or longitudinal sales lift was measured.
- `node --import tsx scripts/benchmark-customer360.ts`: 100 in-process runs over 600 synthetic events. Timeline median **0.782 ms**, p95 **1.683 ms**; score median **0.394 ms**, p95 **0.462 ms**. This excludes database, browser render, network, and provider latency.
- Screenshot attempt: synthetic component HTML rendered successfully. Chrome and Edge headless both terminated with unusable GPU processes before writing an image. The computer-use browser and Node kernels returned `failed to write kernel assets`. **No screenshot is claimed or included.**

## Security, concurrency, and external validation limits

Existing mocked callback tests passed, but internal department/ownership behavior, recording access, consent-withdrawal races, concurrent AI budget admission, and full database authorization tests were not rerun or validated against an authorized isolated Supabase staging copy. No production or real provider integration was exercised. The existing Milestone 01 protections must be reviewed in staging before rollout; this report does not certify them.

## Rollback and readiness

Revert this branch's commits in reverse order to restore `codex/milestone-015-02`. There are no new schema migrations or live data changes to undo. Keep the original customer/call/consent/knowledge history; do not delete records to roll back application code. The disposable smoke database was already dropped.

**Production readiness: blocked. Milestone 03 readiness: blocked.** Complete internal department and AI budget design, evidence-backed memory and extraction storage, provider reconciliation contract, full typed SDK migration, authorized staging database tests, authenticated browser tests, and actual screenshots before declaring Milestone 02 complete.
