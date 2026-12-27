# Vaiket AI CRM — CRM 2.0 master audit

**Audit date:** 25 December 2026 (Asia/Kolkata)  
**Scope:** Repository inspection, read-only queries against the connected Supabase PostgreSQL database, local health probes, and offline automated tests. This is an audit, not an implementation or production certification. No customer row, transcript, recording, credential, or destination number is reproduced here.

## A. Executive summary

The existing Next.js CRM has working manual Vobiz calling infrastructure, a bidirectional 8 kHz PCMU media edge, Groq STT/GPT-OSS and Sarvam speech, an agent studio, lead/business imports, and Tigris recording storage. The database is real and populated. A prior consent-based live call was reported successful in this project, but **this audit did not place a call** or reverify real-time provider performance.

CRM 2.0 should extend these assets in place. The strongest immediate gaps are: no reliable call-to-business-phone link (0/29 history rows populated), no populated persistent memory or post-call analysis, client-only/inaccurate smart-list eligibility, no production campaign worker, placeholder sales/analytics screens, misleading dashboard figures, and operational safety gaps around distributed call admission and webhook reconciliation. The current `.env.local` has `TELEPHONY_DIALING_ENABLED=true`; no setting was changed during this audit. That flag should be reviewed before any further testing or deployment.

**Evidence boundary:** Code review and database counts establish what is present and absent. Local simulations establish protocol behavior under fixtures. They do not establish carrier quality, public tunnel availability, real-money cost, cross-browser UX, or load capacity. No production build was attempted because only **146.8 MiB** of disk was free when checked.

## B. Current architecture and technology stack

| Layer | Current implementation | Evidence / qualification |
| --- | --- | --- |
| CRM | Next.js 15 App Router, React 19, TypeScript, Tailwind, Radix, Lucide, Recharts, next-themes, Sonner | `package.json`, `app/`, `components/` |
| Data/auth | Browser/server Supabase clients, SSR cookies, middleware auth, PostgreSQL RLS; server-side secret client | `lib/supabase/{client,server,admin,update-session}.ts`, `middleware.ts` |
| Voice | Next API call creation/status/answer/control/events/media-turn and a separate Node WebSocket edge | `app/api/telephony/vobiz/`, `backend/vobiz-edge/server.ts` |
| AI | Groq Whisper transcription and GPT-OSS 20B response, Sarvam HTTP TTS; optional streaming TTS path and agent context cache | `lib/ai/{providers,tts}.ts`, `app/api/telephony/vobiz/media-turn/route.ts` |
| Storage | Tigris S3-compatible private objects, short-lived signed playback URL | `lib/tigris/server.ts`, `app/api/recordings/[id]/play/route.ts` |
| Public ingress | Cloudflare tunnel example and startup/readiness scripts; Vobiz webhook proxy + signed `/ws` at edge | `infra/cloudflared/`, `scripts/start-live-calling.ps1`, `backend/vobiz-edge/server.ts` |
| Secondary backend | FastAPI and Python worker remain in repo; worker is explicitly disabled | `backend/app/`, `backend/worker/worker.py` |

The browser UI mostly queries Supabase directly; Next API routes handle privileged voice/AI/storage operations. `lib/api.ts` still models an older numeric-ID FastAPI lead API and has no located app/component imports. This is duplicate legacy architecture, not evidence of a running production CRM API. Root dashboard owns its own shell; other pages use `RouteShell`/`CrmShell` (`app/page.tsx`, `components/route-shell.tsx`).

Local `.env.local` was checked for **presence only**: Supabase, database, Vobiz, Groq, Sarvam, and Tigris variables are set. Values and public URLs were not printed. The manual dialing flag is `true` at audit time; automatic/bulk dialing was not enabled or exercised. No usable Git worktree was found (`git rev-parse` failed), so a Git status/diff or commit-based rollback cannot currently be verified. Existing source backup directory and Vobiz baseline ZIP are present under `backups/`; their restore integrity was not tested. The local migration set has 14 numbered files.

## C. Existing feature inventory

| Area | Observed capability | Status |
| --- | --- | --- |
| Login and route protection | Supabase login, session refresh, redirect for protected pages | Implemented; authenticated browser journey unverified in this audit |
| Dashboard | Real Supabase lead/call/follow-up queries and chart | Partial: some computed metrics are wrong; see G |
| Leads/business directory | Import, search, filters, edit/archive, phone consent actions, business profile RPCs | Implemented; client-scale limitations and partial import failure risk |
| Verification Centre | Business verification editing and review table | Partial: separate writes; no review records yet |
| AI Agent Studio/playground | Agent config, knowledge scope/retrieval, STT/TTS/LLM interfaces | Implemented; full browser/provider regression not rerun |
| Manual Live Calling | Agent selection, consent confirmation, single-call start/end, live events/transcript, status checks | Implemented; real provider readiness not reverified today |
| Call History/Recordings | Populated histories and private Tigris recording references with signed playback | Implemented; mapping completeness and playback access not reverified today |
| Campaigns/Calling Queue | Campaign and queue tables, UI controls, consent-aware enqueue helper | Partial; no running production execution worker |
| Smart Lists | Presets and persisted list policy metadata | Broken/incomplete counts and no server evaluator |
| Knowledge Base | Categories, scoped retrieval, one knowledge base | Partial: no document/FAQ rows in deployed DB |
| WhatsApp | Route and Meta integration code | Implemented but delivery behavior unverified |
| Contacts, Sales Pipeline, Follow-ups, Analytics, Integrations, Settings | Navigation routes resolve through generic `[section]` page | Placeholder, not functional CRM modules |
| Android/Asterisk gateway | Adapter and SIM/queue schema retained | Optional legacy provider; no active SIM data or worker |

**Evidence:** `app/` page inventory; `app/[section]/page.tsx` has generic content and an inert “Create new” button. `backend/worker/worker.py` raises `NotImplementedError` when enabled. The above “implemented” label refers to code/data presence, not end-to-end production verification.

## D. Actual deployed database and relationships

Read-only native PostgreSQL queries against the connected database found **38 public tables, all with RLS enabled, 42 RLS policies, 73 foreign keys, and 22 public tables in the `supabase_realtime` publication**. Local SQL declares the core schema and later additive migrations (`supabase/migrations/202612230001_crm_core.sql` through `202612250001_business_profile_actions.sql`). No `supabase_migrations.schema_migrations` table was visible through this connection, so per-file migration provenance cannot be certified. Important recent fields/functions are present, but a complete DDL-level schema-drift diff was not run.

### Exact row counts at audit time

| Domain | Tables and counts |
| --- | --- |
| Identity | `profiles` 1; `leads` 39; `business_profiles` 32; `business_phone_numbers` 36; `business_phone_consent_events` 7; `business_verification_reviews` 0 |
| Calls | `call_history` 29; `call_events` 1,168; `conversations` 38; `conversation_messages` 208; `recordings` 16; `call_transcripts` 0; `call_ai_analysis` 0 |
| Campaign/sales | `call_campaigns` 0; `call_queue_items` 0; `campaign_analytics` 0; `follow_ups` 0; `lead_activity_events` 0; `customer_memory` 0; `smart_lists` 0; `saved_lead_views` 0; `sim_devices` 0 |
| Import | `lead_imports` 2; `lead_import_rows` 124 |
| AI/knowledge | `ai_agents` 2; `knowledge_bases` 1; `knowledge_base_categories` 8; `knowledge_base_documents` 0; `knowledge_base_faqs` 0; `knowledge_base_tags` 0; `knowledge_base_document_tags` 0; `knowledge_base_versions` 0; `knowledge_base_audit_logs` 0; `ai_agent_knowledge_scopes` 1; `ai_knowledge_retrievals` 25; `ai_knowledge_retrieval_sources` 25 |
| Operations | `integration_usage` 257; `spending_limits` 0 |

These are exact `count(*)` results, not catalog estimates. They are a snapshot; live services may add rows later.

### Key relationships, constraints and completeness

- `leads.id`, `business_profiles.id`, `business_phone_numbers.id`, `call_history.id`, and related IDs are UUIDs. `leads.business_id` is populated in **32/39** rows. Seven leads are not associated with a business. Nine leads have no usable phone. `leads.phone` has a unique index; the business phone's normalized number also has a unique index. There is no human-readable permanent Lead ID or Business Master ID observed.
- Business profiles own multiple `business_phone_numbers`; 36 phone rows cover 32 businesses. One business has no phone. For businesses that have phones, no multiple/missing-primary anomaly was found. No orphaned phone→business or lead→business links were found by the aggregate checks. All 36 normalized business-phone values are nonblank.
- `call_history` links to lead and may link to campaign/queue/business phone. **2/29** history rows have no lead, **29/29** have no `business_phone_id`, 16 have a recording path, 13 have nonblank transcript text, and no currently open history row was found. No orphaned non-null call→lead link was found. Provider call IDs are primarily in `call_events.payload`, not a uniquely constrained typed call-history column.
- All 39 leads currently have status `new`; all 32 business profiles are `unverified`. Call outcomes: completed 24, busy 2, failed 2, no-answer 1. Exactly 7/36 business phones and 14/39 leads have a consent flag; no DNC flag is currently set. Consent flags are **not** proof of the legal basis for future calling; inspect event provenance per number before use.
- All 32 business profiles have blank state and blank city. Existing text fields for state/district/city/area and campaign targets are present, but no normalized geography master or valid state/city coverage exists. State/city breakdowns from current records are therefore not meaningful.
- `call_history` has a primary key and business-phone index but no dedicated `started_at` or `lead_id` timeline index observed. `call_events` has a call-history/created-at index. Other tables have selective indexes, e.g. lead phone/status/business and conversation lead/agent; broad-scale query plans still require measurement. `call_transcripts` and `call_ai_analysis` each have a unique call-history relationship in local migrations.
- RLS is enabled across all public tables. Common policies grant authenticated staff management via `is_staff()`; `profiles` has narrower own-profile update; `recordings` and spending limits have specialized policies. Public functions include `crm_save_business_profile`, `crm_archive_business_profile`, `crm_set_business_phone_consent`, `retrieve_agent_knowledge`, `is_staff`, and `is_manager`. Consent-change trigger exists on business phones. A complete privilege and `EXPLAIN ANALYZE` review remains required before migration/deployment.

**Schema/type drift:** `lib/supabase/database.types.ts` is a short, hand-maintained mapping of 19 tables, while 38 tables exist. Its lead/call types omit later business/geography/analysis fields and declare no RPCs. Frequent `any`/inline page types bypass generated schema checking. Generate/compare types in a future implementation phase; do not assume current TypeScript success validates DB shape.

## E. Module-wise status and gap analysis

### Customer 360° and identity

