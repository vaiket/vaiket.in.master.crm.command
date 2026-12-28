# Milestone 07 — Realtime Voice Production Hardening

**Prepared:** 2026-12-28

**Baseline:** local commit `c47ae40` (`codex/milestone-02-completion`)

**Decision:** **NO-GO for production**

**Production dialing:** must remain disabled

**Port update for release use:** CRM now targets `127.0.0.1:5000` and Voice Engine remains on `127.0.0.1:8787`; the independent SaaS retains port 3000. The test observations below remain Milestone 07 evidence.

## Executive result

The local voice changes and offline verification passed. The completed one-hour, 50-session lifecycle soak had no edge errors, and all sessions were reclaimed after shutdown. The 10- and 25-session one-minute runs also passed. The repository test suite, TypeScript check, lint, and optimized Next build passed on Node.js 24.13.0.

These results do not establish production readiness. The soak used a mocked CRM, no providers, and mostly idle WebSocket sessions. There are no production provider latency measurements, English speech fixture, Tigris restore rehearsal, fresh live database comparison, VPS inspection, live alert-delivery test, or completed online dependency audit. The user-provided readiness baseline of **35/100 remains 35/100**: none of the production controls were changed or independently verified in this milestone.

No VPS deployment, live migration, authentication change, DNS update, provider API request, real call, or customer message was performed. No production records were written or deleted.

## Architecture and local changes

The M06 voice path remains Vobiz PCMU media over WebSocket, an edge process with VAD and bounded session state, a CRM media-turn route, Groq Whisper STT, Groq streamed LLM output, and Sarvam streaming TTS. Supabase remains the CRM database and Tigris remains the recording object store. No provider or voice architecture was replaced.

Local changes made for M07:

- Bounded the Sarvam audio queue and exposed aggregate queue counters. The edge now reports accepted, closed, abnormal, and errored sessions; failed turns; active and peak sessions; buffered bytes; CPU, RSS, heap, and event-loop delay.
- Added periodic CRM audio-queue and turn-spool metrics without transcript or audio contents.
- Added aggregate recording and transcript-spool disk caps, serialized spool writes, restart recovery coverage, and stable retry identities. Failed jobs remain on disk; the cap does not delete pending data.
- Added bounded Groq STT and LLM timeouts. Timeout and cancellation errors are sanitized and do not retry a timed-out provider request.
- Raised the fast clean-speech endpoint floor from 350 ms to 550 ms. The media regression now checks a 440 ms pause during long speech and a 700 ms pause during a short slow utterance.
- Retired each completed Sarvam turn socket. Sarvam audio messages have no turn identifier, so a delayed frame from a previous turn cannot be routed to the next turn’s mutable audio handler. This adds a provider connection handshake per completed turn; live latency and provider connection limits must be measured before acceptance.
- Added mocked recovery coverage for provider 503/429, cancellation, STT timeouts (request and response-body), LLM timeouts (request and stream), a budget database outage, Sarvam disconnection, Vobiz abnormal WebSocket close, disk caps, client-cancelled TTS cleanup, and process-restart spool delivery.

No database migration was added or applied. No package or lockfile dependency was changed.

### Exact local files changed

- `.env.example`
- `app/api/telephony/vobiz/media-turn/route.ts`
- `backend/vobiz-edge/server.ts`
- `lib/ai/providers.ts`
- `lib/ai/sarvam-call-pool.ts`
- `lib/ai/voice-audio-stream.ts`
- `lib/telephony/recording-spool.ts`
- `lib/telephony/voice-turn-spool.ts`
- `scripts/soak-vobiz-sessions.mjs` (new)
- `scripts/test-vobiz-ai-stream.ts`
- `scripts/test-vobiz-media.mjs`
- `scripts/test-vobiz-session-limits.mjs`
- `tests/unit/adaptive-endpoint.test.ts`
- `tests/unit/provider-recovery.test.ts` (new)
- `tests/unit/recording-spool.test.ts`
- `tests/unit/voice-audio-stream.test.ts`
- `tests/unit/voice-turn-spool.test.ts`
- `docs/production-release-checklist-m08.md` (new ordered manual release checklist)
- `docs/voice-engine-m07-verification-report.md` (new)

### M08 release review

Final review against `c47ae40` found that a client-cancelled response could leave the active TTS session open while a provider flush was pending. The stream now closes the provider session through an idempotent cleanup path on cancellation, timeout, failure, and completion. A dedicated cancellation regression test was added. This is a local cleanup fix within the M07 voice-stream scope; it does not change the provider or voice architecture.

