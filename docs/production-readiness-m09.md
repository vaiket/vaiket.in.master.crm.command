# M09 — Production readiness and live infrastructure verification

**Date:** 2026-12-28

**Later local release update:** The named-tunnel and CRM service templates now target CRM on `127.0.0.1:5000`; the independent SaaS retains port 3000. The port 3000 observation below records the earlier inspected state. See the [consolidated release checklist](consolidated-release-checklist-20261228.md) for current local configuration and test results.

**Decision:** **NO-GO**

**Evidence-backed readiness:** **35/100**

**Git:** `c47ae40` and `e9de431` remain local and unpushed. M09 changes are uncommitted.
**Production operations:** no write, migration, credential rotation, DNS change, deployment, provider request, or call was performed.

## Scope and evidence

| Check | Verified result | Limit |
| --- | --- | --- |
| Live Supabase schema | Read-only SQL on 2026-12-28 00:45–00:48 UTC. 40 public tables had RLS enabled; 42 policies; 91 indexes. Existing row counts: Auth users/profiles 1/1, leads 39, business profiles 32, business phones 36, conversations 38, messages 208, call history 29, call events 1,168, recordings 16. | Counts and metadata only; no row contents were read. Counts matching M04 do not prove backup or integrity. |
| Live migration drift | Ledger absent. Seven expected tables, 11 expected RPC signatures, eight expected indexes, and both consent triggers from the reviewed security/voice migrations were absent. Objects from 010–012 were not present. | Applied migration history cannot be reconstructed by file name alone. Exact forward SQL must be reviewed against current definitions. |
| Live Auth | Public Auth settings GET returned HTTP 200 and `disable_signup=false`. `on_auth_user_created` trigger remains enabled. | No live Auth setting changed. Employee role and revocation tests need isolated identities. |
| Live RLS and grants | Sensitive policies on leads, business profiles, AI agents, conversations/messages, call history/events, and recordings generally allow all staff via `is_staff()`. Both `anon` and `authenticated` have `TRUNCATE`, `REFERENCES`, and `TRIGGER` grants on sensitive tables; 76 public broad `TRUNCATE` grants were counted. | RLS does not constrain `TRUNCATE`. Metadata proves excess grants and broad policies; it cannot prove cross-agent isolation. |
| Data retention | `profiles_id_fkey` and `call_history_lead_id_fkey` are validated `ON DELETE CASCADE` constraints. | Existing employee and call-history rows remain at risk from parent deletion until a reviewed restrictive migration is applied. |
| Dependency advisories | Elevated `npm audit --json --audit-level=high` succeeded: 0 info, low, moderate, high, or critical vulnerabilities for the current lockfile. | npm install still reported deprecated packages; advisory status can change. No dependency was changed. |
| Isolated database restore | A disposable PostgreSQL 18 cluster on `127.0.0.1:55432` applied the 26 repository migrations and restored synthetic data. Seven before/after counts were `1|1|1|1|1|1|1`, one joined relationship fingerprint matched, encrypted-object-independent archive was 289,889 bytes, dump 819 ms, restore 1,973 ms. Cluster was stopped. | Synthetic local rehearsal only. It does not verify a live encrypted Supabase backup, Auth recovery, object bytes, RTO, or RPO. |
| English voice endpoint | Three original local Microsoft David English 16 kHz WAVs added: ordinary, slow incomplete with low synthetic noise, and fast. Offline Vobiz media regression passed those alongside Hindi/Hinglish; English 440 ms intra-utterance pauses did not dispatch early. Eight synthetic turns, zero sequence/chunk gaps, 8 kHz stereo recording. | Groq STT accuracy, Sarvam pronunciation, natural human speech, and real background noise remain unverified. No provider API was called. |
| Local monitor | With localhost services absent, monitor emitted `crm_unavailable` and `voice_unavailable`; it also reported local memory/disk alerts. | This is the development host, not the VPS. The monitor has no external alert receiver; delivery was not tested. |
| Clean release build | A fresh HEAD archive outside the repository completed `npm ci` (497 packages) and Next production build (43 static pages) under Node 24.13.0 with no `.env*` files and only `NODE_ENV` plus two `NEXT_PUBLIC_SUPABASE_*` application variables. | The two public values came from local configuration; their final production values still need operator validation. Next emitted an existing Supabase Edge Runtime `process.version` warning requiring staging runtime checks. The earlier nested attempt inherited parent tooling paths and is not counted. |
| Cloudflare Tunnel | Reviewed the named-tunnel template: `command.vaiket.in` → `127.0.0.1:3000`, `voice.vaiket.in` → `127.0.0.1:8787`, default 404. The edge and CRM systemd units bind loopback with restart policies. | No tunnel UUID, credential file, VPS access, `cloudflared` binary, DNS route, TLS, service, or external WSS verification was available. Nothing was activated. |

