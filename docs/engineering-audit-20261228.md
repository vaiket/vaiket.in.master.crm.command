# Vaiket CRM and Voice Engine engineering audit — 2026-12-28

**Release decision: NO-GO.** This review used the local source tree and existing reports. It did not reach the VPS, the deployed `crm-v2-20261228-025937` artifact, the production database, or a real Vobiz call. No credentials were read or displayed, and no service was deployed.

## Calling failure and evidence boundary

The supplied incident evidence establishes that the answer POST reaches the Voice Edge and is rejected before answer XML or a media WebSocket is established. This is the earliest observed failing stage. The missing expected request fields and the resulting verification failure are reported production observations; this local review did not capture the provider request. The exact cause of Vobiz 7011 and the difference between the provider's actual request and the deployed verifier remain unproved. Do not claim provider acceptance from the offline tests.

The current call path is CRM call admission and provider start (`app/api/telephony/vobiz/calls/route.ts`, `lib/telephony/vobiz-provider.ts`), then provider answer POST to the Voice Edge, CRM answer XML (`app/api/telephony/vobiz/answer/route.ts`), Vobiz WebSocket media (`backend/vobiz-edge/server.ts`), CRM media turns, Groq STT and LLM, Sarvam TTS, hangup event, recording spool and upload, transcript spool, and database reconciliation. With the observed callback rejection, the XML and every subsequent stage are unreachable in that production attempt.

The [Vobiz Voice API overview](https://www.vobiz.ai/products/voice-api/) describes the answer URL returning XML after call connection. The [Vobiz streaming guide](https://www.vobiz.ai/docs/integrations/speechmatics) shows a bidirectional `<Stream>` with `keepCallAlive="true"` and inbound audio, matching the current answer XML shape. These published examples support the downstream design only; they do not establish acceptance of the deployed callback or a successful real call. The local answer-endpoint probe treats a rejection response as proof of reachability, so its passing result cannot certify a provider callback.

The repository has no tag or commit identified as the last **real-call working** version. `c4b17a6` imported an existing voice implementation; `61b4d35` changed call admission and callbacks; `c47ae40` added production and streaming hardening; `e9de431` added realtime hardening. The present `e986f92` branch plus uncommitted work is not the named production artifact. Earlier local Quick Tunnel instructions show a development workflow, but no captured successful call and exact source revision. A production comparison against `crm-v2-20261228-025937` remains pending.

## Ranked findings

| Severity | Finding | Status |
| --- | --- | --- |
| Blocker | Answer callback is rejected before XML and WebSocket according to supplied production evidence. Vobiz 7011 remains unexplained by a captured provider request. | Unresolved; no real provider acceptance |
| Blocker | Current production release bytes and the last known real-call working revision were unavailable for comparison. | Unresolved |
| Critical | The earlier read-only M09 report found production migration drift, including missing call and AI dependencies. This audit did not recheck the live schema. | Unresolved; no live migration |
| High | The pending CDR recovery migration and helper can close a matching completed call in local tests, but the actual provider CDR field set and live-schema compatibility were not verified here. | Pending provider and restored-schema check |
| High | Recording and transcript spools retain failed jobs in local tests; production object recovery, call-event ordering, and end-to-end persistence remain unverified. | Unresolved live acceptance |
| Medium | The conversation context reload selected the oldest 30 messages after cache expiry, losing recent turns in long conversations. | Fixed locally: latest 30 now returned in chronological order |
| Medium | The edge has session, socket, utterance, recording, and spool caps, but VPS CPU, RAM, disk growth, provider latency, and end-to-end timeout behavior have no current production measurement. | Unresolved capacity gate |
| Medium | The clean build emits an existing Supabase Edge Runtime warning about `process.version`. | Build passes; staging session behavior unverified |

## Local changes and existing pending work

This audit changed `app/api/telephony/vobiz/media-turn/route.ts` to load the latest 30 persisted messages in chronological order, and added this report. The 46 other pending files were preserved exactly as found; their [full tracked and untracked inventory](consolidated-release-checklist-20261228.md#exact-files-intended-for-the-consolidated-commit) remains the source inventory. The two additions bring the reviewable working-tree inventory to **48 paths**: 26 modified tracked files and 22 untracked files. The pending CDR recovery, port 5000 alignment, English fixtures, and manual release procedures are candidate work, not a proven production repair.

The intended architecture in the pending templates is CRM `127.0.0.1:5000`, Voice `127.0.0.1:8787`, `command.vaiket.in` and `voice.vaiket.in` through the named tunnel, and the independent SaaS on port 3000. Repository templates do not prove the VPS matches them. The Git-ignored production environment directory was inaccessible in this sandbox, so local development and production variable **names and public origins** were not compared here. The VPS authentication archive was not reconciled.

## Verification in this audit

| Check | Result | Boundary |
| --- | --- | --- |
| `npm.cmd run test:vobiz-media` | Passed: eight synthetic turns, 1,622 inbound frames, zero reported sequence and chunk gaps, stereo 8 kHz recording. | Mocked local media |
| `npm.cmd run test:vobiz-ai-stream` | Passed: two isolated turns with a fake Sarvam WebSocket. | Fake provider |
| Selected non-security unit tests | 38 passed, including reconciliation, recovery, recording and transcript spools, streaming, AI budget, and CRM data handling. | Synthetic records, mocked providers, and local files |
| `npx.cmd tsc --noEmit --incremental false` | Passed after the context edit. | Source type check |
| `npm.cmd run lint` | Passed after the context edit, zero warnings. | Source static check |
| Clean current-worktree production build | Passed after the context edit: 314 source files, 43 static pages, no local environment files, placeholder public build values. | Local dependencies; not a deployable artifact |
| Full unit/integration suite, callback and WebSocket regression, migration tests, dependency audit | Not rerun in this audit. Earlier results are documented in the [consolidated checklist](consolidated-release-checklist-20261228.md). | No current independent result |

The pending CDR SQL test is reported as passed on an isolated fresh PostgreSQL cluster in the earlier checklist. The live schema, production data restore, and CDR response contract are separate gates. Do not apply migrations or release code based on that local result.

## Release preparation state

The [production comparison worksheet](production-comparison-readonly-20261228.md) and [manual release and rollback procedure](manual-consolidated-release-20261228.md) are prepared for operator review; neither was executed. The frozen source revision, exact release artifact, migration compatibility, and real provider call acceptance are missing. No commit, push, migration, deployment, or call was performed in this audit.