## Long-duration and conversation verification

All three soak runs were local synthetic sessions with a mocked CRM. They emitted a synthetic greeting and one 20 ms silence frame per session every 15 seconds. This is sustained session and reconnect coverage, not sustained speech throughput or provider load.

| Run | Result | Resource samples | Cleanup |
| --- | --- | --- | --- |
| 10 sessions, 1 minute | 10/10 greetings, 30 media frames, 0 errors | RSS p50/p95 64.6/74.9 MB; heap p50/p95 13.8/17.8 MB; CPU max 6.23%; sampled event-loop-delay p95 max 33.1 ms; all queue-byte samples 0 | 10 accepted/10 closed; active 0; forced-GC heap 5.52 MB, RSS 48.9 MB |
| 25 sessions, 1 minute | 25/25 greetings, 75 media frames, 0 errors | RSS p50/p95 66.2/91.5 MB; heap p50/p95 15.6/23.8 MB; CPU max 8.68%; sampled event-loop-delay p95 max 34.14 ms; all queue-byte samples 0 | 25 accepted/25 closed; active 0; forced-GC heap 5.52 MB, RSS 48.8 MB |
| 50 sessions, 60 minutes | **Passed**; 200 accepted/closed sessions; 150 reconnects across three 15-minute TTL cycles; 11,950 media frames; 200/200 greetings; 0 errors | RSS p50/p95/p99 79.2/106.1/108.1 MB, max 115.3 MB; heap p50/p95/p99 18.8/23.2/27.1 MB, max 35.5 MB; CPU p50/p95/p99 1/2/4%, max 27.06%; sampled event-loop-delay p95 p50/p95/p99 33/33/34 ms, max 40.11 ms; outbound, utterance, and recording-buffer samples all 0 | active 0; 200 accepted/200 closed; 150 abnormal closes were expected TTL terminations; 0 socket errors; forced-GC heap 5.52 MB, RSS 41.7 MB |

The transient RSS increase after a TTL reconnect peaked at about 115 MB and later fell. The forced-GC result confirms reclamation for this mock lifecycle test. It does not model provider buffers, continuous 50-session audio, or production traffic.

The media regression passed four turns using the checked-in Hindi and Hinglish audio. Observed endpoint thresholds were `[550, 550, 850, 600]` ms. It preserved a 440 ms mid-sentence pause during long speech and a 700 ms pause during a short slow utterance; it also verified repeated playback interruption (`clearAudioCount: 3`), 0 sequence/chunk gaps, and an 8 kHz stereo recording with nonzero inbound and outbound audio. Unit policy tests check the conservative threshold for short speech and a high noise floor.

There is **no English speech fixture**. Windows reports installed English voices, but the local speech renderer hung when asked to create a WAV, and no fixture was retained. English phrase segmentation tests pass, but English speech endpoint accuracy, word error rate, and pronunciation remain unverified. Synthetic pause tests also do not cover all slow-speaker pauses or real background noise.

## Failure recovery, security, and observability

`npm test` passed on the final source:

- Runtime check confirmed Node.js 24.13.0 and native WebSocket support.
- Media simulation, session-limit/abnormal-close cleanup, fake Sarvam protocol and delayed-audio isolation, and mocked call-start tests passed. The call-start test replaced network fetch and made no provider request.
- **45/45 unit tests passed after final M08 review**, including spreadsheet import, request-body/rate-limit boundaries, adaptive endpoint behavior, spool caps/restart recovery, provider failures, bounded queue cleanup, and client-cancelled TTS cleanup. The earlier M07 run was 44/44 before the M08 regression test was added.
- **3/3 callback integration tests passed**, covering signed answer callbacks, callback idempotency, and replay protection with local mock servers.
- `npm.cmd exec -- tsc --noEmit` passed after fixing a wake-callback typing issue in the bounded stream.
- `npm.cmd run lint` passed.
- `npm.cmd run build` passed and generated all 43 static pages. Next loaded the developer `.env.local` for this local build. A clean release build using only the deployment’s approved build-time public variables remains to be verified through the prepared release process.
- `npm.cmd ls --depth=0` exited successfully. It reports two local extraneous packages (`@emnapi/runtime` and `@img/sharp-wasm32`); a clean `npm ci` release build is still required.
- Four `npm audit --audit-level=high` attempts failed because the npm advisory bulk endpoint returned an error; npm also could not write its local audit log. **No vulnerability-free result is claimed.**

