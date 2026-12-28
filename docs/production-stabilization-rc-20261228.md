# Production stabilization release candidate — 2026-12-28

**Source handoff update:** [The consolidated source release review](consolidated-source-release-20261228.md) supersedes this candidate's authentication and CDR field-shape status. The results below remain a record of the earlier checkpoint.

**Disposition: locally verified, production NO-GO pending operator review and acceptance.** This is one working-tree candidate, not a committed or deployed revision. The production VPS, live database, systemd, Cloudflare and independent SaaS were not changed during this work. Migration `202612280004_manual_test_number_exception.sql` is already live and must not be applied again.

## Findings and fixes

| Finding | Change | Evidence and limit |
| --- | --- | --- |
| Calls could be admitted with AI spending disabled, missing provider configuration, disabled or exhausted budget, or only one AI reservation slot. One streamed reply holds Groq and Sarvam reservations concurrently. Local `.env.local` has spending disabled and the kill switch enabled; production values were not inspected. | `voiceAiReadiness` checks configuration, policy, current usage, request capacity and two concurrent reservations before manual admission and in the status response. The reservation RPC still enforces the final limit per turn. | Local unit regression passed. This prevents known silent-call configurations; only a live readiness response can confirm production policy state. |
| `ProviderError` became a generic 502 and edge logs only named the error. A normal barge-in could register as a failed greeting; streamed playback marked itself speaking before the first audio frame. | Added sanitized stage/provider/code diagnostics, Sarvam WebSocket error codes, and expected-interruption handling. Playback marks speaking at the first outbound frame. | Synthetic media, interruption and provider tests passed. The supplied production `AbortError`/`ProviderError` cannot be attributed to a specific live stage without new runtime diagnostics. |
| Conversation history lookup silently substituted an empty history on database error. Delayed transcript jobs could reopen a terminal conversation. | History load now fails visibly, and transcript persistence updates activity without changing conversation status. | Unit suite and isolated migration suite passed. |
| Recording delivery depended on a `vobiz.call_started` event even if the exact provider call and conversation were already recorded. The upload route and storage client accepted different bucket configuration names. | Exact attempt, event or inbound-session association can link a recording; mismatches stay pending. Upload stage diagnostics and both bucket names are supported. | Recording spool retry and association regressions passed. The two reported production pending files and live Tigris upload/playback are unverified. Preserve the spool. |
| CDR recovery overwrote a provider-confirmed failed outcome with `completed`. | Recovery now requires an explicit terminal provider status, passes it to a five-argument RPC, retains that status in `call_history`, closes the attempt and conversation, and remains idempotent. Unknown/active CDRs retain the slot. | Completed, failed, duplicate, late-callback and unresolved cases passed on disposable PostgreSQL. Live CDR field shape and schema compatibility remain unverified. |
| The CRM unit and `npm start` used `check-production-env.mjs --disabled` on every startup, so an approved AI spending or manual dialing configuration could not restart. | The CRM startup preflight now validates the enabled configuration without hardwiring disabled flags. The Voice Edge unit retains its disabled configuration. | Deployment configuration and production-environment regression tests cover both modes. The corrected CRM unit must be installed during the manual release. |

## Verification executed

- Node.js 24.13.0. `npm test`: media simulation (8 turns, 8 clear-audio events, 8 kHz stereo recording), one-session concurrency, fake Sarvam stream, mocked call start, **56/56 unit** and **3/3 API integration** tests passed.
- `node scripts/run-db-smoke.mjs full`: **30 migrations** plus permissions, eligibility, CDR, callbacks, concurrent admission and budget tests passed in a disposable localhost database. `run-db-smoke.mjs` and `run-db-smoke.mjs reconcile` passed separately. Each disposable database was dropped.
- `node scripts/test-backup-restore.mjs`: synthetic local dump and restore passed with matching counts and relationship fingerprint. No customer database was exported.
- Direct bounded provider test with synthetic fixtures: Groq models, Hindi/English/Hinglish STT, Groq streamed LLM, Sarvam 8 kHz μ-law HTTP streaming and WebSocket streaming **all passed**. No phone call was placed.
- TypeScript, ESLint, deployment configuration validation and clean production build passed. The final build copied 324 working-tree source files, no environment files, under Node 24.13.0. Next.js emitted a Supabase Edge Runtime `process.version` warning and a temporary-copy lockfile-root warning.
- Production dependency audit: `npm audit --omit=dev --audit-level=high` reported **0 vulnerabilities**. `git diff --check` found no whitespace errors.