Read-only evidence commands: `node scripts/inspect-live-readonly.mjs`, `node scripts/inspect-live-m09-readonly.mjs`, and `node scripts/inspect-live-auth.mjs`. Their PostgreSQL connection enforces `default_transaction_read_only=on`, a 15-second statement timeout, and a 3-second lock timeout. The database queries returned metadata and aggregate counts only.

Local regression after the first English fixture: `npm test` passed on Node 24.13.0, including 45/45 unit tests, 3/3 callback integrations, media simulation, session cleanup, fake Sarvam isolation, and mocked call creation. `npm exec -- tsc --noEmit`, `npm run lint`, and `git diff --check` passed. The expanded eight-turn media simulation also passed as a targeted run after adding slow, fast, incomplete, and low-noise English fixtures. The local report does not count any of these as live provider performance.

M09 local files changed: `scripts/test-vobiz-media.mjs`; new `test-audio/male-english-16khz.wav`, `test-audio/male-english-slow-incomplete-16khz.wav`, `test-audio/male-english-fast-16khz.wav`, `scripts/inspect-live-m09-readonly.mjs`, `scripts/verify-clean-build-m09.mjs`, and this report. No migration, runtime provider implementation, dependency, lockfile, tunnel, or systemd file was modified.

## Critical security findings

1. **Excess table grants and broad staff policies.** Live `anon` and `authenticated` roles have `TRUNCATE`, `REFERENCES`, and `TRIGGER` on sensitive tables. RLS does not protect `TRUNCATE`. Existing `is_staff()` policies grant staff-wide access across leads, business profiles, AI agents, calls, conversations, and recordings. Root cause: older default grants and policies remain live; the restrictive 001/004 security reconciliation is not applied. Prepare a non-destructive revocation of `TRUNCATE, REFERENCES, TRIGGER` from `anon, authenticated` on public tables, inspect future default privileges, and replace staff-wide policies with the reviewed assigned-agent/manager policies. Rehearse against a restored copy before live approval. Do not infer that an API path exposes SQL `TRUNCATE`; the database privilege itself is the verified risk.
2. **Public signup and automatic profile creation.** Live Auth reported `disable_signup=false`, and the `on_auth_user_created` trigger still exists. Root cause: Supabase Auth configuration and migration 010 have not been applied. Disable signup only after separate approval, reconcile 010, and verify admin provisioning plus revocation with isolated identities.
3. **Voice and AI database dependencies absent.** The ledger and expected call admission, callback idempotency, inbound conversation, employee provisioning, and AI budget objects are missing. Root cause: unresolved migration drift through 001, 004, and 010–012. Calls and AI spend must remain disabled. Prepare exact forward reconciliation after a verified backup/restore; preserve all rows.
4. **Cascade-delete retention risk.** Both `profiles_id_fkey` and `call_history_lead_id_fkey` remain `ON DELETE CASCADE`. Root cause: migration 010 is absent. Preflight orphan references, then apply restrictive constraints only after approval. Never delete data to make a constraint validate.

## High and medium operational findings

- **High — Recovery is unproved for live records and recordings.** `infra/backup/backup-postgres.sh` and `restore-isolated.sh` exist, but `age` and `rclone` were not available locally, and no independent encrypted Tigris destination or isolated bucket was supplied. Production RPO/RTO cannot be claimed. Require encrypted DB and object copies, checksum verification, restored counts/relationships, sampled `recordings.checksum_sha256` comparison, and measured time before migration.
- **High — Historical Tigris credentials need revocation evidence.** Both credential fields were non-empty in historical commit `c4b17a6`. Current local values are present and do not equal the historical values; no values were displayed. This does not establish that old keys were revoked or that current keys have appropriate scope. Owner must rotate/revoke historical keys and confirm via the Tigris control plane before production.
- **High — External alerting and VPS behavior unverified.** `scripts/monitor-local.mjs` writes JSON alerts to journald and exits nonzero on failures. There is no external receiver or delivery receipt. VPS firewall, SSH, disk, restart, spool timer, TLS, and service ownership were not read from a live host.
- **Medium — Voice acceptance is incomplete.** Offline ordinary, slow/incomplete, fast, and low synthetic-noise English endpoint behavior now passes; real STT/LLM/TTS latency, error rates, human speakers/real noise, Sarvam reconnect cost, and Cloudflare-versus-direct WSS still need approved measurements. The M07 60-minute soak used mocked providers and mostly idle sessions.
- **Medium — Dependency maintenance.** Current advisories are zero, but `npm ci` emits deprecated-package warnings. Plan routine dependency upgrades after production blockers are resolved; do not change versions during this release gate without regression review.
- **Medium — Edge Runtime warning.** The isolated Next build succeeded but reported that `@supabase/supabase-js` references `process.version` through `@supabase/ssr` in the session middleware import trace. Verify middleware login/session refresh behavior on the isolated VPS release before claiming runtime compatibility.