Instrumentation now records endpoint, STT, LLM first-token, first TTS phrase, first audio, first outbound frame, end-of-turn-to-outbound, and interruption-to-clear durations. A bounded 512-sample rolling snapshot reports p50/p95/p99 per stage. Runtime metrics include active and peak sessions, failure counters, CPU, RSS, heap, event-loop delay, and audio/utterance/recording buffers. CRM logs aggregate queue and spool counts/bytes. The local monitor checks readiness, disk, pending recordings, stuck calls, and expired reservations, and emits alert names to journald.

There is no configured external alert receiver or verified alert delivery. No provider stage latency was measured in the one-hour soak: provider calls were mocked out. Provider timeouts, provider rate limits, actual STT/LLM/TTS latency, audible latency, and Cloudflare-versus-direct WSS latency require controlled staging or production acceptance measurements.

Tracked-file/history credential scanning printed no secret values. High-confidence token-pattern scans found no credential candidates; broader key-pattern matches were in local mock/test fixtures. `gitleaks` is not installed, so this is not an exhaustive scanner result. The exact history check found both Tigris credential fields non-empty in `backend/.env.example` at commit `c4b17a6`; the values are blank in `c47ae40`. Their validity is unknown. **Treat those historical values as potentially real and manually rotate both Tigris keys before production use or any push to a destination whose privacy is not verified.** No rotation or history rewrite was performed.

## Database and disaster recovery status

The last recorded live read-only inventory is the M04 report dated 2026-12-27, not a fresh M07 connection. It reported 1 Auth user/profile, 39 leads, 32 business profiles, 36 business phone numbers, 38 conversations, 208 messages, 29 call-history rows, 1,168 call events, and 16 recordings. It also reported 40 public tables with RLS enabled, 42 policies, 91 indexes, a missing `supabase_migrations.schema_migrations` ledger, missing Vobiz/employee/AI-budget RPCs, public signup enabled (`disable_signup: false`), and cascade-delete foreign keys. Migration files 010–012 were not confirmed live. Do not infer that this schema or these counts remain current.

The local DB test port `127.0.0.1:55432` did not accept connections, and no local PostgreSQL test credentials were configured. The M07 isolated RLS/migration and backup-restore commands were therefore not rerun. Prior M04 documentation records a **synthetic-local-only** rehearsal of all 26 migrations with seven matching record counts, a matching relationship fingerprint, 664 ms dump and 1,675 ms restore. That does not verify current live records or production recovery. No Tigris object backup or restore was available; the repository’s backup README says object-copy configuration is blocked until destination, retention, and encryption key custody are supplied. RPO 24 hours and RTO 4 hours remain proposals, not measured targets.

### Non-destructive migration order for the approval window

1. Keep dialing and AI spending disabled. Take and checksum an encrypted PostgreSQL backup and an independent encrypted Tigris object copy. Restore both to isolated targets, compare record counts/relationships and `recordings.checksum_sha256` against restored object bytes.
2. Capture a fresh read-only live schema inventory: tables/columns, RPC signatures, policies, grants, triggers, indexes, constraints, and migration ledger. Compare each object with migrations `202612270001`–`202612270012`; do not run the whole chain or mark versions applied by filename guesswork.
3. Prepare forward-only, idempotent reconciliation for the exact observed drift. Ensure dependencies from `202612270001_milestone01_security_calls.sql` and `202612270004_milestone01_access_queue.sql` (including Vobiz admission, callback idempotency, and inbound conversation RPCs) are present before applying later dependent changes.
4. Apply and verify `202612270010_production_security.sql`; preflight orphaned references before validating its restrictive foreign keys. It removes automatic Auth-user profile creation and adds controlled employee provisioning. Preserve all existing rows.
5. Apply and verify `202612270011_ai_budget.sql` only while AI spending stays disabled. It adds budget tables and reserve/settle RPCs.
6. Apply and verify `202612270012_recording_delivery.sql` for recording delivery grants and checksum indexing. Check current recording rows, object keys, and retention first. No deletes, truncates, resets, or destructive rollback.

The exact live migration set cannot be declared until step 2 establishes current drift. If a constraint preflight fails, stop that migration and prepare a compatibility correction; do not remove rows to make validation pass. Application rollback is a release-symlink rollback. Database changes require a forward correction or a separately approved restore/cutover.

## Git verification

- `HEAD`: `c47ae40` — “Complete production hardening and voice streaming”.
- Branch: `codex/milestone-02-completion`.
- Remote: `https://github.com/vaiket/vaiket.in.master.crm.command.git`.
- M07 changes are uncommitted locally. No push was attempted. Destination ownership and privacy are not independently verified, and the prior push rejection remains in force.