## Release gates

1. Compare the current production schema and `crm_finalize_vobiz_cdr` status field contract with this candidate. Verify a managed backup or a minimal schema/function backup and its restore before any DDL. Apply **003 only** with separate approval; **do not reapply 004**. No production migration was run here. A disposable migration test also applied 003 *after* 004 and confirmed that all three eligibility/admission function bodies remained identical.
2. Review production AI spending flags, `ai_budget_policy`, available request/budget capacity and two-reservation concurrency. Keep the call limit at one. Do not bypass consent, DNC or admission rules.
3. Reconcile the supplied VPS source archive against local auth redirect changes in a separate authorized review. Those auth-related patches were not integrated in this candidate. Review the existing uncommitted documents and artifact contents before commit.
4. Install and verify the corrected CRM unit during the manual release. Confirm CRM `127.0.0.1:5000`, Voice `127.0.0.1:8787`, Node 24.13.0 and the independent SaaS on port 3000. Validate service account access, spool retention, real Tigris recording upload/playback, real transcript continuity and the two pending recording files.
5. Obtain operator approval for a single real call to the dedicated test number. Confirm a spoken greeting, Hindi/English/Hinglish response, barge-in, recording, transcript, final provider CDR outcome, free slot after termination, and unchanged eligibility for other customers. No paid telephone call was placed during this preparation.

## Production AI budget verification — commands for the operator only

These commands have **not** been run here. The first prints only nonsecret configuration fields and whether provider keys are present. The CRM unit reads `/etc/vaiket/crm.env`; the Voice Edge unit can retain its separate disabled flags. Run this in an authorized operator session:

```bash
sudo python3 - <<'PY'
from pathlib import Path
import math
values = {}
for line in Path('/etc/vaiket/crm.env').read_text().splitlines():
    if '=' in line and not line.lstrip().startswith('#'):
        key, value = line.split('=', 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
names = ('TELEPHONY_DIALING_ENABLED', 'DIALING_ENABLED', 'AI_SPENDING_ENABLED',
         'AI_SPENDING_KILL_SWITCH', 'AI_STT_RESERVE_USD', 'AI_GROQ_LLM_RESERVE_USD',
         'VOBIZ_AI_RETRY_ATTEMPTS', 'SARVAM_TTS_INR_PER_1000_CHARS', 'AI_USD_PER_INR',
         'VOBIZ_GROQ_STT_MODEL', 'GROQ_LLM_MODEL', 'SARVAM_TTS_MODEL', 'SARVAM_TTS_SPEAKER')
for name in names:
    print(f'{name}={values.get(name, "<unset>")}')
for name in ('GROQ_API_KEY', 'SARVAM_API_KEY'):
    print(f'{name}={"present" if values.get(name) else "missing"}')
model = values.get('SARVAM_TTS_MODEL', 'bulbul:v4-flash')
base_rate = 3 if model == 'bulbul:v3' else 2
rate = max(base_rate, float(values.get('SARVAM_TTS_INR_PER_1000_CHARS', base_rate)))
usd_per_inr = float(values.get('AI_USD_PER_INR', '0.014'))
retries = max(1, min(2, int(values.get('VOBIZ_AI_RETRY_ATTEMPTS', '1'))))
estimate = (float(values.get('AI_STT_RESERVE_USD', '0.5'))
            + float(values.get('AI_GROQ_LLM_RESERVE_USD', '0.1')) * retries
            + 2 * max(0.000001, 2500 * rate / 1000 * usd_per_inr) * 1.5)
if not math.isfinite(estimate) or estimate <= 0:
    raise SystemExit('Invalid AI reservation estimate')
print(f'minimum_preflight_estimate_usd={estimate:.6f}')
PY
```