## Secure Tigris rotation and restoration plan

1. Owner identifies all Tigris key IDs and their allowed buckets/actions in the Tigris console. Record identifiers only in the secure operations log.
2. Create a new least-privilege runtime key, and a separate read-only backup key. Store both in the approved secret manager or root-owned `0600` environment files. Never commit or echo values.
3. Validate new credentials against an isolated synthetic object and the intended bucket scope. Confirm production read/write behavior only after separate production approval.
4. Revoke the historical key pair and any superseded active key. Verify rejection using key identifiers and an approved control-plane check; never log the key values.
5. Configure an independent encrypted `rclone crypt` destination. Use `copy`, never `sync` or `purge`; retain key/version/checksum inventory. Restore sampled objects to an isolated bucket and compare SHA-256 with the database's recording checksum.
6. Obtain a separate encrypted PostgreSQL dump, restore it only to an isolated target, compare counts and relationships, then measure backup age and full restore time. The local 1,973 ms synthetic restore is not a production RTO.

No credential rotation, Tigris API request, live backup, or object restore was run in M09.

## Migration, infrastructure, and rollback gate

1. Keep `TELEPHONY_DIALING_ENABLED=false`, `DIALING_ENABLED=false`, `AI_SPENDING_ENABLED=false`, and `AI_SPENDING_KILL_SWITCH=true`.
2. Before live DDL, obtain encrypted database and Tigris backups and a verified isolated restoration. Capture fresh schema/policy/grant definitions and row counts.
3. Prepare exact idempotent 001/004 reconciliation, the grant revocation, then 010, 011, and 012 in that order. Review affected RPC signatures, indexes, policies, and restrictive foreign-key preflights against the restored copy. Reconstruct the ledger only from verified live definitions.
4. Obtain separate approvals for live migrations and Auth signup changes. Confirm row counts and RLS after each change.
5. Keep the existing `infra/cloudflared/vaiket-named-tunnel.example.yml` unactivated. When deployment is approved, install a UUID/credential file under `/etc/cloudflared`, run `cloudflared tunnel ingress validate`, then route only the approved domains. No interactive Access challenge may block Vobiz callbacks/WSS; application signature and replay checks remain mandatory.
6. Use the M08 [ordered manual deployment checklist](production-release-checklist-m08.md) for VPS installation, systemd services/timers, no-call smoke tests, controlled test call gate, and rollback. Code rollback uses the prior release symlink. Database rollback is a separately approved forward correction or isolated restore/cutover; preserve spools and all existing rows.

## Approval and access needed for remaining verification

- **Provider measurement approval:** authorize only direct synthetic requests to Groq STT and LLM and Sarvam TTS using the local original English fixture and synthetic prompts. No Vobiz outbound call, customer data, CRM persistence, or live dialing. Cap request count and report stage latency/error measurements separately from production traffic.
- **Backup access and approval:** provide an independent encrypted backup destination, `age` recipient/key custody, read-only Tigris source scope, isolated destination bucket, and permission for read-only production data export. Approve any isolated object write; no production object write is proposed.
- **Alert/VPS access:** provide the VPS host and read-only operator access, plus an approved alert receiver/test channel. Approval is needed before sending synthetic test alerts to an external destination.
- **Production changes:** separate explicit approval is still required for credential rotation/revocation, Auth changes, live migrations, DNS routes, tunnel activation, service deployment, or any real outbound call.

## Readiness score and decision

The conservative **35/100** score remains. Evidence allocation: local application tests and isolated build **18/20** (Edge Runtime warning and no staging runtime); dependency scan **10/10** (current lockfile only); live Auth/database access controls **0/25** (critical verified drift); disaster recovery **3/20** (synthetic restore only); voice acceptance **4/10** (offline English/Hindi/Hinglish endpoints, no real provider measurements); VPS/tunnel/monitoring **0/15** (no live host or delivered alerts). The newly verified `TRUNCATE` grants and staff-wide policies prevent any readiness increase. There is no production GO until they are remediated and independently retested.

**Final decision: NO-GO.** All production dialing and automated customer messaging remain disabled.
