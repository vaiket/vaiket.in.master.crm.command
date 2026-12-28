# M08 — Manual production release checklist

**Target:** `command.vaiket.in`

**Voice callbacks and WSS:** `voice.vaiket.in`

**Production ports:** CRM `127.0.0.1:5000`; Voice Engine `127.0.0.1:8787`. The independent Vaiket SaaS retains port 3000 and is outside this release.

**Release state:** **NO-GO pending listed blockers and independent approvals**

**Dialing and AI spend:** remain disabled until explicitly accepted

This checklist consolidates the repository's M03–M07 deployment, migration, backup, tunnel, service, and rollback instructions in execution order. M08 did not perform any production operation. Never skip a stop condition to keep this sequence moving.

## 0. Confirm release authority and freeze unsafe paths

1. Obtain an approved maintenance window and confirm the authorized operator, Supabase project, VPS, Cloudflare account, Vobiz account, backup destination, and recovery contact.
2. Keep `TELEPHONY_DIALING_ENABLED=false`, `DIALING_ENABLED=false`, `VOBIZ_MEDIA_SIMULATION=false`, `AI_SPENDING_ENABLED=false`, and `AI_SPENDING_KILL_SWITCH=true`.
3. Disable bulk/automatic dialing and automated customer messaging in the approved control plane. Do not use test/customer numbers for preflight.
4. Confirm this exact reviewed source revision, lockfile, Node runtime, and release archive are the ones intended for deployment. M08 created a local commit only; pushing and production deployment remain separate gates.

**Stop if:** destination/release identity is uncertain, any automated call/message path is enabled, or any secret has appeared in command output, logs, or the release archive.

## 1. Rotate historical Tigris credentials

Both `TIGRIS_ACCESS_KEY_ID` and `TIGRIS_SECRET_ACCESS_KEY` were non-empty in historical `backend/.env.example` at commit `c4b17a6`. Their validity cannot be established from this repository. Treat them as exposed:

1. In the Tigris owner console, create a new scoped production key pair for the intended bucket.
2. Store new values only in the protected runtime secret store; do not put them in Git, tickets, shell history, build arguments, or reports.
3. Test the new key against an approved isolated bucket using a synthetic object and verify read/write/delete scopes match policy.
4. Revoke the historical key pair and verify revocation. Record only key identifiers/rotation time in the secure operations log, never key values.
5. Keep the new key pair out of this release's public build environment.

**Stop if:** the owner cannot confirm and revoke the historical credentials, or the isolated permission check fails.

## 2. Take encrypted backups and prove isolated restoration

1. Configure a least-privilege PostgreSQL backup identity and approved retention destination. Protect `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `BACKUP_DIR`, and `BACKUP_RECIPIENTS_FILE` in a root-readable mode-`0600` backup environment. Keep the `age` private identity offline.
2. Run `infra/backup/backup-postgres.sh`; verify the archive SHA-256 sidecar independently. The script pipes `pg_dump` through `age` and does not write a plaintext dump.
3. Use a read-only Tigris source credential and a separate encrypted `rclone crypt` destination. Copy with `rclone copy` only; never use `sync` or `purge` against the source.
4. Save an object inventory including keys, sizes, version identifiers (when available), and checksums. Restore sampled objects into an isolated bucket and compare SHA-256 against `recordings.checksum_sha256`.
5. Run `infra/backup/restore-isolated.sh` against a loopback disposable PostgreSQL database. Compare before/after counts for Auth users, profiles, leads, business profiles, conversations, call history, and recordings; verify representative relationships and foreign-key integrity.
6. Record elapsed dump, restore, and object-copy/restore durations and the most recent verified backup timestamp. These are the measured recovery evidence for this release window.

**Stop if:** encrypted backup, checksum, relationship, or object verification fails. Do not proceed with live schema changes.

## 3. Reconcile the live schema read-only, then rehearse forward changes

1. Capture fresh live schema metadata: schemas, tables/columns, RPC signatures, grants, RLS enablement and policies, triggers, indexes, constraints, and migration ledger.
2. Compare actual definitions with all repository migrations. Reconstruct ledger entries only when live definitions prove that migration was applied; do not mark versions based on file names or timestamps.
3. Review known M04 drift, including the missing ledger and RPCs used by callbacks, employee access, and AI budgets. Confirm current row counts before any DDL.
4. Restore the verified backup into an isolated Supabase-compatible target and test the exact reviewed reconciliation plan there.
5. Check for orphaned references before restrictive constraints. If any preflight finds a conflict, stop and prepare a non-destructive compatibility change; do not delete rows to satisfy a constraint.
6. After separate live-migration approval only, execute the reviewed order:
   - Reconcile missing prerequisites from `202612270001_milestone01_security_calls.sql` and `202612270004_milestone01_access_queue.sql` only where live inspection proves they are missing.
   - Apply/verify `202612270010_production_security.sql`.
   - Apply/verify `202612270011_ai_budget.sql` with AI spending disabled.
   - Apply/verify `202612270012_recording_delivery.sql` after validating current recording rows, object keys, and retention.
   - Review `202612280003_vobiz_cdr_reconciliation.sql` against the reconciled live schema and apply it only in the same approved release window after its isolated SQL regression and backup gate pass.
7. Recheck schema, policies, grants, row counts, relationships, and migration ledger after every migration.

No migration may reset, truncate, delete, or overwrite existing CRM data. Database rollback is a separately approved restore/cutover or forward correction, never an automatic code rollback.

## 4. Harden Supabase Auth and verify access boundaries

1. Disable public signup in the correct Supabase Auth project. Set Site URL to `https://command.vaiket.in` and allow only reviewed redirect URLs.
2. Verify employee creation is admin-controlled; no signup trigger grants staff access automatically.
3. In the isolated restore target, test separate admin, manager, and two agent accounts. Check cross-agent isolation for leads, conversations, recordings, business profiles, and AI settings.
4. Attempt direct unauthorized API access, role escalation, and access with revoked sessions. Verify each request is denied and session revocation invalidates existing sessions.
5. Apply the Auth project setting only after explicit approval. Do not create/revoke live staff identities during tests without separate approval.

