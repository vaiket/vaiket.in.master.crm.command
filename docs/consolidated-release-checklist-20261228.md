# Consolidated local release checklist — 2026-12-28

**Source handoff update:** [The consolidated source release review](consolidated-source-release-20261228.md) records the later authentication integration, final regression results, and commit scope. The inventory and unchecked items below describe the earlier working-tree checkpoint. Operator deployment gates remain separate.

**Decision: NO-GO pending the remaining gates below.** The local deployment configuration now targets CRM on `127.0.0.1:5000`, Voice Engine on `127.0.0.1:8787`, `command.vaiket.in` for CRM, and `voice.vaiket.in` for Voice. The independent SaaS remains on port 3000. Both Vaiket services use `/opt/vaiket/current` under Node.js 24.13.0. No production service, database, domain, or existing SaaS process was changed.

## Checks executed on the current working tree

| Check | Actual result | Limit |
| --- | --- | --- |
| CDR SQL regression | **PASS in the preceding local preparation.** A new PostgreSQL 18 cluster at `127.0.0.1:55432` applied `tests/sql/bootstrap.sql`, all 29 migrations, `tests/sql/milestone01_security_calls.sql`, and `tests/sql/vobiz_cdr_reconciliation.sql`. The disposable database was dropped; the cluster was stopped and removed. | This proves the repository migration chain on an isolated local database, not compatibility with the live schema. The full `scripts/run-db-smoke.mjs full` runner was not used because it rewrites the already modified `lib/supabase/database.types.ts`. |
| `npm test` after port synchronization | **PASS.** Node 24.13.0, deployment configuration validation, media simulation, session limit, fake AI stream, mocked call start, 51 unit tests, and 3 API integration tests passed. | No live provider or production call was made. |
| `tsc --noEmit --incremental false` | **PASS.** | Current workspace source. |
| `npm run lint` | **PASS**, zero warnings. | Current workspace source. |
| `npm run build:clean-worktree` | **PASS** on the expanded 313-file worktree: 43 static pages under Node 24.13.0, with zero environment files and only `NODE_ENV` plus two placeholder public Supabase build variables passed as application environment. The temporary build copy was removed after verification. | It reused locally installed dependencies through a junction. Next warned about tracing the parent workspace root and an existing Supabase Edge Runtime `process.version` import. This is build evidence, not an immutable deployment artifact or validation of final public values. |
| Build environment inspection | **PASS.** The clean source had zero forbidden root environment files and zero Next trace references to `.env.local`. The build guard rejected the developer workspace's `.env.local` as expected. | The temporary build copy was removed after verification. |
| Local disabled-release environment preflight | **PASS** for both Git-ignored `crm.env` and `voice.env` after changing only their internal CRM origin to port 5000. | Credential values were neither displayed nor committed. |
| Git ignore check | **PASS.** `.env.local` and both local release environment files are excluded from Git. | Secrets remain in ignored local files, not the release source. |
| Linux activation mocks | **PASS.** Ubuntu ran ten cases: success, CRM/Voice health failure, startup failure, interruption, missing prior release, incomplete candidate, atomic switch failure, rollback restart failure, and rollback readiness failure. Failed switch markers were cleaned up; only CRM and Voice units were invoked; the SaaS sentinel remained unchanged in every case. | Mock `systemctl`/`curl` and a temporary release root; no real service or production host was tested. |
| Linux preparation mocks | **PASS.** Ubuntu ran six cases: success, forbidden `.env.local`, corrupt archive, wrong Node, missing public build value, and dependency install failure. Archive and environment preflight failures left no candidate; failed installation left an inactive candidate. The SaaS sentinel remained unchanged. | Dependency installation/build commands were mocked. |
| Draft artifact integrity | **PASS.** Ubuntu archived 313 current source files, verified SHA-256, matched the manifest and extracted bytes, included CDR/English files, and found no private environment filenames. | The source is uncommitted. This does not prove the final immutable archive, file contents are free of credentials, or Linux service-user permissions. |
| Runtime dependency completeness | **PASS.** Node 24.13.0 confirmed 26 production and 12 development top-level dependencies match `package-lock.json` and local installed packages; `next`, `ws`, `dotenv`, and `tsx` are present. `npm ls --depth=0` returned success with two extraneous optional platform packages. | A local installation is not a clean Linux `npm ci`; final release dependencies remain to be checked in the candidate. |
| Linux unit validation | **INCONCLUSIVE.** `systemd-analyze verify` found the referenced `/opt/vaiket/node-v24.13.0/bin/node` absent in disposable Ubuntu and reported Windows-mounted unit files as executable/world-writable. | Unit syntax and effective permissions must be verified after staging on a Linux filesystem with the pinned Node binary; no services were started. |
| Shell, diff, app test, TypeScript and lint rerun | **PASS.** Ubuntu `bash -n` accepted deploy and mock scripts; `git diff --check` found no whitespace errors. After the deployment changes, `npm test` passed media/session/AI/call-start, 51 unit and 3 API tests; `tsc --noEmit --incremental false` and `npm run lint` passed. | Git emitted LF-to-CRLF conversion warnings. |
| Dependency audit | **REPORTED, NOT INDEPENDENTLY VERIFIED IN THIS TURN.** The operator reports that both the local and deployed production dependency audits returned **zero vulnerabilities**. The earlier M09 report also recorded zero local advisories at its test time. | No current audit output, timestamps, lockfile revision, or deployed artifact identity was supplied for comparison. Record those before treating this as a verified release gate. |
| Git commit preparation | **PASS for file inventory and line endings.** `.gitattributes` sets LF for `.sh`, `.service`, and `.timer`; all 14 current Linux shell/systemd files checked have no CRLF or bare CR. `.gitignore` excludes `.env.local`, `.runtime/`, `.next/`, `node_modules/`, backups, and the supplied VPS archive. The selected source path check found only public `.env.example`, no private-key filename or generated build artifact. The exact 46-path commit list matches Git status; 18 untracked text files have no trailing whitespace. `git diff --check` and deployment configuration validation passed. | Private file contents were not read. A content-level review for accidental credentials, private keys, and customer data remains pending. |