UUID lead and business entities, multi-phone business relation, source text, raw import data, timestamps, and consent audit events are reusable. The import layer has duplicate handling and rollback concepts (`lib/crm/lead-import.ts`, `app/leads/page.tsx`), but a durable identity/merge event trail, human-readable IDs, individual contact roles, per-phone call linkage, unified activity timeline, seller fact provenance and cross-business conflict rules are absent or unpopulated. No completed-call-to-business coverage can be claimed while `business_phone_id` is 0/29.

### Geography, Leads, Smart Lists and Verification

Text geography fields and campaign target columns exist (`202612230004_business_leads_import.sql`, `202612230005_lifecycle_smart_campaigns.sql`). All business state/city fields are blank; dependent filters and geographic drill-down cannot yield useful actual counts. The Leads page fetches active business profiles/phones and performs search/filter/pagination in the browser (`app/leads/page.tsx`); import iterates rows with separate operations. That approach risks Supabase default row limits, stale counts and partial imports at larger scale. Verification writes business status and review record separately; a review insert failure is not rolled back (`app/verification-centre/page.tsx`).

`app/smart-lists/page.tsx` computes counts from a client-loaded lead subset. `ready_to_call` checks phone and !DNC **but omits consent**, contrary to its label. `verification_pending`, `followups`, and `retries` presets fall through to zero because `count()` has no branches for them. A saved rule is metadata only; no server-side evaluator or campaign eligibility binding was found. The fact that the deployed `smart_lists` table is empty makes current presets especially easy to mistake for operational rules.

### Persistent AI memory and post-call processing

Live call text persists to `conversation_messages` and may be copied into `call_history.transcript` at terminal callback (`app/api/telephony/vobiz/{media-turn,events}/route.ts`). The prompt preloads recent messages for the **current conversation** and scoped approved knowledge. It does not load consolidated lead/business memory. `customer_memory`, `call_ai_analysis`, `call_transcripts` and `lead_activity_events` are all empty. No verified structured fact extraction, source call/timestamp provenance, seller-vs-verified classification, conflict resolution, objections, inventory/brand/capacity history, lead-score update, or follow-up creation pipeline exists. A per-call transcript string is not a persistent Customer 360° memory implementation.

### Call lifecycle and voice

Manual call creation authenticates a user, checks the server dialing flag, form consent, agent, E.164 number, active history rows, lead/business-phone consent/DNC where matched, and public answer probe. It creates direct-call lead/conversation/history rows as needed, then sends **one** Vobiz create request with a bounded timeout. Uncertain provider responses are marked `provider_unconfirmed` to avoid blind redial (`app/api/telephony/vobiz/calls/route.ts`). Inbound answer and Vobiz events use signature checks (`lib/telephony/vobiz-webhook.ts`); edge internal routes use a timing-safe shared secret. WebSocket sessions use expiring signed parameters (`backend/vobiz-edge/server.ts`).

The media edge accepts inbound PCMU, validates track/sequence/timestamps, records inbound and outbound PCM frames, applies adaptive noise-floor VAD with pre-roll/end silence, handles barge-in and `clearAudio`, paces outbound 20 ms frames, and produces a timestamp-aligned 8 kHz two-channel WAV when recording consent is true (`backend/vobiz-edge/server.ts`). Groq transcription, GPT-OSS response, Sarvam HTTP stream/fallback and latency/cost **estimates** are in `media-turn/route.ts`. The current path is turn-based Whisper STT; there is no evidence of continuous streaming STT or semantic endpointing. A Sarvam WebSocket implementation exists, but offline test exercises a fake socket; do not infer live provider success. Separate inbound/outbound storage objects are not persisted; a stereo combined WAV is the observed design.

Important reliability limits: `localDialInProgress` is process-local; the database active-row check is not an atomic, unique call lease across replicas. Call creation touches lead, conversation, history, provider and event in separate operations; partial failure is possible. Webhooks append events without a provider-event idempotency key, then update history; repeated/out-of-order callbacks can produce duplicate events or regressions. The terminal flow depends on callback delivery and does not show a scheduled Vobiz CDR reconciliation worker. Status events do not guarantee all calls update the correct history, because mapping is inferred from a JSON payload. Prior project work encountered a missed terminal callback during tunnel disruption; this audit found no open history rows now, but did not validate future recovery.

The offline media simulation passed with **396 inbound frames, 178 speech frames, 2 dispatched turns, 22 speech-during-playback frames, 15 during-processing frames, 54 playAudio chunks, 2 clearAudio events, 0 sequence/chunk gaps, and a two-channel 8 kHz WAV**. This proves the fixture path, not live carrier audio. Actual current greeting/reply latency, phone-side interruption and audio quality require a separately authorized call; no call was made.

### Sales journey, dashboards, campaigns and queue

Lead enum covers new/contacted/interested/qualified/converted/unqualified; business verification has a status field. No enforced transition graph or evidence-backed registration→profile completion→seller verification→onboarding→first listing→active seller integration exists. The sales pipeline and follow-up routes are placeholders (`app/[section]/page.tsx`). All current leads are `new`, so conversion-funnel output has no demonstrated data.

Dashboard total/interested/converted/follow-up counts query Supabase, and call duration chart uses history (`app/page.tsx`). However “connected calls” excludes only `not_reached`/`failed`, so busy/no-answer/initiated can be counted connected. “Call-consented leads” and DNC bars use only the latest **six** lead rows but divide by total leads. “Dialing stays disabled until Android audio injection” is stale for manual Vobiz calling. The dashboard has no verified business count, geography, agent/campaign performance, funnel, latency, or qualified/converted cost measures. AI cost events use configured/public price estimates, not reconciled provider invoices. Analytics route remains a placeholder.

Campaign UI stores target fields and status, and `lib/crm/queue.ts` filters lead consent and DNC before enqueue. It does not execute calls. UI eligibility is client-computed; saved `eligibility_rules`, daily limits, retries, cooldown and scheduling are not backed by a running worker. `backend/worker/worker.py` is intentionally disabled. Do not interpret a campaign set to `running` as actual outbound execution. Deployed campaign/queue rows are both zero. The manual Vobiz API's one-active-call check is separate from queue policy.

### UI/UX and accessibility

`components/crm-shell.tsx` has a 100dvh flex shell, stationary desktop sidebar, independently scrolling nav/main, 248px/64px widths, persisted collapse, active link marker, titles for collapsed items and mobile drawer. `app/layout.tsx` provides Inter, Geist Mono and Noto Sans Devanagari; `next-themes` supports Light/Dark/System and CSS design tokens are in `app/globals.css`. These are code-verified, not browser-verified. Root dashboard duplicates its own shell/menu rather than using `CrmShell`, increasing drift. Several pages still use large `min-h-screen` wrappers inside the shell and dense one-line JSX; responsive and keyboard interaction need browser testing. Placeholder pages show an inert primary action, which is a usability defect. Signed recording UI describes “MP3 32 kbps” while the Vobiz storage path creates 8 kHz WAV, a factual mismatch (`app/recordings/page.tsx`, `app/api/telephony/vobiz/recording/route.ts`).

## F. Evidence index, security, privacy and integrity

The repository paths beside findings above and below are the source evidence. Database counts are from read-only `count(*)`/catalog queries on the connected database; the check matrix in O separates passed checks from unperformed live tests. The strongest source anchors are `app/api/telephony/vobiz/calls/route.ts` (admission), `app/api/telephony/vobiz/media-turn/route.ts` (AI pipeline), `backend/vobiz-edge/server.ts` (media), `app/smart-lists/page.tsx` (eligibility), `app/page.tsx` (dashboard), `backend/worker/worker.py` (queue limitation), and the 14 files in `supabase/migrations/` (declared schema).

**Present:** Protected Next routes through Supabase middleware; server-only secret client; RLS on every public table; signed Vobiz callbacks; authenticated expiring media session; shared-secret edge→CRM requests; signed Tigris GET URL with default 300-second expiry; explicit recording-consent flag; phone DNC and consent fields/events. See `lib/supabase/`, `lib/telephony/vobiz-webhook.ts`, `backend/vobiz-edge/server.ts`, `lib/tigris/server.ts`.

**Gaps/risks:** Manual call route has no explicit `is_staff()` or manager check beyond authenticated user and RLS-dependent agent lookup. Direct-call leads can be created from a form confirmation without a persisted recipient-side consent proof beyond metadata. The last-10-digit matching query has a 20-row limit and may not identify the intended row deterministically if duplicates/formats proliferate. `call_events.payload` stores provider callback fields without a documented redaction/retention policy. No enforceable post-call deletion/retention worker, object-vs-row reconciliation, protected human approval workflow for extracted facts, or complete audit trail for sales state changes was verified. The prompt limits business claims to approved knowledge, but retrieved/document text still needs explicit injection trust boundaries and tests. No backup restore drill or immutable offsite snapshot was verified. Do not claim legal compliance from these checks alone.

**Operational P0:** `TELEPHONY_DIALING_ENABLED=true` is set in `.env.local` at audit time. It does not cause automatic calls by itself, and no call was initiated, but it permits authenticated manual start when the remaining checks pass. Keep explicit consent and one-call controls; decide whether to disable the flag outside this audit-only phase.

## G. Prioritized bugs and production risks

| Priority | Finding and direct evidence | Impact |
| --- | --- | --- |
| P0 | `ready_to_call` smart-list count omits consent (`app/smart-lists/page.tsx`) | Unsafe/misleading eligibility preview |
| P0 | No atomic distributed call lease; in-memory `localDialInProgress` (`calls/route.ts`) | Concurrent instances can pass one-active-call check |
| P0 | Missing webhook idempotency/reconciliation (`events/route.ts`; no live worker) | Duplicate or missed terminal state; recording/history drift |
| P0 | Dialing flag is currently true; no work performed to change it | Manual call admission remains available |
| P1 | 0/29 call-history phone associations; 2/29 lead links absent | Customer 360° and per-number history are incomplete |
| P1 | Empty `customer_memory`, `call_ai_analysis`, `call_transcripts`, `lead_activity_events` | Cross-call intelligence/post-call workflow absent |
| P1 | Dashboard connected/consent metrics incorrect (`app/page.tsx`) | Misleading decisions |
| P1 | 32/32 businesses have blank state/city | Geography targeting/reporting unusable |
| P1 | Client-loaded list/filter/pagination; no server list evaluator | Row-limit and performance risk above current small dataset |
| P1 | Disabled campaign worker, yet UI can show running status | False operational state; scheduling/retry absent |
| P1 | Only 146.8 MiB local disk free; no build check | Build/deployment gate blocked |
| P2 | 19-table hand-maintained TS mapping for 38 actual tables | Schema drift and weak type safety |
| P2 | Root and other routes use different shells; placeholder routes/inert button | UI inconsistency and nonfunctional navigation |
| P2 | Recording page describes MP3 while Vobiz path writes WAV | Incorrect operator expectations |

## H. Duplicate logic and technical debt