## Manual production execution plan — approval required

No command below was run against production. Approval is required before live migrations, Auth changes, VPS service activation, DNS routes, Vobiz callback configuration, controlled calls, or any secret rotation.

### 1. Backup, isolated restore, and migration rehearsal

Use the existing `infra/backup/backup-postgres.sh` on an approved backup host. Put `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `BACKUP_DIR`, and `BACKUP_RECIPIENTS_FILE` in a root-readable protected environment file; keep the `age` private identity offline. The script streams `pg_dump` through `age` and writes a SHA-256 sidecar.

```bash
sudo install -o root -g root -m 0600 <secure-backup-env-file> /etc/vaiket/backup.env
sudo bash -c 'set -a; . /etc/vaiket/backup.env; set +a; /opt/vaiket/current/infra/backup/backup-postgres.sh'
cd <independent-backup-directory> && sha256sum -c <encrypted-archive>.sha256
```

Restore only to a loopback disposable database, using a separate protected restore environment and the repository guard:

```bash
set -a; . <protected-loopback-restore-env>; set +a
./infra/backup/restore-isolated.sh <encrypted-archive> <offline-age-identity-file> crm_restore_m07
```

Record before/after counts for Auth users, profiles, leads, business profiles, conversations, call history, and recordings; compare joined lead/business/call/recording relationships and checksums. For Tigris, first create a separately encrypted destination and a read-only source credential; use `rclone copy` (never `sync`/`purge`) to preserve source objects, then restore sampled objects into an isolated bucket and compare SHA-256 to the database checksum. No object-backup script or live object evidence currently exists.

### 2. Live schema and Auth gate

Under an approved read-only connection, run `supabase migration list --linked` and `scripts/inspect-live-readonly.mjs`, retain schema-only output, and map each repository migration to verified live objects. Reconstruct the migration ledger only where definitions prove application. After the isolated restore rehearsal, apply only the reviewed forward reconciliation/migrations in the order above.

Separately set Supabase Auth signup to disabled, set the site URL to `https://command.vaiket.in`, and review allowed redirects. Verify with isolated admin, manager, and two agent identities: provisioning is admin-controlled; cross-agent lead/call/recording/profile/AI-setting reads are denied; unauthorized APIs are denied; revocation invalidates prior sessions. Do not create or revoke live employee identities for testing without separate approval.

### 3. VPS installation and services

Use Ubuntu 24.04 and the exact Node.js 24.13.0 runtime at `/opt/vaiket/node-v24.13.0`. Create the restricted `vaiket-crm`, `vaiket-voice`, `vaiket-tunnel`, and `vaiket-monitor` accounts and persistent state directories first. Install server secrets outside release directories under `/etc/vaiket`; use root-owned mode `0600` environment files. Preserve recording spool files across releases.

Prepare a versioned source archive from a reviewed, clean local revision (the current M07 worktree is dirty). The prepared script rejects local `.env` files and runs tests, TypeScript, lint, and build without switching services:

```bash
sudo /opt/vaiket/current/infra/deploy/prepare-release.sh <version> <reviewed-source.tar.gz>
sudo systemd-analyze verify infra/systemd/vaiket-crm.service infra/systemd/vaiket-voice.service infra/systemd/vaiket-tunnel.service infra/systemd/vaiket-turn-spool.service infra/systemd/vaiket-monitor.service
```

After a separate deployment approval and validated environment files, install/enable the local services and spool/monitor timers, then activate the reviewed release:

```bash
sudo systemctl enable --now vaiket-crm.service vaiket-voice.service vaiket-turn-spool.timer vaiket-monitor.timer
sudo /opt/vaiket/current/infra/deploy/activate-release.sh <version>
```

Enable `vaiket-tunnel.service` only after the Named Tunnel configuration and its approved DNS routes are in place.