## CDR migration review

`202612280003_vobiz_cdr_reconciliation.sql` adds `crm_finalize_vobiz_cdr`. It checks the provider call identity and bounded terminal fields, locks the associated rows, avoids closing an already terminal call twice, and records the recovery event and call lifecycle updates in one database transaction. Its SQL regression passed for an unknown call, a matching completed call, a duplicate CDR, and a late nonterminal callback. The three TypeScript CDR tests also passed within `npm test`. Live schema drift and an isolated restore of current production data remain unverified for this migration.

## Deployment configuration synchronized with the production layout

| Item | Implemented local configuration | Result |
| --- | --- | --- |
| CRM process | `package.json` start and `infra/systemd/vaiket-crm.service` bind `127.0.0.1:5000`. | Validated. |
| CRM public ingress | The named tunnel maps `command.vaiket.in` to `127.0.0.1:5000`. | Validated. |
| Voice-to-CRM origin | Template, local ignored CRM/Voice environment files, production validator, and production fallbacks use `http://127.0.0.1:5000`. | Both local environment preflights passed. |
| Activation and monitoring | Activation and local monitoring probe CRM on 5000 and Voice on 8787. | Configuration and nine Linux mocks passed; real unit startup remains pending. |
| Shared active release | Both systemd units use `/opt/vaiket/current`. Activation requires a prior release and holds a temporary rollback symlink until both checks pass. It restarts only CRM and Voice Engine units and reports rollback health failures. | Nine Linux mocks passed; no production activation performed. |
| Independent SaaS | Production files do not route CRM traffic to port 3000 or restart a SaaS service. Development defaults and the Windows calling helper retain their own ports. | Preserved. |
| Node.js and domains | Node 24.13.0, Voice 8787, `command.vaiket.in`, and `voice.vaiket.in` match the stated layout. | Validated. |

The active M08 checklist, manual voice guide, release commands, tunnel README, deployment guide, production security plan, and current architecture references now use port 5000 for production CRM. The M09 readiness report labels its earlier port 3000 observation as historical. `prepare-release.sh` rejects forbidden environment filenames before extraction, then runs `npm test`, TypeScript, lint, and a guarded build from the reviewed archive; it does not run the CDR SQL regression or dependency audit. The clean build script checks the current worktree without copying developer environment files. [The production comparison worksheet](production-comparison-readonly-20261228.md) and [manual consolidated release procedure](manual-consolidated-release-20261228.md) are prepared but have not been executed.

## Release freeze review of the original 38 Git changes

All 23 original tracked modifications and 15 original untracked paths were inventoried. The CDR route, helper, SQL migration and regression were retained; the three English WAV fixtures and their media tests were retained. Production CRM references now use 5000 while development and independent SaaS references to 3000 remain. The deployment scripts target only the two Vaiket services. The M09 report, `inspect-live-m09-readonly.mjs`, and `verify-clean-build-m09.mjs` are evidence-only files and are not runtime dependencies. The older clean-build script builds committed `HEAD`, so it does not cover the uncommitted CDR work and should not be used as final release proof. Review whether these historical utilities belong in the final source revision; none was removed during this freeze. Filename screening found no private environment files in the draft archive; content-level credential review remains a release gate.

## Remaining release gates