Before an approved manual call, CRM must have `AI_SPENDING_ENABLED=true`, `AI_SPENDING_KILL_SWITCH=false`, both provider keys present, and `TELEPHONY_DIALING_ENABLED=true`; `DIALING_ENABLED` stays `false`. The STT/LLM reserve values and Sarvam pricing inputs determine the minimum estimate. The database policy must allow at least two concurrent reservations for both organization and actor, at least four additional daily requests each, and remaining monthly USD above the printed estimate. Keep the **call** concurrency limit at one. The live reservation RPC remains authoritative at turn time.

Use the operator's existing production PostgreSQL connection environment (`PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, protected `PGPASSFILE` or an equivalent `PGSERVICE`). This reads only policy and aggregate reservation usage; it does not export customer rows. Replace the actor placeholder with the staff UUID that will place the test call:

```bash
ACTOR_ID='REPLACE_WITH_APPROVED_STAFF_UUID'
psql -X -v ON_ERROR_STOP=1 -v actor_id="$ACTOR_ID" <<'SQL'
BEGIN TRANSACTION READ ONLY;
SHOW TimeZone;
SELECT to_regprocedure('public.crm_reserve_ai_budget(uuid,text,text,numeric,integer)') IS NOT NULL AS reserve_rpc_present,
       to_regprocedure('public.crm_settle_ai_budget(uuid,numeric,boolean)') IS NOT NULL AS settle_rpc_present;
WITH usage AS (
  SELECT count(*) AS month_rows,
         coalesce(sum(CASE WHEN state='active' THEN reserved_usd ELSE actual_usd END),0) AS org_spend_usd,
         coalesce(sum(CASE WHEN state='active' THEN reserved_usd ELSE actual_usd END)
           FILTER (WHERE actor_id=:'actor_id'::uuid),0) AS actor_spend_usd,
         count(*) FILTER (WHERE created_at >= date_trunc('day',now())) AS org_daily_requests,
         count(*) FILTER (WHERE actor_id=:'actor_id'::uuid AND created_at >= date_trunc('day',now())) AS actor_daily_requests,
         count(*) FILTER (WHERE state='active' AND expires_at > now()) AS org_active_reservations,
         count(*) FILTER (WHERE actor_id=:'actor_id'::uuid AND state='active' AND expires_at > now()) AS actor_active_reservations
  FROM public.ai_budget_reservations
  WHERE created_at >= date_trunc('month',now())
)
SELECT p.enabled, p.organization_monthly_usd, p.actor_monthly_usd,
       p.organization_daily_requests, p.actor_daily_requests,
       p.organization_concurrency, p.actor_concurrency,
       u.month_rows, u.org_spend_usd, u.actor_spend_usd,
       p.organization_monthly_usd-u.org_spend_usd AS org_remaining_usd,
       p.actor_monthly_usd-u.actor_spend_usd AS actor_remaining_usd,
       p.organization_daily_requests-u.org_daily_requests AS org_daily_remaining,
       p.actor_daily_requests-u.actor_daily_requests AS actor_daily_remaining,
       p.organization_concurrency-u.org_active_reservations AS org_free_reservations,
       p.actor_concurrency-u.actor_active_reservations AS actor_free_reservations
FROM public.ai_budget_policy p CROSS JOIN usage u WHERE p.id;
ROLLBACK;
SQL
```

If the policy row or either RPC is absent, the query fails, usage exceeds 1,000 monthly rows, the configured flags disagree, or any capacity test fails, stop before calling. The application preflight uses a snapshot; a concurrent reservation can still change availability.