## 5. Prepare the VPS and secrets

1. Provision the approved Ubuntu 24.04 VPS. Restrict SSH to named operators and SSH keys; disable password SSH and root login. Apply host updates and enable a host firewall with only approved SSH and outbound tunnel traffic. Do not expose CRM port 5000 or Voice Engine port 8787 publicly; leave the independent SaaS on port 3000 unchanged.
2. Confirm disk capacity and ownership for releases, `/var/lib/vaiket/crm/turn-spool`, `/var/lib/vaiket/voice/spool`, and backup staging. Set retention/alert thresholds before moving recordings.
3. Install Node.js **24.13.0** at `/opt/vaiket/node-v24.13.0`. Verify `node --version` and native WebSocket support.
4. Install the restricted service accounts `vaiket-crm`, `vaiket-voice`, `vaiket-tunnel`, and `vaiket-monitor`.
5. Create root-owned mode-`0600` environment files under `/etc/vaiket`; never copy developer `.env.local` files. Separate CRM, voice, tunnel, monitor, and backup credentials.
6. Public build settings only: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
7. Server-only CRM settings: `SUPABASE_SECRET_KEY`, `GROQ_API_KEY`, `SARVAM_API_KEY`.
8. Voice settings: `VOBIZ_AUTH_ID`, `VOBIZ_AUTH_TOKEN`, `VOBIZ_FROM_NUMBER`, `VOBIZ_MEDIA_SECRET`, `VOBIZ_EDGE_SECRET`, `VOBIZ_CALLBACK_CONTEXT_SECRET`, `VOBIZ_CRM_INTERNAL_ORIGIN=http://127.0.0.1:5000`, `VOBIZ_EDGE_PORT=8787`, `VOBIZ_RECORDING_SPOOL_DIR=/var/lib/vaiket/voice/spool`, `VOBIZ_TURN_SPOOL_DIR=/var/lib/vaiket/crm/turn-spool`, `TIGRIS_ENDPOINT`, `TIGRIS_REGION`, `TIGRIS_BUCKET_NAME`, and the rotated Tigris key pair.
9. Keep dialing, media simulation, and AI spend flags as stated in step 0. Keep secrets server-side. Set callback values only after the named tunnel and TLS routes are ready.
10. Validate required environment names with `scripts/check-production-env.mjs`. Confirm no temporary tunnel URL, localhost public callback, developer URL, or secret appears in the source archive or public build.

## 6. Install and validate systemd units and release

1. Build a reviewed source archive from the verified commit. It must exclude local environment files and developer credentials.
2. On the VPS, run `infra/deploy/prepare-release.sh <version> <source.tar.gz>`. It requires Node 24.13.0, runs `npm ci`, tests, TypeScript, lint, and the optimized build without switching the active release.
3. Install the reviewed units from `infra/systemd/` and validate them with `systemd-analyze verify`: CRM, voice, tunnel, turn-spool service/timer, and monitor service/timer.
4. Confirm service users, state directory ownership, persistent spool paths, journald retention, and restart policy. No unit may have permission to write outside its state or release needs.
5. After the separate deployment approval, enable CRM, voice, `vaiket-turn-spool.timer`, and `vaiket-monitor.timer`. Do not enable the tunnel until its approved routes exist.
6. Run `infra/deploy/activate-release.sh <version>` only when `/opt/vaiket/current` points to a prior healthy Vaiket CRM/Voice release. It keeps a temporary rollback symlink during activation, restarts only `vaiket-crm.service` and `vaiket-voice.service`, checks local readiness, and restores the prior release if readiness fails or the script exits early. It does not restart the independent SaaS.
7. Confirm `http://127.0.0.1:5000/api/health/ready` and `http://127.0.0.1:8787/healthz` return success locally. Keep outbound dialing disabled.

The monitor currently writes check results to journald; external alert delivery has not been configured or verified. Do not treat local readiness as monitoring acceptance.

## 7. Configure the Cloudflare Named Tunnel, TLS, and callbacks