Build-time values are only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`; all provider, service-role, Tigris, tunnel, and backup credentials remain server-side. Keep `TELEPHONY_DIALING_ENABLED=false`, `DIALING_ENABLED=false`, `VOBIZ_MEDIA_SIMULATION=false`, and `AI_SPENDING_KILL_SWITCH=true`.

CRM binds `127.0.0.1:5000`, voice edge binds `127.0.0.1:8787`; do not open either port in the firewall. Install and enable the prepared CRM/voice services, `vaiket-turn-spool.timer`, and monitor timer only after review. The units restart failed services; validate state-directory ownership and journald limits on a disposable Ubuntu host first. The current monitoring unit writes checks to journald but has no external alert destination.

### Environment and secret inventory

Keep the example templates as name-only references and create separate root-owned `0600` runtime files for CRM, voice edge, tunnel, monitor, and backup jobs. Never copy a developer `.env.local` to the VPS.

| Scope | Variables | Notes |
| --- | --- | --- |
| Next build | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | These are the only public build-time settings. Use the production project URL and publishable key. |
| CRM server | `SUPABASE_SECRET_KEY`, `GROQ_API_KEY`, `SARVAM_API_KEY` | Server-only credentials. Keep Supabase's secret/service credential and provider keys out of `NEXT_PUBLIC_*`, browser bundles, and logs. |
| Voice edge | `VOBIZ_EDGE_PORT`, `VOBIZ_CRM_INTERNAL_ORIGIN`, `VOBIZ_MEDIA_SECRET`, `VOBIZ_EDGE_SECRET`, `VOBIZ_RECORDING_SPOOL_DIR`, `VOBIZ_TURN_SPOOL_DIR` | Bind edge locally; point CRM origin to `http://127.0.0.1:5000`; use unique high-entropy secrets shared only with the corresponding CRM routes. Persist both spool directories across releases. |
| Tigris recording store | `TIGRIS_ENDPOINT`, `TIGRIS_REGION`, `TIGRIS_BUCKET_NAME`, `TIGRIS_ACCESS_KEY_ID`, `TIGRIS_SECRET_ACCESS_KEY` | Use a production bucket and scoped credentials. `TIGRIS_BUCKET` is a legacy alias in the backend template; standardize on `TIGRIS_BUCKET_NAME` for this application. |
| Vobiz callbacks and manual call path | `VOBIZ_AUTH_ID`, `VOBIZ_AUTH_TOKEN`, `VOBIZ_FROM_NUMBER`, `VOBIZ_ANSWER_URL`, `VOBIZ_STATUS_CALLBACK_URL`, `VOBIZ_MEDIA_WS_URL`, `VOBIZ_CALLBACK_CONTEXT_SECRET` | Configure only after callback host and signatures are verified. Use `https://voice.vaiket.in/api/telephony/vobiz/answer`, `https://voice.vaiket.in/api/telephony/vobiz/events`, and `wss://voice.vaiket.in/ws`. Keep both `TELEPHONY_DIALING_ENABLED=false` and `DIALING_ENABLED=false` throughout deployment and acceptance. |
| Spend and simulation gates | `AI_SPENDING_ENABLED`, `AI_SPENDING_KILL_SWITCH`, `VOBIZ_MEDIA_SIMULATION` | Set `false`, `true`, and `false`, respectively, until separate staged acceptance. |
| Backup host only | `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `BACKUP_DIR`, `BACKUP_RECIPIENTS_FILE` | Put these only in the protected backup environment. Keep the `age` identity separate and offline. Do not put backup credentials in the CRM or voice service environment. |

`VOBIZ_GROQ_STT_TIMEOUT_MS`, `VOBIZ_GROQ_LLM_TIMEOUT_MS`, the VAD thresholds, session caps, and spool byte caps are tuning controls documented in `.env.example`; keep the checked-in defaults unless staging measurements justify a reviewed change. `MONITOR_PUBLIC_ENDPOINTS` and `MONITOR_DISK_PATH` are optional monitor inputs. `SUPABASE_URL`/`SUPABASE_PUBLISHABLE_KEY` and `TIGRIS_BUCKET` are template compatibility aliases; do not set conflicting values. Signup control is a Supabase Auth project setting, not an application environment variable.

### 4. Cloudflare Named Tunnel, domains, and Vobiz

Keep one persistent Named Tunnel, with the repository ingress template’s default-404 rule:

- `command.vaiket.in` → `http://127.0.0.1:5000`
- `voice.vaiket.in` → `http://127.0.0.1:8787`

After approved Cloudflare account access, install the tunnel UUID and credentials under `/etc/cloudflared`, validate the config, then create routes:

```bash
cloudflared tunnel ingress validate --config /etc/cloudflared/vaiket.yml
cloudflared tunnel route dns <named-tunnel> command.vaiket.in
cloudflared tunnel route dns <named-tunnel> voice.vaiket.in
sudo systemctl enable --now vaiket-tunnel.service
```

Only after the route and certificates are verified, set Vobiz callbacks to:

