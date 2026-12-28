# Vobiz callback hotfix work — 2026-12-28

**Release decision: NO-GO.** The reported signed callback HTTP 401 has not been reproduced or traced to a confirmed implementation defect in this change. No deployment, live provider request, real call, migration, or data cleanup was performed. There is no immutable release artifact or deployment command for this incomplete hotfix.

## Evidence and result

- The supplied production evidence places the observed failure at callback authentication: unsigned and synthetically signed requests returned HTTP 401, including a native Node request to the local Voice Edge; direct CRM access with the internal edge secret reached HTTP 400 for an invalid call ID. This does **not** establish which signature or request canonicalization check caused the 401.
- The existing answer XML uses `bidirectional="true"`, `audioTrack="inbound"`, `keepCallAlive="true"`, and `audio/x-mulaw;rate=8000`, consistent with [Vobiz's bidirectional stream example](https://www.vobiz.ai/docs/integrations/gradium). Media and mocked call start tests pass, but no provider media session was observed in this incident.
- The prior [M09 readiness report](production-readiness-m09.md) found live database migration drift and scored readiness 35/100. With the additional confirmed callback failure and no live acceptance test, the provisional score is **31/100**, and the decision remains NO-GO.

## Implemented call recovery

- Manager reconciliation and the next manual call admission first replay locally recorded callback events, then inspect CRM calls that still have no `ended_at`.
- A CRM call with a known provider call ID is closed only when Vobiz's completed [CDR endpoint](https://www.vobiz.ai/products/sip-trunking/) returns a matching `uuid`, a valid end time, and bounded duration fields. A missing record, mismatched ID, malformed response, provider outage, or unknown provider call ID leaves the slot occupied.
- New service-role database RPC `crm_finalize_vobiz_cdr` updates call history, call attempt, conversation, transcript, and a unique recovery event in one transaction. Repeated calls are idempotent; late nonterminal callbacks cannot reopen the terminal call. No existing call history is deleted.

## Changed files

- `app/api/telephony/vobiz/calls/route.ts`
- `app/api/telephony/vobiz/reconcile/route.ts`
- `lib/telephony/vobiz-reconciliation.ts`
- `lib/supabase/database.types.ts`
- `supabase/migrations/202612280003_vobiz_cdr_reconciliation.sql`
- `scripts/run-db-smoke.mjs`
- `tests/sql/vobiz_cdr_reconciliation.sql`
- `tests/unit/vobiz-reconciliation.test.ts`

Pre-existing uncommitted M09 files were left as found.

## Verification

| Check | Result |
| --- | --- |
| `npm test` | Passed after final wiring: media, single-session limit, fake AI stream, mocked call start, 51 unit tests, 3 API integration tests. |
| Reconciliation unit tests | 3 passed after final wiring. |
| `npm run test:vobiz-call-start` | Passed after final wiring. |
| `npx tsc --noEmit` | Passed after final wiring. |
| `npm run lint` | Passed after final wiring. |
| `npm run build` | Passed after final wiring; 43 static pages generated. |
| `git diff --check` | Passed. |
| Disposable PostgreSQL test | Not run. The sandbox's Windows `initdb` failed while creating a restricted token; no local server was listening on port 55432. The SQL regression test was added but needs execution on an isolated PostgreSQL instance. |
| Dependency audit | Not rerun in this change. The prior M09 report recorded zero advisories for its then-current lockfile. |

## Remaining release gates

1. Confirm and fix the callback HTTP 401 with evidence from an actual signed provider request. Preserve strict authentication and replay controls.
2. Run the new SQL regression against isolated PostgreSQL and review the live schema drift before any migration. A verified backup and restore is required before live DDL.
3. Verify answer XML delivery, authenticated WebSocket establishment, greeting, STT, LLM, TTS, hangup callback, CRM synchronization, and call-slot release in a controlled real call.
4. Recheck the complete production environment, Node.js 24.13.0 release, and dependency audit. Prepare a versioned immutable artifact and exact rollback instructions only after these gates pass.

Keep dialing and AI spending disabled until the release decision changes. Preserve the single concurrent call limit and existing CRM data.