Legacy FastAPI/`lib/api.ts` numeric-ID lead model overlaps Next/Supabase path but is not imported by app/components. Root dashboard duplicates `CrmShell` navigation and layout. Campaign eligibility is repeated in page/client helper rather than a single server policy; manual Vobiz admission uses a separate set of rules. Many pages fetch whole collections and use `any`, with long monolithic JSX. Local SQL Editor deployment script and numbered migrations create two possible schema sources; no visible migration ledger ties deployed schema to one. The Python worker is a scaffold. `sarvam-live-tts.ts` and HTTP streaming implementations are multiple speech paths requiring clear production selection and regression gates. Keep these until safely retired; this audit made no deletions.

## I. Existing components and tables to reuse

Reuse UUID leads/businesses/phones, import provenance, consent events, AI agents/knowledge, Vobiz edge and diagnostics, conversations/messages, call history/events, recordings, RLS, Tigris, and theme/shell. Preserve their identifiers and historical rows.

## J. Proposed CRM 2.0 target architecture

Add capabilities around those existing entities and services:

1. **Canonical identity service:** normalized business/contact/phone identities, immutable public IDs, merge ledger, aliases and resolution rules. Existing UUIDs remain stable.
2. **Transactional activity and call lifecycle:** typed provider call key, per-contact call link, append-only idempotent events, distributed admission lease, background CDR reconciliation, terminal post-call job state.
3. **Customer 360° read model:** server-paginated lead/business detail assembled from calls, consent, verification, tasks, facts and recordings, with provenance and role checks.
4. **AI intelligence jobs:** call transcript/analysis, cited structured fact candidates, human review, versioned business memory and conflict resolution. Agent context should retrieve approved facts before future calls.
5. **Sales workflow:** explicit transition/evidence model and marketplace confirmation adapter, not optimistic UI-only conversion.
6. **Analytics/query layer:** server-side aggregate views or materialized summaries, scoped by role and time window, with cost ledger split into estimates and invoiced actuals.
7. **Campaign executor (only after separate approval):** transactional queue claims, consent/DNC recheck at dispatch, daily caps/cooldowns/concurrency, opt-out stop, observability. Keep automatic dialing disabled until accepted.

For Pan-India geography, introduce canonical state/district/city/area reference tables with official codes, aliases and parent FKs; keep original free-text fields and map them with confidence/review status. Backfill only after audit and operator review of ambiguous values. Do not overwrite source strings or claim coverage from blank values.

## K. Proposed additive migrations (design only; none deployed)

| Order | Additive change | Preserve/verify |
| --- | --- | --- |
| 1 | Immutable `lead_public_id`/`business_public_id`, generated sequence mapping; contact/person and identity-alias tables; merge audit | Keep UUID PKs, original import row data and existing phone uniqueness; resolve collisions before constraints |
| 2 | Geography reference/alias tables and nullable FKs on business/lead | Retain raw state/district/city/area; reviewed mapping only |
| 3 | Typed `provider_calls` (provider, account, call ID unique), `call_history` phone/business/contact FKs, call-state version, admission leases | Backfill 29 existing calls from event+phone with ambiguity queue; no destructive rewrite |
| 4 | Event idempotency key and webhook inbox/outbox; reconciliation job/attempt tables | Deduplicate safely; archive original callback payloads with retention |
| 5 | Activity timeline, seller journey transitions/evidence, follow-up job links | Backfill from historical records with source IDs |
| 6 | Call analysis, cited fact candidates/versions, business memory, correction/review records | Human-reviewed facts separate from AI suggestions; RLS and provenance |
| 7 | Server smart-list query definitions, saved view access control, aggregate metrics/cost ledger | Compare counts to exact DB queries; no automatic dialing |
| 8 | Only when approved: transactional campaign dispatch claims/caps and worker state | Disabled by default; prove consent/DNC, concurrency and kill switch |

Index proposals should follow query plans, especially `call_history(lead_id, started_at desc)`, `(business_phone_id, started_at desc)`, `(started_at desc)`, and provider-call unique key. Define FK delete behavior, RLS policies, role grants, check constraints and audit triggers for every new table. Measure existing queries with `EXPLAIN (ANALYZE, BUFFERS)` on a safe replica or small filtered queries before choosing denormalized summaries.

## L. Complete current-to-target gap map

| Target | Current baseline | Gap / dependency |
| --- | --- | --- |
| Seller/Customer 360° | UUID lead/business/phone plus conversations | Public IDs, contact roles, fully linked calls, immutable timeline, reviewed facts |
| Pan-India intelligence | Raw text fields; all 32 business state/city values blank | Canonical geography, mapping review, server filters and aggregates |
| Accurate calling eligibility | Manual call safeguards; client smart-list presets | Shared server policy, atomic lease, idempotent event/reconciliation |
| Cross-call AI memory | 208 conversation messages, no memory rows | Post-call job, source-cited fact extraction, approval/versioning, retrieval |
| Seller lifecycle | `new` lead enum and verification field | Transition/evidence graph and marketplace confirmation |
| Production campaigns | Tables/UI; worker disabled | Authorized executor, transaction claims, caps, retries, audit and kill switch |
| Decision-grade analytics | Some live counts/chart | Correct calculations, business/geographic funnel, costs and provider reconciliation |
| Accessible enterprise UI | Theme/shell/font code present | Browser validation, common root shell, functional missing routes |

## M. Dependency-aware phased implementation roadmap

| Phase / priority | Work and dependency | Acceptance evidence | Rollback boundary |
| --- | --- | --- | --- |
| 0 — P0 | Establish versioned Git baseline, encrypted DB+Tigris backup and restore rehearsal; free disk; resolve dial flag policy; define consent/dial owner | Clean reproducible checkout, restore checksum/drill, build passes, no unapproved call | Restore code/config snapshot; data untouched |
| 1 — P0 | Fix smart-list eligibility, dashboard metric errors, distributed call lease, webhook idempotency/CDR reconciliation | Exact SQL-vs-UI counts; 0 false ready-to-call records; concurrent start simulation admits one; duplicate/out-of-order webhook tests; terminal state reconciliation | Feature flags/expand-only schema; revert app changes after event replay check |
| 2 — P1 | Add canonical identities, safe merge, phone/call linkage, geography mapping | Existing 39 leads/32 businesses/29 calls preserved; ambiguous links queued; 100% new calls typed-linked; geography unknowns explicit | Nullable columns and mapping tables retained, old UI path available |
| 3 — P1 | Customer 360°, timeline, server pagination, verification atomicity | Full timeline for test business; import/merge provenance; 10k/100k seeded query benchmarks and permission tests | Toggle read model; retain source rows |
| 4 — P1 | Post-call jobs, cited facts, reviewed memory, context retrieval | Each consented test call processed exactly once; traceable call/time evidence; corrections survive next call; no unsupported facts promoted | Pause worker, preserve candidates/versions |
| 5 — P1 | Sales transitions and marketplace confirmation | Forbidden transitions blocked; onboarding/listing status only from backend evidence; follow-ups generated once | Disable transition UI/adapter; preserve event ledger |
| 6 — P2 | Analytics, cost reconciliation, responsive/accessibility polish | Aggregate totals reconcile to DB; estimate vs actual cost labeled; WCAG checks and 360/768/1024/1440/1920 browser matrix | Keep old dashboard until parity proven |
| 7 — separately approved | Campaign worker, scheduling/retry/bulk capabilities | Explicit authorization; dry-run eligibility and caps; kill switch, DNC/opt-out, distributed concurrency, audit log; staged consented pilot only | Worker off/flag off; retain queue/event history |

No phase should replace existing telephony/AI/Tigris services or migrate infrastructure as a prerequisite. Every migration requires a reviewed forward SQL file, idempotent backfill plan, pre/post row counts, RLS tests, restore test and rollback procedure before deployment.

### Performance and scale assessment

At 39 leads, client list fetches may appear fast, but they are not evidence of 10k/100k/1m readiness. Leads, campaigns, verification, smart lists, queue and recordings perform broad browser reads; Supabase API row caps and repeated realtime-triggered reloads can make counts partial. Dashboard fetches all calls since local midnight and recent rows. Calling media has one session object per WebSocket in a single Node process and sends audio/diagnostics to Next routes; no load, failover or reconnect test was run. Process-local agent/context caches and call-start lock do not coordinate replicas. No queue worker or background job durability exists. Add server pagination, cursor indexes, aggregate queries, idempotent workers, rate limits and load tests in later phases. Do not claim a supported maximum lead/call count yet.

## N. Priority classification

**P0 Critical:** consent-safe eligibility, distributed call admission, webhook idempotency/recovery, current dialing-flag decision, backup/build gate. **P1 High:** call identity and phone linkage, geography, server list/pagination, post-call memory, seller journey, correct dashboard measures, campaign-state truth. **P2 Medium:** generated DB types, common root shell, recording-format copy, broader analytics and accessibility polish. **P3 Low:** decorative UI refinements after behavioral and data correctness. Table G identifies concrete issue-level priorities; no priority authorizes implementation in this audit phase.

## O. Acceptance criteria and verification performed

| Check | Result |
| --- | --- |
| Connected DB read-only counts, schema catalog, relationship aggregates | Passed; results in D; no write was issued |
| `npx tsc --noEmit --incremental false` | Passed, exit 0 |
| `npm run lint` (`--max-warnings=0`) | Passed, exit 0 |
| `npm test` | Passed, exit 0: media fixture, fake Sarvam socket, mocked call-start/no-redial tests |
| Local CRM `/api/health` | HTTP 200 |
| Edge `/health` | HTTP 404 expected: edge serves only signed callback paths and `/ws`, no health route (`server.ts:495-512`) |
| Disk before build | 146.8 MiB free; production build intentionally skipped to protect current workspace/services |
| Public HTTPS/WSS, carrier CDR, live AI providers, Tigris object playback | Not probed in this audit; code/config presence only |
| Browser Light/Dark, sidebar scroll, responsive/keyboard tests | Not completed; prior local browser automation failed to initialize, and no authenticated browser session was used here |
| Git status | Unavailable: directory is not a valid Git worktree |

`npm test` output included a Windows npm global-prefix access warning but all three test scripts exited successfully. The media fixture is synthetic/non-private and made no paid call. Tests do not assert database reconciliation, actual Vobiz CDR, public tunnel health, or a new live AI conversation.

## P. Data preservation, backup and rollback strategy

Before any CRM 2.0 implementation: establish a valid versioned checkout; capture source/config manifest without publishing secrets; take encrypted Supabase schema+data and Tigris object inventories/backups; verify checksums and a restore rehearsal; record baseline exact row counts and sample relationship aggregates. Apply only reviewed, additive, reversible migrations with nullable columns first, idempotent backfills and explicit RLS. Keep old read paths until new paths reconcile. Never delete original import rows, call events, transcripts, recordings, consent history, UUIDs or raw geography during transition. Roll back app/worker feature flags first; use compensating migrations only after confirming whether new writes occurred. For provider/tunnel changes, retain a known-good media-edge build and endpoint rollback. Existing backup files are present but not a substitute for a tested database/object restore.