- `https://voice.vaiket.in/api/telephony/vobiz/answer`
- `https://voice.vaiket.in/api/telephony/vobiz/events`
- `wss://voice.vaiket.in/ws`

Do not put an interactive Cloudflare Access challenge in front of Vobiz callbacks or WSS. Keep application signature and replay checks enabled. CRM UI access at `command.vaiket.in` must use the approved identity control. Validate HTTPS and signed WSS from outside the host; localhost checks do not prove public TLS/WSS.

### 5. Smoke tests, controlled calls, benchmarking, and rollback

Before any call, verify locally that CRM and edge health endpoints return success, the tunnel resolves both hostnames, and Vobiz signatures/replay behavior pass a non-call callback test. The approved release script performs a symlink swap, restarts CRM and voice, and checks `127.0.0.1:5000/api/health/ready` plus `127.0.0.1:8787/healthz`. No deployment downtime has been measured; reserve a two-minute window for service restart/readiness and budget separate time for database lock preflights.

Only after manual acceptance and separate call approval:

1. Confirm the destination is an organization-owned test number, caller ID and account are authorized, and any recording has explicit consent. Keep automatic and bulk dialing disabled.
2. Temporarily allow only the manually initiated test path through the CRM dialing control, then place one call from the CRM UI. Do not use a customer number or a batch/import queue.
3. Verify the signed answer/status callbacks, one call-history row, transcript policy, consented recording checksum, and that no second attempt was made. Measure actual STT, LLM first token, TTS first audio, first outbound frame, and interruption-clear p50/p95/p99 separately from synthetic data.
4. Immediately restore `TELEPHONY_DIALING_ENABLED=false` and `DIALING_ENABLED=false`, restart CRM to reload configuration, and verify the authenticated `/api/telephony/vobiz/status` response reports dialing disabled.

For Cloudflare-versus-direct WSS, use a staging hostname and source-IP-limited direct path, identical VPS/provider/region and paired synthetic streams; compare at least 50 samples, remove the direct route afterward, and do not modify production DNS for the benchmark. Roll DNS routes back only through the approved Cloudflare DNS change process; do not delete the Named Tunnel as a rollback shortcut.

The activation script automatically restores the prior symlink if readiness fails. Manual code rollback after an approved activation:

```bash
previous=$(readlink -f /opt/vaiket/previous)
test -d "$previous/.next"
candidate="/opt/vaiket/.rollback-$(date +%s)-$$"
ln -s "$previous" "$candidate"
mv -Tf "$candidate" /opt/vaiket/current
sudo systemctl restart vaiket-crm.service vaiket-voice.service
curl --fail --max-time 3 http://127.0.0.1:5000/api/health/ready
curl --fail --max-time 3 http://127.0.0.1:8787/healthz
```

For emergency calling disablement, edit `/etc/vaiket/crm.env` with `sudoedit` to set `TELEPHONY_DIALING_ENABLED=false` and `DIALING_ENABLED=false`, keep `AI_SPENDING_ENABLED=false` and `AI_SPENDING_KILL_SWITCH=true`, stop `vaiket-voice.service`, and restart CRM so call-start checks reload. Preserve spools and database state. Do not use a database restore as an automatic application rollback.

## Production acceptance checklist

- [ ] Rotate the historical Tigris credentials and confirm the old keys are revoked.
- [ ] Complete encrypted database and Tigris object backups; verify checksums and isolated restore counts/relationships.
- [ ] Refresh live schema inventory and migration ledger; test reviewed forward migrations against the restored copy.
- [ ] Disable public signup; verify controlled employee provisioning, admin/manager/agent boundaries, tenant isolation, and revocation.
- [ ] Complete network-enabled dependency audit; resolve all applicable high/critical findings.
- [ ] Add an English speech fixture and test English/Hindi/Hinglish, slow/fast speech, noise, pauses, incomplete turns, and repeated interruptions with labeled evidence.
- [ ] Deploy to an isolated VPS first; verify SSH, firewall, service permissions/restart, disk capacity, spool timer, TLS, tunnel, callbacks, and external alert delivery.
- [ ] Measure provider stage latencies and Sarvam reconnect cost; complete Cloudflare/direct WSS comparison.
- [ ] Run production smoke tests with dialing and automated messaging disabled.
- [ ] Obtain separate approval before live migrations, Auth settings, VPS activation, DNS routes, provider callbacks, or controlled calls.

**Recommended next milestone:** M08 staging acceptance on an isolated VPS and Supabase/Tigris restore target. Do not declare production GO until every checklist blocker is independently verified.