## Migration 003 compatibility and rollback — commands for the operator only

The local migration now checks required columns, a unique event-key index and absence of either legacy four-argument or new five-argument CDR finalizer before creating the five-argument function. The operator should record the three function hashes below before and after the separately approved migration. They must remain identical, preserving migration 004's manual test-number exception. The query is read-only and has not been run against production:

```bash
psql -X -v ON_ERROR_STOP=1 <<'SQL'
BEGIN TRANSACTION READ ONLY;
SELECT to_regprocedure('public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer)') AS legacy_cdr,
       to_regprocedure('public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer,text)') AS new_cdr,
       to_regclass('public.call_events_event_key_unique') AS event_key_index;
SELECT p.proname, md5(p.prosrc) AS body_md5
FROM pg_proc p
WHERE p.oid IN ('public.crm_call_eligibility(text,timestamptz)'::regprocedure,
                'public.crm_manual_call_eligibility(text,timestamptz)'::regprocedure,
                'public.crm_admit_vobiz_call(uuid,uuid,text,uuid)'::regprocedure)
ORDER BY p.proname;
ROLLBACK;
SQL
```

Stop on a legacy/new CDR function, missing index, changed function hash, missing backup or schema drift. After an approved migration and code release, if code rollback is required, return CRM/Voice to the prior compatible release first. Only then, after confirming no reconciler uses the new RPC, the separately approved **schema** rollback is:

```sql
BEGIN;
DROP FUNCTION public.crm_finalize_vobiz_cdr(text,timestamptz,integer,integer,text) RESTRICT;
COMMIT;
```

This drop does not undo CDRs already reconciled. Preserve `call_history`, `call_attempts`, `call_events`, conversations, recordings and transcripts; any data correction requires a separately reviewed forward migration or verified restore. Migration 004 remains applied.

## Manual release and rollback

The detailed reviewed sequence and rollback guards are in [manual-consolidated-release-20261228.md](manual-consolidated-release-20261228.md). After a recorded GO decision and migration/backup gate, the operator can prepare and activate an immutable reviewed archive:

```bash
RELEASE='REPLACE_WITH_APPROVED_UNIQUE_VERSION'
ARCHIVE='/tmp/REPLACE_WITH_REVIEWED_SOURCE.tar.gz'
sha256sum "$ARCHIVE" # match the reviewed local hash
tar -xOf "$ARCHIVE" infra/deploy/prepare-release.sh > /tmp/vaiket-prepare-release.sh
sudo --preserve-env=NEXT_PUBLIC_SUPABASE_URL,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY \
  bash /tmp/vaiket-prepare-release.sh "$RELEASE" "$ARCHIVE"
sudo bash "/opt/vaiket/releases/$RELEASE/infra/deploy/activate-release.sh" "$RELEASE"
curl --fail --max-time 3 http://127.0.0.1:5000/api/health/ready
curl --fail --max-time 3 http://127.0.0.1:8787/healthz
```

`activate-release.sh` has a guarded automatic CRM/Voice code rollback on failed readiness. After a later accepted activation, the manual code rollback is:

```bash
PRIOR=$(readlink -f /opt/vaiket/previous)
case "$PRIOR" in /opt/vaiket/releases/*) ;; *) echo 'Invalid prior release' >&2; exit 1 ;; esac
ROLLBACK_LINK="/opt/vaiket/.manual-rollback-$$"
sudo ln -s "$PRIOR" "$ROLLBACK_LINK"
sudo mv -Tf "$ROLLBACK_LINK" /opt/vaiket/current
sudo systemctl restart vaiket-crm.service vaiket-voice.service
curl --fail --max-time 3 http://127.0.0.1:5000/api/health/ready
curl --fail --max-time 3 http://127.0.0.1:8787/healthz
```

Database rollback is a separate restore/forward-correction decision. Keep both recording and transcript spools intact. Confirm the independent SaaS baseline before and after any activation or rollback.