## Q. Final production-readiness assessment

Scores are **0–5 for current CRM 2.0 readiness**, not judgments of the existing team's work. 5 means production-verified against the stated target.

| Module | Score | Reason |
| --- | ---: | --- |
| Manual live voice | 3 | Working architecture/prior live success and passing local media fixture; distributed safety/recovery and current live quality unverified |
| Auth/RLS/security | 3 | All public tables RLS-enabled, signed ingress; role/retention/restore and privacy workflow incomplete |
| Leads/import/business | 2 | Populated entities and edits; weak call link, geography, server pagination and identity merge |
| Customer 360°/memory | 1 | Conversation text exists; structured memory/timeline/analysis unpopulated |
| Sales/onboarding | 0 | Placeholder route and no evidence-backed journey |
| Campaign/queue | 1 | Schema/UI/helper only; worker disabled |
| Dashboard/analytics | 1 | Real source data but misleading derived metrics and placeholder analytics |
| UI/design/accessibility | 2 | Shell/themes/fonts implemented; browser/accessibility verification incomplete and root duplicates shell |
| Operations/recovery | 1 | Startup scripts/backups exist; low disk, no Git baseline, no restore/reconciliation proof |

**Overall:** Not production-ready for CRM 2.0 or autonomous campaign calling. Existing manual calling must remain governed by explicit consent and current safeguards while P0 reliability/eligibility issues are addressed.

## R. Remaining blockers and decisions requiring approval

1. Confirm whether the manual dialing flag should be turned off until Phase 1 safety changes. It is currently `true`; audit-only instructions prohibit changing it here.
2. Provide/approve a durable Git remote or repository initialization and a backup/restore destination before upgrades. Existing backups need a restore drill.
3. Free sufficient disk for a production build without deleting existing data or interrupting services.
4. Decide identity semantics: one business vs multiple people/phones, public ID format, merge authority, and handling of the seven unlinked leads/two unlinked history rows.
5. Select an authoritative Pan-India geography source and review process for blank/ambiguous historical values.
6. Define legal consent evidence, retention/deletion policy, recording access roles and seller fact approval ownership.
7. Define the marketplace source of truth for registration, verification, listing and conversion; CRM status alone must not certify these events.
8. Authorize each future migration/deployment and any future real test call separately. This report grants no dialing or upgrade approval.

**Next recommended sequence:** baseline/backup and P0 safety/metric fixes → identity/geography/call linkage → Customer 360° and post-call memory → seller journey → analytics/UI polish → separately authorized campaign automation. Wait for owner approval before implementation.

## Appendix A. Deployed column/type inventory

Read-only `pg_catalog` snapshot of all 38 public tables. `!` means PostgreSQL `NOT NULL`; absence of `!` means nullable. These are deployed types, not inferred TypeScript declarations. No row values are included.