- [x] Align local CRM runtime, internal origin, ingress, health probes, and active release documentation with port 5000. Preserve independent SaaS port 3000.
- [x] Run the complete application tests, TypeScript, lint, and an isolated build with no developer environment files.
- [x] Rehearse preparation, activation, atomic switch failure, automatic rollback and failure reporting on Ubuntu with mock services; confirm no mock SaaS action.
- [x] Verify a draft archive hash, manifest, extracted bytes, required source paths and local top-level dependency completeness.
- [ ] Resolve the reported signed callback HTTP 401 and complete a controlled provider acceptance test. The existing callback hotfix report remains NO-GO.
- [ ] Reconcile the supplied VPS-only authentication redirect and CRM public-origin changes with local source and regression tests. The archive is preserved but has not been reviewed or integrated.
- [ ] Attach or record the local and deployed production zero-vulnerability audit evidence with timestamps and the corresponding lockfile/artifact identities. The operator's reported results are not independently verifiable from this worktree.
- [ ] Review current live migration drift against the CDR migration, verify a backup and isolated restore, and obtain separate approval before any live schema change.
- [ ] Complete content-level accidental-credential review, compare VPS-only changes read only, and obtain a single reviewed source revision including CDR and English fixtures. Create and verify an immutable archive from that revision; the draft worktree archive is local evidence only.
- [ ] Verify final Linux release permissions, clean candidate `npm ci`, systemd unit compatibility, and no-call readiness/monitoring on the intended architecture. The Ubuntu mock tests do not prove actual service startup or SaaS process behavior.
- [ ] Perform the one consolidated production release manually only after a recorded GO decision. Keep the prior `/opt/vaiket/current` CRM/Voice release available until health checks complete; preserve database rows and both spools. A live call requires its separate acceptance gate.

## Exact files intended for the consolidated commit

The earlier CDR reconciliation, deployment configuration, and English audio work was preserved. All 46 paths below are intended for the consolidated commit after the pending content review. The evidence-only M09 utilities remain included to preserve the recorded local work. The supplied VPS authentication archive is Git-ignored and excluded. No ignored environment file or generated build directory is included. No file was staged, reset, discarded, committed, pushed, or deployed.

**Modified tracked files (25):**

- `.gitignore`
- `app/api/telephony/vobiz/calls/route.ts`
- `app/api/telephony/vobiz/reconcile/route.ts`
- `backend/vobiz-edge/server.ts`
- `docs/MANUAL-VOICE-DEPLOYMENT.md`
- `docs/RELEASE-COMMANDS.md`
- `docs/production-deployment-m03.md`
- `docs/production-release-checklist-m08.md`
- `docs/production-security-milestone.md`
- `docs/voice-architecture-audit.md`
- `docs/voice-engine-m07-verification-report.md`
- `docs/voice-network-audit.md`
- `infra/cloudflared/README.md`
- `infra/cloudflared/vaiket-named-tunnel.example.yml`
- `infra/deploy/activate-release.sh`
- `infra/deploy/common.env.example`
- `infra/deploy/prepare-release.sh`
- `infra/systemd/vaiket-crm.service`
- `lib/supabase/database.types.ts`
- `package.json`
- `scripts/check-production-env.mjs`
- `scripts/monitor-local.mjs`
- `scripts/run-db-smoke.mjs`
- `scripts/test-vobiz-media.mjs`
- `tests/unit/production-env.test.ts`

**Untracked files (21):**

- `docs/consolidated-release-checklist-20261228.md`
- `docs/manual-consolidated-release-20261228.md`
- `docs/production-comparison-readonly-20261228.md`
- `docs/production-readiness-m09.md`
- `docs/vobiz-callback-hotfix-20261228.md`
- `lib/telephony/vobiz-reconciliation.ts`
- `scripts/build-clean-worktree.mjs`
- `scripts/check-clean-build-env.mjs`
- `scripts/inspect-live-m09-readonly.mjs`
- `scripts/validate-deployment-config.mjs`
- `scripts/verify-clean-build-m09.mjs`
- `supabase/migrations/202612280003_vobiz_cdr_reconciliation.sql`
- `test-audio/male-english-16khz.wav`
- `test-audio/male-english-fast-16khz.wav`
- `test-audio/male-english-slow-incomplete-16khz.wav`
- `tests/deployment/activate-release.mock.sh`
- `tests/deployment/artifact-integrity.mock.sh`
- `tests/deployment/prepare-release.mock.sh`
- `tests/deployment/runtime-dependencies.mjs`
- `tests/sql/vobiz_cdr_reconciliation.sql`
- `tests/unit/vobiz-reconciliation.test.ts`

**Changed Git-ignored local configuration:** `.runtime/production-env-20261228/crm.env` and `.runtime/production-env-20261228/voice.env` each had only `VOBIZ_CRM_INTERNAL_ORIGIN` changed from port 3000 to 5000. Their credentials and the developer `.env.local` were not changed. The temporary clean-build directory was removed after verification.