1. In the approved Cloudflare account, create or select one persistent Named Tunnel and store its UUID credential JSON under `/etc/cloudflared` with root ownership and restrictive permissions.
2. Install `infra/cloudflared/vaiket-named-tunnel.example.yml` as `/etc/cloudflared/vaiket.yml`, replacing only the tunnel UUID/path. Preserve its default 404 ingress.
3. Confirm ingress exactly maps:
   - `command.vaiket.in` → `http://127.0.0.1:5000`
   - `voice.vaiket.in` → `http://127.0.0.1:8787`
4. Validate using `cloudflared tunnel ingress validate --config /etc/cloudflared/vaiket.yml`.
5. Only after explicit DNS approval, create the two named-tunnel DNS routes for `command.vaiket.in` and `voice.vaiket.in`. Do not expose origin ports.
6. Enable `vaiket-tunnel.service` and verify external TLS for both domains. Do not put an interactive Cloudflare Access challenge in front of voice callbacks or WSS; protect the CRM UI with approved identity controls.
7. Configure Vobiz callbacks only after TLS is verified:
   - Answer: `https://voice.vaiket.in/api/telephony/vobiz/answer`
   - Events: `https://voice.vaiket.in/api/telephony/vobiz/events`
   - Media: `wss://voice.vaiket.in/ws`
8. Keep provider signature verification, replay protection, and edge-to-CRM secret authentication enabled. Never publish temporary Quick Tunnel URLs.

## 8. No-call smoke tests and observability

1. Test local health/readiness and external HTTPS/WSS connectivity.
2. Send only approved signed synthetic callbacks. Confirm invalid signatures and changed nonce/body replays are rejected; exact provider retries remain idempotent.
3. Verify no sensitive transcript, audio, phone number, or secret appears in application logs, journald, metrics, or error responses.
4. Check service restart behavior, spool timer delivery, pending-job counts, disk thresholds, process resource readings, and failed-session alerts.
5. Configure and validate an approved external alert receiver with synthetic alert events. This is still an M07 blocker until independently observed.
6. Complete an online dependency advisory scan and resolve applicable high/critical advisories. The latest local `npm audit --audit-level=high` attempt failed because the npm advisory endpoint returned an error; no clean audit is claimed.
7. Add English speech fixtures and complete English/Hindi/Hinglish acceptance covering natural pauses, slow/fast speech, noise, incomplete sentences, and repeated interruptions. Current endpoint evidence is Hindi/Hinglish only.
8. Measure real provider STT, LLM first token, TTS first audio, dispatch, interruption, and Sarvam connection cost in staging. Compare Cloudflare WSS and a source-restricted direct staging WSS route using paired synthetic samples; remove the direct route after measurement.

## 9. Controlled live call gate

Do not perform this step until manual no-call acceptance passes and separate approval authorizes one test call.

1. Verify the test destination is organization-owned, caller ID is authorized, recording consent is explicit, and Vobiz callback authentication is verified.
2. Keep automatic and bulk dialing disabled. Temporarily permit only the manually initiated, one-number test path.
3. Place one manually initiated call to the approved test number. Verify one call-history record, signed answer/status events, no duplicate call, transcript policy, and consented recording checksum/object availability.
4. Capture production measurements separately from synthetic M07 data.
5. Immediately restore `TELEPHONY_DIALING_ENABLED=false` and `DIALING_ENABLED=false`, restart CRM to reload configuration, and confirm authenticated telephony status reports dialing disabled.

## 10. Rollback and incident disablement

1. For failed code readiness, use the activation script's previous-release symlink rollback. Verify CRM and edge health after restart.
2. Preserve the database and both spool directories. Do not reset, truncate, delete, or restore over the live database as an automatic rollback.
3. For emergency calling disablement, set `TELEPHONY_DIALING_ENABLED=false` and `DIALING_ENABLED=false` in `/etc/vaiket/crm.env`; set `AI_SPENDING_ENABLED=false` and `AI_SPENDING_KILL_SWITCH=true`; stop `vaiket-voice.service`; restart CRM and verify dialing status is disabled.
4. Keep failed spool files for review. Do not purge spool or object data as cleanup.
5. Roll DNS routes back only through the approved Cloudflare change process. Do not delete the Named Tunnel as a shortcut.
6. Database rollback requires a separately approved isolated restore and cutover plan; migration corrections should normally be forward-only.

## Remaining production blockers

- Historical Tigris credential values may have been real; rotation and revocation are mandatory.
- Current live Supabase schema/ledger has not been freshly inspected and migrations 010–012 are not proven applied.
- Production backup and isolated restoration, including Tigris object integrity, have not been performed.
- Supabase public-signup state and role/tenant isolation have not been reverified live.
- npm advisory scan could not reach its endpoint; dependency status is unresolved.
- English endpoint behavior, live provider latency, and Cloudflare/direct WSS measurements are outstanding.
- External monitoring/alert delivery and live VPS resource/restart behavior are unverified.
- Production readiness remains **35/100, NO-GO**. Local tests do not change this score.