- **ai_agent_knowledge_scopes** — `id:uuid!`, `agent_id:uuid!`, `knowledge_base_id:uuid!`, `category_id:uuid`, `document_id:uuid`, `include_faqs:boolean!`, `created_by:uuid`, `created_at:timestamp with time zone!`
- **ai_agents** — `id:uuid!`, `name:text!`, `system_prompt:text!`, `voice:text`, `language:text!`, `active:boolean!`, `created_by:uuid`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`, `purpose:text!`, `languages:text[]!`, `knowledge_base:jsonb!`, `conversation_goal:text!`, `max_duration_seconds:integer!`, `voice_provider:text!`, `agent_type:text!`, `voice_name:text`, `greeting:text!`, `conversation_rules:jsonb!`, `max_call_duration_seconds:integer!`, `allow_interruptions:boolean!`, `capture_transcript:boolean!`, `model:text!`, `temperature:numeric(3,2)!`, `updated_by:uuid`, `llm_provider:text!`, `master_instructions:text!`, `master_instructions_required:boolean!`, `voice_speed:numeric(2,1)!`
- **ai_knowledge_retrieval_sources** — `id:uuid!`, `retrieval_id:uuid!`, `source_type:text!`, `source_id:uuid`, `title:text!`, `relevance_score:numeric!`, `version:integer`, `content_chars:integer!`, `created_at:timestamp with time zone!`
- **ai_knowledge_retrievals** — `id:uuid!`, `agent_id:uuid!`, `query_text:text!`, `language:text!`, `provider:text`, `model:text`, `source_count:integer!`, `context_chars:integer!`, `created_by:uuid`, `created_at:timestamp with time zone!`
- **business_phone_consent_events** — `id:uuid!`, `business_id:uuid`, `business_phone_id:uuid`, `phone_before:text!`, `phone_after:text!`, `previous_consented:boolean!`, `consented:boolean!`, `previous_do_not_contact:boolean!`, `do_not_contact:boolean!`, `source:text!`, `changed_by:uuid`, `created_at:timestamp with time zone!`
- **business_phone_numbers** — `id:uuid!`, `business_id:uuid!`, `phone_raw:text!`, `phone_normalized:text!`, `country_code:text!`, `label:text!`, `is_primary:boolean!`, `do_not_contact:boolean!`, `consented_to_call:boolean!`, `consented_at:timestamp with time zone`, `consent_source:text`, `source:text!`, `raw_data:jsonb!`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`, `reachability_status:text!`, `last_reached_at:timestamp with time zone`, `last_attempt_at:timestamp with time zone`, `retry_count:integer!`, `cooldown_until:timestamp with time zone`
- **business_profiles** — `id:uuid!`, `company_name:text!`, `branch_name:text!`, `category:text!`, `country:text!`, `state:text!`, `district:text!`, `city:text!`, `area:text!`, `website:text`, `social_links:jsonb!`, `notes:text!`, `source:text!`, `raw_data:jsonb!`, `created_by:uuid`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`, `verification_status:text!`, `verification_notes:text!`, `verified_at:timestamp with time zone`, `verified_by:uuid`, `deleted_at:timestamp with time zone`
- **business_verification_reviews** — `id:uuid!`, `business_id:uuid!`, `previous_status:text!`, `new_status:text!`, `evidence:jsonb!`, `notes:text!`, `corrected_fields:jsonb!`, `reviewed_by:uuid`, `reviewed_at:timestamp with time zone!`
- **call_ai_analysis** — `id:uuid!`, `call_history_id:uuid!`, `provider:text!`, `model:text`, `summary:text!`, `sentiment:text`, `intent:text`, `outcome:text`, `next_action:text`, `confidence:numeric(5,4)`, `input_tokens:integer`, `output_tokens:integer`, `processing_ms:integer`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`, `confidence_evidence:jsonb!`, `manually_corrected:boolean!`, `corrected_by:uuid`, `corrected_at:timestamp with time zone`
- **call_campaigns** — `id:uuid!`, `name:text!`, `description:text!`, `ai_agent_id:uuid`, `priority:integer!`, `scheduled_start:timestamp with time zone`, `max_retries:integer!`, `retry_delay_minutes:integer!`, `status:call_queue_status!`, `created_by:uuid`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`, `target_state:text!`, `target_district:text!`, `target_city:text!`, `target_category:text!`, `target_lead_status:text!`, `daily_limit:integer!`, `cooldown_hours:integer!`, `eligibility_rules:jsonb!`
- **call_events** — `id:uuid!`, `call_history_id:uuid`, `queue_item_id:uuid`, `sim_device_id:uuid`, `event_type:text!`, `payload:jsonb!`, `created_at:timestamp with time zone!`
- **call_history** — `id:uuid!`, `queue_item_id:uuid`, `lead_id:uuid`, `campaign_id:uuid`, `phone:text!`, `outcome:text!`, `duration_seconds:integer!`, `recording_path:text`, `transcript:text`, `started_at:timestamp with time zone!`, `ended_at:timestamp with time zone`, `created_at:timestamp with time zone!`, `business_phone_id:uuid`
- **call_queue_items** — `id:uuid!`, `campaign_id:uuid!`, `lead_id:uuid!`, `status:call_item_status!`, `attempt_count:integer!`, `next_attempt_at:timestamp with time zone!`, `last_error:text`, `locked_at:timestamp with time zone`, `locked_by:text`, `completed_at:timestamp with time zone`, `created_at:timestamp with time zone!`, `business_phone_id:uuid`
- **call_transcripts** — `id:uuid!`, `call_history_id:uuid!`, `provider:text!`, `language:text`, `transcript:text!`, `segments:jsonb!`, `processing_ms:integer`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **campaign_analytics** — `id:uuid!`, `campaign_id:uuid!`, `metric_date:date!`, `eligible_count:integer!`, `queued_count:integer!`, `completed_count:integer!`, `connected_count:integer!`, `interested_count:integer!`, `conversion_count:integer!`, `retry_count:integer!`, `avg_confidence:numeric(5,4)`
- **conversation_messages** — `id:uuid!`, `conversation_id:uuid!`, `sender:text!`, `content:text!`, `provider:text`, `external_id:text`, `created_at:timestamp with time zone!`, `latency_ms:integer`, `interrupted:boolean!`, `audio_duration_ms:integer`
- **conversations** — `id:uuid!`, `lead_id:uuid`, `channel:text!`, `status:text!`, `last_message_at:timestamp with time zone`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`, `ai_agent_id:uuid`, `session_type:text!`
- **customer_memory** — `id:uuid!`, `lead_id:uuid!`, `summary:text!`, `preferences:jsonb!`, `facts:jsonb!`, `last_synced_at:timestamp with time zone`, `updated_at:timestamp with time zone!`, `created_at:timestamp with time zone!`
- **follow_ups** — `id:uuid!`, `lead_id:uuid!`, `assigned_to:uuid`, `title:text!`, `due_at:timestamp with time zone!`, `completed_at:timestamp with time zone`, `notes:text!`, `created_at:timestamp with time zone!`
- **integration_usage** — `id:uuid!`, `provider:text!`, `operation:text!`, `units:numeric(14,4)!`, `unit_type:text!`, `cost_usd:numeric(14,6)!`, `latency_ms:integer`, `status:text!`, `error_code:text`, `created_at:timestamp with time zone!`
- **knowledge_base_audit_logs** — `id:uuid!`, `knowledge_base_id:uuid!`, `entity_type:text!`, `entity_id:uuid`, `action:text!`, `actor_id:uuid`, `metadata:jsonb!`, `created_at:timestamp with time zone!`
- **knowledge_base_categories** — `id:uuid!`, `knowledge_base_id:uuid!`, `name:text!`, `slug:text!`, `description:text!`, `sort_order:integer!`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **knowledge_base_document_tags** — `document_id:uuid!`, `tag_id:uuid!`
- **knowledge_base_documents** — `id:uuid!`, `knowledge_base_id:uuid!`, `category_id:uuid`, `title:text!`, `slug:text!`, `content:text!`, `source_url:text`, `mime_type:text`, `status:text!`, `policy_expires_at:timestamp with time zone`, `version:integer!`, `checksum:text`, `published_at:timestamp with time zone`, `created_by:uuid`, `updated_by:uuid`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **knowledge_base_faqs** — `id:uuid!`, `knowledge_base_id:uuid!`, `category_id:uuid`, `question:text!`, `answer:text!`, `status:text!`, `policy_expires_at:timestamp with time zone`, `sort_order:integer!`, `version:integer!`, `created_by:uuid`, `updated_by:uuid`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **knowledge_base_tags** — `id:uuid!`, `knowledge_base_id:uuid!`, `name:text!`, `slug:text!`, `created_at:timestamp with time zone!`
- **knowledge_base_versions** — `id:uuid!`, `knowledge_base_id:uuid!`, `document_id:uuid`, `faq_id:uuid`, `version:integer!`, `snapshot:jsonb!`, `change_note:text!`, `created_by:uuid`, `created_at:timestamp with time zone!`
- **knowledge_bases** — `id:uuid!`, `name:text!`, `description:text!`, `status:text!`, `policy_expires_at:timestamp with time zone`, `created_by:uuid`, `updated_by:uuid`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **lead_activity_events** — `id:uuid!`, `lead_id:uuid!`, `activity_type:text!`, `source:text!`, `summary:text!`, `payload:jsonb!`, `occurred_at:timestamp with time zone!`, `created_by:uuid`
- **lead_import_rows** — `id:uuid!`, `import_id:uuid!`, `row_number:integer!`, `raw_data:jsonb!`, `normalized_data:jsonb!`, `status:text!`, `issue_messages:jsonb!`, `duplicate_of:uuid`, `business_id:uuid`, `created_at:timestamp with time zone!`
- **lead_imports** — `id:uuid!`, `file_name:text!`, `source:text!`, `file_hash:text`, `header_row:integer`, `column_mapping:jsonb!`, `status:text!`, `total_rows:integer!`, `parsed_rows:integer!`, `valid_rows:integer!`, `duplicate_rows:integer!`, `missing_phone_rows:integer!`, `malformed_rows:integer!`, `imported_rows:integer!`, `error_message:text`, `created_by:uuid`, `created_at:timestamp with time zone!`, `completed_at:timestamp with time zone`
- **leads** — `id:uuid!`, `owner_id:uuid`, `name:text!`, `company:text!`, `email:text`, `phone:text`, `source:text!`, `status:lead_status!`, `consented_to_call:boolean!`, `consented_at:timestamp with time zone`, `do_not_contact:boolean!`, `consent_source:text`, `notes:text!`, `metadata:jsonb!`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`, `business_id:uuid`, `branch_name:text!`, `country:text!`, `state:text!`, `district:text!`, `city:text!`, `area:text!`, `category:text!`, `raw_data:jsonb!`, `engagement_status:text!`, `last_activity_at:timestamp with time zone`, `inactivity_since:timestamp with time zone`
- **profiles** — `id:uuid!`, `full_name:text!`, `role:app_role!`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **recordings** — `id:uuid!`, `call_history_id:uuid`, `lead_id:uuid`, `direction:text!`, `status:recording_status!`, `object_key:text`, `original_filename:text`, `content_type:text!`, `format:text!`, `bitrate_kbps:integer!`, `sample_rate_hz:integer!`, `channels:integer!`, `size_bytes:bigint!`, `duration_seconds:integer!`, `checksum_sha256:text`, `upload_attempts:integer!`, `last_error:text`, `retention_approved_until:timestamp with time zone`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **saved_lead_views** — `id:uuid!`, `name:text!`, `filters:jsonb!`, `columns:jsonb!`, `created_by:uuid`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **sim_devices** — `id:uuid!`, `label:text!`, `phone_hint:text`, `gateway_type:text!`, `active:boolean!`, `audio_injection_verified:boolean!`, `last_seen_at:timestamp with time zone`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **smart_lists** — `id:uuid!`, `name:text!`, `description:text!`, `list_type:text!`, `filters:jsonb!`, `inactivity_days:integer!`, `retry_limit:integer!`, `cooldown_hours:integer!`, `active:boolean!`, `created_by:uuid`, `created_at:timestamp with time zone!`, `updated_at:timestamp with time zone!`
- **spending_limits** — `id:uuid!`, `provider:text!`, `monthly_limit_usd:numeric(14,6)!`, `enabled:boolean!`, `updated_at:timestamp with time zone!`

## Appendix B. Constraint and index catalog

Read-only `pg_catalog` snapshot of deployed public constraints and indexes. `constraint` includes primary, foreign, unique and check constraints; index definitions may also reflect a constraint.

| Kind | Table | Name | Definition |
| --- | --- | --- | --- |
| constraint | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_agent_id_fkey | FOREIGN KEY (agent_id) REFERENCES ai_agents(id) ON DELETE CASCADE |
| constraint | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_agent_id_knowledge_base_id_catego_key | UNIQUE (agent_id, knowledge_base_id, category_id, document_id) |
| constraint | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_category_id_fkey | FOREIGN KEY (category_id) REFERENCES knowledge_base_categories(id) ON DELETE CASCADE |
| constraint | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_document_id_fkey | FOREIGN KEY (document_id) REFERENCES knowledge_base_documents(id) ON DELETE CASCADE |
| constraint | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_knowledge_base_id_fkey | FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE |
| constraint | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_pkey | PRIMARY KEY (id) |
| constraint | ai_agents | ai_agents_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | ai_agents | ai_agents_llm_provider_check | CHECK (llm_provider = ANY (ARRAY['groq'::text, 'openai'::text])) |
| constraint | ai_agents | ai_agents_max_call_duration_seconds_check | CHECK (max_call_duration_seconds >= 30 AND max_call_duration_seconds <= 7200) |
| constraint | ai_agents | ai_agents_pkey | PRIMARY KEY (id) |
| constraint | ai_agents | ai_agents_temperature_check | CHECK (temperature >= 0::numeric AND temperature <= 2::numeric) |
| constraint | ai_agents | ai_agents_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | ai_agents | ai_agents_voice_speed_check | CHECK (voice_speed >= 0.5 AND voice_speed <= 2.0) |
| constraint | ai_knowledge_retrieval_sources | ai_knowledge_retrieval_sources_pkey | PRIMARY KEY (id) |
| constraint | ai_knowledge_retrieval_sources | ai_knowledge_retrieval_sources_retrieval_id_fkey | FOREIGN KEY (retrieval_id) REFERENCES ai_knowledge_retrievals(id) ON DELETE CASCADE |
| constraint | ai_knowledge_retrieval_sources | ai_knowledge_retrieval_sources_source_type_check | CHECK (source_type = ANY (ARRAY['document'::text, 'faq'::text, 'master_instructions'::text])) |
| constraint | ai_knowledge_retrievals | ai_knowledge_retrievals_agent_id_fkey | FOREIGN KEY (agent_id) REFERENCES ai_agents(id) ON DELETE CASCADE |
| constraint | ai_knowledge_retrievals | ai_knowledge_retrievals_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | ai_knowledge_retrievals | ai_knowledge_retrievals_pkey | PRIMARY KEY (id) |
| constraint | business_phone_consent_events | business_phone_consent_events_business_id_fkey | FOREIGN KEY (business_id) REFERENCES business_profiles(id) ON DELETE SET NULL |
| constraint | business_phone_consent_events | business_phone_consent_events_business_phone_id_fkey | FOREIGN KEY (business_phone_id) REFERENCES business_phone_numbers(id) ON DELETE SET NULL |
| constraint | business_phone_consent_events | business_phone_consent_events_changed_by_fkey | FOREIGN KEY (changed_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | business_phone_consent_events | business_phone_consent_events_pkey | PRIMARY KEY (id) |
| constraint | business_phone_numbers | business_phone_numbers_business_id_fkey | FOREIGN KEY (business_id) REFERENCES business_profiles(id) ON DELETE CASCADE |
| constraint | business_phone_numbers | business_phone_numbers_pkey | PRIMARY KEY (id) |
| constraint | business_profiles | business_profiles_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | business_profiles | business_profiles_pkey | PRIMARY KEY (id) |
| constraint | business_profiles | business_profiles_verified_by_fkey | FOREIGN KEY (verified_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | business_verification_reviews | business_verification_reviews_business_id_fkey | FOREIGN KEY (business_id) REFERENCES business_profiles(id) ON DELETE CASCADE |
| constraint | business_verification_reviews | business_verification_reviews_pkey | PRIMARY KEY (id) |
| constraint | business_verification_reviews | business_verification_reviews_reviewed_by_fkey | FOREIGN KEY (reviewed_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | call_ai_analysis | call_ai_analysis_call_history_id_fkey | FOREIGN KEY (call_history_id) REFERENCES call_history(id) ON DELETE CASCADE |
| constraint | call_ai_analysis | call_ai_analysis_call_history_id_key | UNIQUE (call_history_id) |
| constraint | call_ai_analysis | call_ai_analysis_corrected_by_fkey | FOREIGN KEY (corrected_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | call_ai_analysis | call_ai_analysis_pkey | PRIMARY KEY (id) |
| constraint | call_campaigns | call_campaigns_ai_agent_id_fkey | FOREIGN KEY (ai_agent_id) REFERENCES ai_agents(id) ON DELETE SET NULL |
| constraint | call_campaigns | call_campaigns_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | call_campaigns | call_campaigns_max_retries_check | CHECK (max_retries >= 0 AND max_retries <= 5) |
| constraint | call_campaigns | call_campaigns_pkey | PRIMARY KEY (id) |
| constraint | call_campaigns | call_campaigns_priority_check | CHECK (priority >= 1 AND priority <= 10) |
| constraint | call_events | call_events_call_history_id_fkey | FOREIGN KEY (call_history_id) REFERENCES call_history(id) ON DELETE CASCADE |
| constraint | call_events | call_events_pkey | PRIMARY KEY (id) |
| constraint | call_events | call_events_queue_item_id_fkey | FOREIGN KEY (queue_item_id) REFERENCES call_queue_items(id) ON DELETE SET NULL |
| constraint | call_events | call_events_sim_device_id_fkey | FOREIGN KEY (sim_device_id) REFERENCES sim_devices(id) ON DELETE SET NULL |
| constraint | call_history | call_history_business_phone_id_fkey | FOREIGN KEY (business_phone_id) REFERENCES business_phone_numbers(id) ON DELETE SET NULL |
| constraint | call_history | call_history_campaign_id_fkey | FOREIGN KEY (campaign_id) REFERENCES call_campaigns(id) ON DELETE SET NULL |
| constraint | call_history | call_history_lead_id_fkey | FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE |
| constraint | call_history | call_history_pkey | PRIMARY KEY (id) |
| constraint | call_history | call_history_queue_item_id_fkey | FOREIGN KEY (queue_item_id) REFERENCES call_queue_items(id) ON DELETE SET NULL |
| constraint | call_queue_items | call_queue_items_business_phone_id_fkey | FOREIGN KEY (business_phone_id) REFERENCES business_phone_numbers(id) ON DELETE SET NULL |
| constraint | call_queue_items | call_queue_items_campaign_id_fkey | FOREIGN KEY (campaign_id) REFERENCES call_campaigns(id) ON DELETE CASCADE |
| constraint | call_queue_items | call_queue_items_campaign_id_lead_id_key | UNIQUE (campaign_id, lead_id) |
| constraint | call_queue_items | call_queue_items_lead_id_fkey | FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE |
| constraint | call_queue_items | call_queue_items_pkey | PRIMARY KEY (id) |
| constraint | call_transcripts | call_transcripts_call_history_id_fkey | FOREIGN KEY (call_history_id) REFERENCES call_history(id) ON DELETE CASCADE |
| constraint | call_transcripts | call_transcripts_call_history_id_key | UNIQUE (call_history_id) |
| constraint | call_transcripts | call_transcripts_pkey | PRIMARY KEY (id) |
| constraint | campaign_analytics | campaign_analytics_campaign_id_fkey | FOREIGN KEY (campaign_id) REFERENCES call_campaigns(id) ON DELETE CASCADE |
| constraint | campaign_analytics | campaign_analytics_campaign_id_metric_date_key | UNIQUE (campaign_id, metric_date) |
| constraint | campaign_analytics | campaign_analytics_pkey | PRIMARY KEY (id) |
| constraint | conversation_messages | conversation_messages_conversation_id_fkey | FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE |
| constraint | conversation_messages | conversation_messages_pkey | PRIMARY KEY (id) |
| constraint | conversation_messages | conversation_messages_sender_check | CHECK (sender = ANY (ARRAY['customer'::text, 'agent'::text, 'ai'::text, 'system'::text])) |
| constraint | conversations | conversations_ai_agent_id_fkey | FOREIGN KEY (ai_agent_id) REFERENCES ai_agents(id) ON DELETE SET NULL |
| constraint | conversations | conversations_channel_check | CHECK (channel = ANY (ARRAY['call'::text, 'internal'::text])) |
| constraint | conversations | conversations_lead_id_fkey | FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE SET NULL |
| constraint | conversations | conversations_pkey | PRIMARY KEY (id) |
| constraint | conversations | conversations_status_check | CHECK (status = ANY (ARRAY['open'::text, 'closed'::text, 'archived'::text])) |
| constraint | customer_memory | customer_memory_lead_id_fkey | FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE |
| constraint | customer_memory | customer_memory_lead_id_key | UNIQUE (lead_id) |
| constraint | customer_memory | customer_memory_pkey | PRIMARY KEY (id) |
| constraint | follow_ups | follow_ups_assigned_to_fkey | FOREIGN KEY (assigned_to) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | follow_ups | follow_ups_lead_id_fkey | FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE |
| constraint | follow_ups | follow_ups_pkey | PRIMARY KEY (id) |
| constraint | integration_usage | integration_usage_pkey | PRIMARY KEY (id) |
| constraint | integration_usage | integration_usage_provider_check | CHECK (provider = ANY (ARRAY['groq'::text, 'openai'::text, 'google-chirp'::text, 'sarvam'::text, 'tigris'::text, 'asterisk'::text])) |
| constraint | integration_usage | integration_usage_status_check | CHECK (status = ANY (ARRAY['success'::text, 'error'::text, 'blocked'::text])) |
| constraint | knowledge_base_audit_logs | knowledge_base_audit_logs_actor_id_fkey | FOREIGN KEY (actor_id) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | knowledge_base_audit_logs | knowledge_base_audit_logs_knowledge_base_id_fkey | FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE |
| constraint | knowledge_base_audit_logs | knowledge_base_audit_logs_pkey | PRIMARY KEY (id) |
| constraint | knowledge_base_categories | knowledge_base_categories_knowledge_base_id_fkey | FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE |
| constraint | knowledge_base_categories | knowledge_base_categories_knowledge_base_id_slug_key | UNIQUE (knowledge_base_id, slug) |
| constraint | knowledge_base_categories | knowledge_base_categories_pkey | PRIMARY KEY (id) |
| constraint | knowledge_base_document_tags | knowledge_base_document_tags_document_id_fkey | FOREIGN KEY (document_id) REFERENCES knowledge_base_documents(id) ON DELETE CASCADE |
| constraint | knowledge_base_document_tags | knowledge_base_document_tags_pkey | PRIMARY KEY (document_id, tag_id) |
| constraint | knowledge_base_document_tags | knowledge_base_document_tags_tag_id_fkey | FOREIGN KEY (tag_id) REFERENCES knowledge_base_tags(id) ON DELETE CASCADE |
| constraint | knowledge_base_documents | knowledge_base_documents_category_id_fkey | FOREIGN KEY (category_id) REFERENCES knowledge_base_categories(id) ON DELETE SET NULL |
| constraint | knowledge_base_documents | knowledge_base_documents_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | knowledge_base_documents | knowledge_base_documents_knowledge_base_id_fkey | FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE |
| constraint | knowledge_base_documents | knowledge_base_documents_knowledge_base_id_slug_key | UNIQUE (knowledge_base_id, slug) |
| constraint | knowledge_base_documents | knowledge_base_documents_pkey | PRIMARY KEY (id) |
| constraint | knowledge_base_documents | knowledge_base_documents_status_check | CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])) |
| constraint | knowledge_base_documents | knowledge_base_documents_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | knowledge_base_faqs | knowledge_base_faqs_category_id_fkey | FOREIGN KEY (category_id) REFERENCES knowledge_base_categories(id) ON DELETE SET NULL |
| constraint | knowledge_base_faqs | knowledge_base_faqs_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | knowledge_base_faqs | knowledge_base_faqs_knowledge_base_id_fkey | FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE |
| constraint | knowledge_base_faqs | knowledge_base_faqs_pkey | PRIMARY KEY (id) |
| constraint | knowledge_base_faqs | knowledge_base_faqs_status_check | CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])) |
| constraint | knowledge_base_faqs | knowledge_base_faqs_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | knowledge_base_tags | knowledge_base_tags_knowledge_base_id_fkey | FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE |
| constraint | knowledge_base_tags | knowledge_base_tags_knowledge_base_id_slug_key | UNIQUE (knowledge_base_id, slug) |
| constraint | knowledge_base_tags | knowledge_base_tags_pkey | PRIMARY KEY (id) |
| constraint | knowledge_base_versions | knowledge_base_versions_check | CHECK ((document_id IS NOT NULL) <> (faq_id IS NOT NULL)) |
| constraint | knowledge_base_versions | knowledge_base_versions_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | knowledge_base_versions | knowledge_base_versions_document_id_fkey | FOREIGN KEY (document_id) REFERENCES knowledge_base_documents(id) ON DELETE CASCADE |
| constraint | knowledge_base_versions | knowledge_base_versions_faq_id_fkey | FOREIGN KEY (faq_id) REFERENCES knowledge_base_faqs(id) ON DELETE CASCADE |
| constraint | knowledge_base_versions | knowledge_base_versions_knowledge_base_id_fkey | FOREIGN KEY (knowledge_base_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE |
| constraint | knowledge_base_versions | knowledge_base_versions_pkey | PRIMARY KEY (id) |
| constraint | knowledge_bases | knowledge_bases_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | knowledge_bases | knowledge_bases_pkey | PRIMARY KEY (id) |
| constraint | knowledge_bases | knowledge_bases_status_check | CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])) |
| constraint | knowledge_bases | knowledge_bases_updated_by_fkey | FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | lead_activity_events | lead_activity_events_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | lead_activity_events | lead_activity_events_lead_id_fkey | FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE |
| constraint | lead_activity_events | lead_activity_events_pkey | PRIMARY KEY (id) |
| constraint | lead_import_rows | lead_import_rows_business_id_fkey | FOREIGN KEY (business_id) REFERENCES business_profiles(id) ON DELETE SET NULL |
| constraint | lead_import_rows | lead_import_rows_duplicate_of_fkey | FOREIGN KEY (duplicate_of) REFERENCES business_profiles(id) ON DELETE SET NULL |
| constraint | lead_import_rows | lead_import_rows_import_id_fkey | FOREIGN KEY (import_id) REFERENCES lead_imports(id) ON DELETE CASCADE |
| constraint | lead_import_rows | lead_import_rows_import_id_row_number_key | UNIQUE (import_id, row_number) |
| constraint | lead_import_rows | lead_import_rows_pkey | PRIMARY KEY (id) |
| constraint | lead_import_rows | lead_import_rows_status_check | CHECK (status = ANY (ARRAY['review'::text, 'valid'::text, 'duplicate'::text, 'missing_phone'::text, 'malformed'::text, 'imported'::text, 'skipped'::text])) |
| constraint | lead_imports | lead_imports_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | lead_imports | lead_imports_pkey | PRIMARY KEY (id) |
| constraint | lead_imports | lead_imports_status_check | CHECK (status = ANY (ARRAY['preview'::text, 'importing'::text, 'completed'::text, 'failed'::text, 'rolled_back'::text])) |
| constraint | leads | leads_business_id_fkey | FOREIGN KEY (business_id) REFERENCES business_profiles(id) ON DELETE SET NULL |
| constraint | leads | leads_owner_id_fkey | FOREIGN KEY (owner_id) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | leads | leads_pkey | PRIMARY KEY (id) |
| constraint | profiles | profiles_id_fkey | FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE |
| constraint | profiles | profiles_pkey | PRIMARY KEY (id) |
| constraint | recordings | recordings_call_history_id_fkey | FOREIGN KEY (call_history_id) REFERENCES call_history(id) ON DELETE SET NULL |
| constraint | recordings | recordings_direction_check | CHECK (direction = ANY (ARRAY['incoming'::text, 'outgoing'::text])) |
| constraint | recordings | recordings_lead_id_fkey | FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE SET NULL |
| constraint | recordings | recordings_object_key_key | UNIQUE (object_key) |
| constraint | recordings | recordings_pkey | PRIMARY KEY (id) |
| constraint | saved_lead_views | saved_lead_views_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE CASCADE |
| constraint | saved_lead_views | saved_lead_views_pkey | PRIMARY KEY (id) |
| constraint | sim_devices | sim_devices_pkey | PRIMARY KEY (id) |
| constraint | smart_lists | smart_lists_created_by_fkey | FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL |
| constraint | smart_lists | smart_lists_pkey | PRIMARY KEY (id) |
| constraint | spending_limits | spending_limits_monthly_limit_usd_check | CHECK (monthly_limit_usd >= 0::numeric) |
| constraint | spending_limits | spending_limits_pkey | PRIMARY KEY (id) |
| constraint | spending_limits | spending_limits_provider_check | CHECK (provider = ANY (ARRAY['groq'::text, 'openai'::text, 'google-chirp'::text, 'sarvam'::text, 'tigris'::text, 'asterisk'::text])) |
| constraint | spending_limits | spending_limits_provider_key | UNIQUE (provider) |
| index | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_agent_id_knowledge_base_id_catego_key | CREATE UNIQUE INDEX ai_agent_knowledge_scopes_agent_id_knowledge_base_id_catego_key ON public.ai_agent_knowledge_scopes USING btree (agent_id, knowledge_base_id, category_id, document_id) |
| index | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_agent_idx | CREATE INDEX ai_agent_knowledge_scopes_agent_idx ON public.ai_agent_knowledge_scopes USING btree (agent_id, knowledge_base_id) |
| index | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_document_idx | CREATE INDEX ai_agent_knowledge_scopes_document_idx ON public.ai_agent_knowledge_scopes USING btree (document_id) |
| index | ai_agent_knowledge_scopes | ai_agent_knowledge_scopes_pkey | CREATE UNIQUE INDEX ai_agent_knowledge_scopes_pkey ON public.ai_agent_knowledge_scopes USING btree (id) |
| index | ai_agents | ai_agents_pkey | CREATE UNIQUE INDEX ai_agents_pkey ON public.ai_agents USING btree (id) |
| index | ai_knowledge_retrieval_sources | ai_knowledge_retrieval_sources_pkey | CREATE UNIQUE INDEX ai_knowledge_retrieval_sources_pkey ON public.ai_knowledge_retrieval_sources USING btree (id) |
| index | ai_knowledge_retrieval_sources | ai_knowledge_retrieval_sources_retrieval_idx | CREATE INDEX ai_knowledge_retrieval_sources_retrieval_idx ON public.ai_knowledge_retrieval_sources USING btree (retrieval_id) |
| index | ai_knowledge_retrievals | ai_knowledge_retrievals_agent_created_idx | CREATE INDEX ai_knowledge_retrievals_agent_created_idx ON public.ai_knowledge_retrievals USING btree (agent_id, created_at DESC) |
| index | ai_knowledge_retrievals | ai_knowledge_retrievals_pkey | CREATE UNIQUE INDEX ai_knowledge_retrievals_pkey ON public.ai_knowledge_retrievals USING btree (id) |
| index | business_phone_consent_events | business_phone_consent_events_phone_idx | CREATE INDEX business_phone_consent_events_phone_idx ON public.business_phone_consent_events USING btree (business_phone_id, created_at DESC) |
| index | business_phone_consent_events | business_phone_consent_events_pkey | CREATE UNIQUE INDEX business_phone_consent_events_pkey ON public.business_phone_consent_events USING btree (id) |
| index | business_phone_numbers | business_phone_business_idx | CREATE INDEX business_phone_business_idx ON public.business_phone_numbers USING btree (business_id) |
| index | business_phone_numbers | business_phone_call_eligible_idx | CREATE INDEX business_phone_call_eligible_idx ON public.business_phone_numbers USING btree (do_not_contact, consented_to_call, phone_normalized) |
| index | business_phone_numbers | business_phone_normalized_unique_idx | CREATE UNIQUE INDEX business_phone_normalized_unique_idx ON public.business_phone_numbers USING btree (phone_normalized) |
| index | business_phone_numbers | business_phone_numbers_pkey | CREATE UNIQUE INDEX business_phone_numbers_pkey ON public.business_phone_numbers USING btree (id) |
| index | business_phone_numbers | phone_reachability_status_idx | CREATE INDEX phone_reachability_status_idx ON public.business_phone_numbers USING btree (reachability_status, cooldown_until) |
| index | business_profiles | business_profiles_active_idx | CREATE INDEX business_profiles_active_idx ON public.business_profiles USING btree (created_at DESC) WHERE (deleted_at IS NULL) |
| index | business_profiles | business_profiles_category_idx | CREATE INDEX business_profiles_category_idx ON public.business_profiles USING btree (category) |
| index | business_profiles | business_profiles_location_idx | CREATE INDEX business_profiles_location_idx ON public.business_profiles USING btree (country, state, district, city, area) |
| index | business_profiles | business_profiles_pkey | CREATE UNIQUE INDEX business_profiles_pkey ON public.business_profiles USING btree (id) |
| index | business_profiles | business_verification_status_idx | CREATE INDEX business_verification_status_idx ON public.business_profiles USING btree (verification_status) |
| index | business_verification_reviews | business_verification_reviews_pkey | CREATE UNIQUE INDEX business_verification_reviews_pkey ON public.business_verification_reviews USING btree (id) |
| index | call_ai_analysis | call_ai_analysis_call_history_id_key | CREATE UNIQUE INDEX call_ai_analysis_call_history_id_key ON public.call_ai_analysis USING btree (call_history_id) |
| index | call_ai_analysis | call_ai_analysis_pkey | CREATE UNIQUE INDEX call_ai_analysis_pkey ON public.call_ai_analysis USING btree (id) |
| index | call_campaigns | call_campaigns_pkey | CREATE UNIQUE INDEX call_campaigns_pkey ON public.call_campaigns USING btree (id) |
| index | call_events | call_events_history_idx | CREATE INDEX call_events_history_idx ON public.call_events USING btree (call_history_id, created_at) |
| index | call_events | call_events_pkey | CREATE UNIQUE INDEX call_events_pkey ON public.call_events USING btree (id) |
| index | call_history | call_history_business_phone_idx | CREATE INDEX call_history_business_phone_idx ON public.call_history USING btree (business_phone_id, created_at DESC) |
| index | call_history | call_history_pkey | CREATE UNIQUE INDEX call_history_pkey ON public.call_history USING btree (id) |
| index | call_queue_items | call_queue_business_phone_idx | CREATE INDEX call_queue_business_phone_idx ON public.call_queue_items USING btree (business_phone_id) |
| index | call_queue_items | call_queue_items_campaign_id_lead_id_key | CREATE UNIQUE INDEX call_queue_items_campaign_id_lead_id_key ON public.call_queue_items USING btree (campaign_id, lead_id) |
| index | call_queue_items | call_queue_items_pkey | CREATE UNIQUE INDEX call_queue_items_pkey ON public.call_queue_items USING btree (id) |
| index | call_queue_items | call_queue_ready_idx | CREATE INDEX call_queue_ready_idx ON public.call_queue_items USING btree (status, next_attempt_at) |
| index | call_transcripts | call_transcripts_call_history_id_key | CREATE UNIQUE INDEX call_transcripts_call_history_id_key ON public.call_transcripts USING btree (call_history_id) |
| index | call_transcripts | call_transcripts_pkey | CREATE UNIQUE INDEX call_transcripts_pkey ON public.call_transcripts USING btree (id) |
| index | campaign_analytics | campaign_analytics_campaign_id_metric_date_key | CREATE UNIQUE INDEX campaign_analytics_campaign_id_metric_date_key ON public.campaign_analytics USING btree (campaign_id, metric_date) |
| index | campaign_analytics | campaign_analytics_pkey | CREATE UNIQUE INDEX campaign_analytics_pkey ON public.campaign_analytics USING btree (id) |
| index | conversation_messages | conversation_messages_conversation_idx | CREATE INDEX conversation_messages_conversation_idx ON public.conversation_messages USING btree (conversation_id, created_at) |
| index | conversation_messages | conversation_messages_pkey | CREATE UNIQUE INDEX conversation_messages_pkey ON public.conversation_messages USING btree (id) |
| index | conversations | conversations_agent_session_idx | CREATE INDEX conversations_agent_session_idx ON public.conversations USING btree (ai_agent_id, session_type, updated_at DESC) |
| index | conversations | conversations_lead_idx | CREATE INDEX conversations_lead_idx ON public.conversations USING btree (lead_id, last_message_at DESC) |
| index | conversations | conversations_pkey | CREATE UNIQUE INDEX conversations_pkey ON public.conversations USING btree (id) |
| index | customer_memory | customer_memory_lead_id_key | CREATE UNIQUE INDEX customer_memory_lead_id_key ON public.customer_memory USING btree (lead_id) |
| index | customer_memory | customer_memory_pkey | CREATE UNIQUE INDEX customer_memory_pkey ON public.customer_memory USING btree (id) |
| index | follow_ups | follow_ups_pkey | CREATE UNIQUE INDEX follow_ups_pkey ON public.follow_ups USING btree (id) |
| index | integration_usage | integration_usage_pkey | CREATE UNIQUE INDEX integration_usage_pkey ON public.integration_usage USING btree (id) |
| index | integration_usage | integration_usage_provider_created_idx | CREATE INDEX integration_usage_provider_created_idx ON public.integration_usage USING btree (provider, created_at DESC) |
| index | knowledge_base_audit_logs | kb_audit_base_created_idx | CREATE INDEX kb_audit_base_created_idx ON public.knowledge_base_audit_logs USING btree (knowledge_base_id, created_at DESC) |
| index | knowledge_base_audit_logs | knowledge_base_audit_logs_pkey | CREATE UNIQUE INDEX knowledge_base_audit_logs_pkey ON public.knowledge_base_audit_logs USING btree (id) |
| index | knowledge_base_categories | kb_categories_base_idx | CREATE INDEX kb_categories_base_idx ON public.knowledge_base_categories USING btree (knowledge_base_id, sort_order) |
| index | knowledge_base_categories | knowledge_base_categories_knowledge_base_id_slug_key | CREATE UNIQUE INDEX knowledge_base_categories_knowledge_base_id_slug_key ON public.knowledge_base_categories USING btree (knowledge_base_id, slug) |
| index | knowledge_base_categories | knowledge_base_categories_pkey | CREATE UNIQUE INDEX knowledge_base_categories_pkey ON public.knowledge_base_categories USING btree (id) |
| index | knowledge_base_document_tags | knowledge_base_document_tags_pkey | CREATE UNIQUE INDEX knowledge_base_document_tags_pkey ON public.knowledge_base_document_tags USING btree (document_id, tag_id) |
| index | knowledge_base_documents | kb_documents_base_status_idx | CREATE INDEX kb_documents_base_status_idx ON public.knowledge_base_documents USING btree (knowledge_base_id, status, updated_at DESC) |
| index | knowledge_base_documents | kb_documents_expiry_idx | CREATE INDEX kb_documents_expiry_idx ON public.knowledge_base_documents USING btree (policy_expires_at) |
| index | knowledge_base_documents | kb_documents_search_idx | CREATE INDEX kb_documents_search_idx ON public.knowledge_base_documents USING gin (to_tsvector('simple'::regconfig, ((COALESCE(title, ''::text) \|\| ' '::text) \|\| COALESCE(content, ''::text)))) |
| index | knowledge_base_documents | knowledge_base_documents_knowledge_base_id_slug_key | CREATE UNIQUE INDEX knowledge_base_documents_knowledge_base_id_slug_key ON public.knowledge_base_documents USING btree (knowledge_base_id, slug) |
| index | knowledge_base_documents | knowledge_base_documents_pkey | CREATE UNIQUE INDEX knowledge_base_documents_pkey ON public.knowledge_base_documents USING btree (id) |
| index | knowledge_base_faqs | kb_faqs_base_status_idx | CREATE INDEX kb_faqs_base_status_idx ON public.knowledge_base_faqs USING btree (knowledge_base_id, status, sort_order) |
| index | knowledge_base_faqs | kb_faqs_search_idx | CREATE INDEX kb_faqs_search_idx ON public.knowledge_base_faqs USING gin (to_tsvector('simple'::regconfig, ((COALESCE(question, ''::text) \|\| ' '::text) \|\| COALESCE(answer, ''::text)))) |
| index | knowledge_base_faqs | knowledge_base_faqs_pkey | CREATE UNIQUE INDEX knowledge_base_faqs_pkey ON public.knowledge_base_faqs USING btree (id) |
| index | knowledge_base_tags | kb_tags_base_idx | CREATE INDEX kb_tags_base_idx ON public.knowledge_base_tags USING btree (knowledge_base_id, name) |
| index | knowledge_base_tags | knowledge_base_tags_knowledge_base_id_slug_key | CREATE UNIQUE INDEX knowledge_base_tags_knowledge_base_id_slug_key ON public.knowledge_base_tags USING btree (knowledge_base_id, slug) |
| index | knowledge_base_tags | knowledge_base_tags_pkey | CREATE UNIQUE INDEX knowledge_base_tags_pkey ON public.knowledge_base_tags USING btree (id) |
| index | knowledge_base_versions | kb_versions_entity_idx | CREATE INDEX kb_versions_entity_idx ON public.knowledge_base_versions USING btree (knowledge_base_id, document_id, faq_id, version DESC) |
| index | knowledge_base_versions | knowledge_base_versions_pkey | CREATE UNIQUE INDEX knowledge_base_versions_pkey ON public.knowledge_base_versions USING btree (id) |
| index | knowledge_bases | knowledge_bases_pkey | CREATE UNIQUE INDEX knowledge_bases_pkey ON public.knowledge_bases USING btree (id) |
| index | knowledge_bases | knowledge_bases_status_idx | CREATE INDEX knowledge_bases_status_idx ON public.knowledge_bases USING btree (status, updated_at DESC) |
| index | lead_activity_events | lead_activity_events_pkey | CREATE UNIQUE INDEX lead_activity_events_pkey ON public.lead_activity_events USING btree (id) |
| index | lead_activity_events | lead_activity_lead_time_idx | CREATE INDEX lead_activity_lead_time_idx ON public.lead_activity_events USING btree (lead_id, occurred_at DESC) |
| index | lead_import_rows | lead_import_rows_import_id_row_number_key | CREATE UNIQUE INDEX lead_import_rows_import_id_row_number_key ON public.lead_import_rows USING btree (import_id, row_number) |
| index | lead_import_rows | lead_import_rows_pkey | CREATE UNIQUE INDEX lead_import_rows_pkey ON public.lead_import_rows USING btree (id) |
| index | lead_import_rows | lead_import_rows_status_idx | CREATE INDEX lead_import_rows_status_idx ON public.lead_import_rows USING btree (import_id, status) |
| index | lead_imports | lead_imports_pkey | CREATE UNIQUE INDEX lead_imports_pkey ON public.lead_imports USING btree (id) |
| index | leads | leads_business_idx | CREATE INDEX leads_business_idx ON public.leads USING btree (business_id) |
| index | leads | leads_email_idx | CREATE INDEX leads_email_idx ON public.leads USING btree (email) |
| index | leads | leads_phone_idx | CREATE INDEX leads_phone_idx ON public.leads USING btree (phone) |
| index | leads | leads_phone_unique_idx | CREATE UNIQUE INDEX leads_phone_unique_idx ON public.leads USING btree (phone) WHERE ((phone IS NOT NULL) AND (phone <> ''::text)) |
| index | leads | leads_pkey | CREATE UNIQUE INDEX leads_pkey ON public.leads USING btree (id) |
| index | leads | leads_status_idx | CREATE INDEX leads_status_idx ON public.leads USING btree (status) |
| index | profiles | profiles_pkey | CREATE UNIQUE INDEX profiles_pkey ON public.profiles USING btree (id) |
| index | recordings | recordings_checksum_unique_idx | CREATE UNIQUE INDEX recordings_checksum_unique_idx ON public.recordings USING btree (checksum_sha256) WHERE (checksum_sha256 IS NOT NULL) |
| index | recordings | recordings_created_at_idx | CREATE INDEX recordings_created_at_idx ON public.recordings USING btree (created_at DESC) |
| index | recordings | recordings_object_key_key | CREATE UNIQUE INDEX recordings_object_key_key ON public.recordings USING btree (object_key) |
| index | recordings | recordings_pkey | CREATE UNIQUE INDEX recordings_pkey ON public.recordings USING btree (id) |
| index | recordings | recordings_status_idx | CREATE INDEX recordings_status_idx ON public.recordings USING btree (status) |
| index | saved_lead_views | saved_lead_views_pkey | CREATE UNIQUE INDEX saved_lead_views_pkey ON public.saved_lead_views USING btree (id) |
| index | sim_devices | sim_devices_pkey | CREATE UNIQUE INDEX sim_devices_pkey ON public.sim_devices USING btree (id) |
| index | smart_lists | smart_lists_pkey | CREATE UNIQUE INDEX smart_lists_pkey ON public.smart_lists USING btree (id) |
| index | spending_limits | spending_limits_pkey | CREATE UNIQUE INDEX spending_limits_pkey ON public.spending_limits USING btree (id) |
| index | spending_limits | spending_limits_provider_key | CREATE UNIQUE INDEX spending_limits_provider_key ON public.spending_limits USING btree (provider) |

## Appendix C. RLS policy catalog

All 38 public tables have RLS enabled. The following are the deployed public policy expressions, not a simulated permission test. Role membership semantics still need dedicated authorization tests.

| Table | Policy | Roles | Command | USING | WITH CHECK |
| --- | --- | --- | --- | --- | --- |
| ai_agent_knowledge_scopes | staff manage agent knowledge scopes | authenticated | ALL | is_staff() | is_staff() |
| ai_agents | staff can manage agents | authenticated | ALL | is_staff() | is_staff() |
| ai_agents | staff can manage ai agents | authenticated | ALL | is_staff() | is_staff() |
| ai_knowledge_retrieval_sources | staff manage knowledge retrieval sources | authenticated | ALL | is_staff() | is_staff() |
| ai_knowledge_retrievals | staff manage knowledge retrievals | authenticated | ALL | is_staff() | is_staff() |
| business_phone_consent_events | staff can read business phone consent events | authenticated | SELECT | is_staff() |  |
| business_phone_numbers | staff can manage business phones | authenticated | ALL | is_staff() | is_staff() |
| business_profiles | staff can manage business profiles | authenticated | ALL | is_staff() | is_staff() |
| business_verification_reviews | staff can manage verification reviews | authenticated | ALL | is_staff() | is_staff() |
| call_ai_analysis | staff can manage call analysis | authenticated | ALL | is_staff() | is_staff() |
| call_campaigns | staff can manage campaigns | authenticated | ALL | is_staff() | is_staff() |
| call_events | staff can manage call events | authenticated | ALL | is_staff() | is_staff() |
| call_history | staff can manage history | authenticated | ALL | is_staff() | is_staff() |
| call_queue_items | staff can manage queue | authenticated | ALL | is_staff() | is_staff() |
| call_transcripts | staff can manage transcripts | authenticated | ALL | is_staff() | is_staff() |
| campaign_analytics | staff can manage campaign analytics | authenticated | ALL | is_staff() | is_staff() |
| conversation_messages | staff can manage conversation messages | authenticated | ALL | is_staff() | is_staff() |
| conversations | staff can manage conversations | authenticated | ALL | is_staff() | is_staff() |
| customer_memory | staff can manage customer memory | authenticated | ALL | is_staff() | is_staff() |
| follow_ups | staff can manage follow ups | authenticated | ALL | is_staff() | is_staff() |
| integration_usage | staff can read integration usage | authenticated | SELECT | is_staff() |  |
| knowledge_base_audit_logs | staff manage knowledge base audit logs | authenticated | ALL | is_staff() | is_staff() |
| knowledge_base_categories | staff manage knowledge base categories | authenticated | ALL | is_staff() | is_staff() |
| knowledge_base_document_tags | staff manage knowledge base document tags | authenticated | ALL | is_staff() | is_staff() |
| knowledge_base_documents | staff manage knowledge base documents | authenticated | ALL | is_staff() | is_staff() |
| knowledge_base_faqs | staff manage knowledge base faqs | authenticated | ALL | is_staff() | is_staff() |
| knowledge_base_tags | staff manage knowledge base tags | authenticated | ALL | is_staff() | is_staff() |
| knowledge_base_versions | staff read knowledge base versions | authenticated | SELECT | is_staff() |  |
| knowledge_bases | staff manage knowledge bases | authenticated | ALL | is_staff() | is_staff() |
| lead_activity_events | staff can manage lead activity | authenticated | ALL | is_staff() | is_staff() |
| lead_import_rows | staff can manage lead import rows | authenticated | ALL | is_staff() | is_staff() |
| lead_imports | staff can manage lead imports | authenticated | ALL | is_staff() | is_staff() |
| leads | staff can manage leads | authenticated | ALL | is_staff() | is_staff() |
| profiles | staff can read profiles | authenticated | SELECT | is_staff() |  |
| profiles | staff can update own profile | authenticated | UPDATE | (id = auth.uid()) | (id = auth.uid()) |
| recordings | staff can create recordings | authenticated | INSERT |  | is_staff() |
| recordings | staff can read recordings | authenticated | SELECT | is_staff() |  |
| recordings | staff can update recordings | authenticated | UPDATE | is_staff() | is_staff() |
| saved_lead_views | staff can manage saved lead views | authenticated | ALL | is_staff() | is_staff() |
| sim_devices | staff can manage sim devices | authenticated | ALL | is_staff() | is_staff() |
| smart_lists | staff can manage smart lists | authenticated | ALL | is_staff() | is_staff() |
| spending_limits | managers can manage spending limits | authenticated | ALL | is_manager() | is_manager() |