After reviewing the entire worktree inventory below, the operator can stage the selected files, inspect the staged diff, then commit and push from an approved branch:

```bash
git add -A
git diff --cached --check
git diff --cached --stat
git commit -m "Stabilize CRM voice calling release"
git push origin HEAD
```

`.env.local`, `.runtime`, `node_modules`, generated builds and the VPS archive are Git-ignored. `git add -A` must only follow the source and document review; it was not run during this preparation.

## Exact working-tree file inventory

The following 65 paths were modified or untracked before this report was added. This report is path 66. None was staged, committed, pushed or deployed here.

```text
 M .gitignore
 M app/api/telephony/vobiz/calls/route.ts
 M app/api/telephony/vobiz/media-turn/route.ts
 M app/api/telephony/vobiz/reconcile/route.ts
 M app/api/telephony/vobiz/recording/route.ts
 M app/api/telephony/vobiz/status/route.ts
 M app/customers/page.tsx
 M backend/vobiz-edge/server.ts
 M docs/MANUAL-VOICE-DEPLOYMENT.md
 M docs/RELEASE-COMMANDS.md
 M docs/production-deployment-m03.md
 M docs/production-release-checklist-m08.md
 M docs/production-security-milestone.md
 M docs/voice-architecture-audit.md
 M docs/voice-engine-m07-verification-report.md
 M docs/voice-network-audit.md
 M infra/cloudflared/README.md
 M infra/cloudflared/vaiket-named-tunnel.example.yml
 M infra/deploy/activate-release.sh
 M infra/deploy/common.env.example
 M infra/deploy/prepare-release.sh
 M infra/systemd/vaiket-crm.service
 M lib/ai/sarvam-live-tts.ts
 M lib/ai/voice-audio-stream.ts
 M lib/crm/customer360.ts
 M lib/supabase/database.types.ts
 M lib/telephony/voice-turn-spool.ts
 M package.json
 M scripts/check-production-env.mjs
 M scripts/monitor-local.mjs
 M scripts/run-db-smoke.mjs
 M scripts/test-vobiz-ai-stream.ts
 M scripts/test-vobiz-media.mjs
 M tests/unit/production-env.test.ts
?? docs/consolidated-release-checklist-20261228.md
?? docs/engineering-audit-20261228.md
?? docs/manual-consolidated-release-20261228.md
?? docs/manual-test-number-exception-20261228.md
?? docs/production-comparison-readonly-20261228.md
?? docs/production-readiness-m09.md
?? docs/vobiz-callback-hotfix-20261228.md
?? lib/ai/voice-diagnostics.ts
?? lib/ai/voice-readiness.ts
?? lib/telephony/recording-link.ts
?? lib/telephony/vobiz-reconciliation.ts
?? scripts/build-clean-worktree.mjs
?? scripts/check-clean-build-env.mjs
?? scripts/inspect-live-m09-readonly.mjs
?? scripts/validate-deployment-config.mjs
?? scripts/verify-clean-build-m09.mjs
?? scripts/verify-voice-providers-direct.mjs
?? supabase/migrations/202612280003_vobiz_cdr_reconciliation.sql
?? supabase/migrations/202612280004_manual_test_number_exception.sql
?? test-audio/male-english-16khz.wav
?? test-audio/male-english-fast-16khz.wav
?? test-audio/male-english-slow-incomplete-16khz.wav
?? tests/deployment/activate-release.mock.sh
?? tests/deployment/artifact-integrity.mock.sh
?? tests/deployment/prepare-release.mock.sh
?? tests/deployment/runtime-dependencies.mjs
?? tests/sql/manual_test_number_exception.sql
?? tests/sql/vobiz_cdr_reconciliation.sql
?? tests/unit/recording-link.test.ts
?? tests/unit/vobiz-reconciliation.test.ts
?? tests/unit/voice-readiness.test.ts
?? docs/production-stabilization-rc-20261228.md
```
