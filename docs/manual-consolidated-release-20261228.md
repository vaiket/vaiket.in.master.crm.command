# Manual consolidated release procedure

**Decision now: NO-GO.** This is the operator procedure for a later approved window, not a record of execution. Use one reviewed source revision and one release name for CRM and Voice. Keep the independent SaaS on port 3000 unchanged.

## Before the window

1. Close every pending gate in [the consolidated checklist](consolidated-release-checklist-20261228.md), including the callback 401, current dependency review, live comparison, backup/restore and CDR migration compatibility. Obtain a recorded GO decision. Keep dialing and spending flags disabled.
2. Review and incorporate every VPS-only difference in [the read-only comparison worksheet](production-comparison-readonly-20261228.md). Record the existing SaaS process/unit identity and port 3000 health, the prior `/opt/vaiket/current` target, and the CRM/Voice unit and tunnel state. Do not replace the SaaS unit or release.
3. Rehearse `202612280003_vobiz_cdr_reconciliation.sql` against an isolated restore of the current production schema. Verify its prerequisites, service-role-only execute grant, current row counts, a database backup, recording-object recovery, and a tested restore path. Obtain separate approval for live DDL. Do not infer that a code symlink rollback reverses DDL.
4. After the frozen source has been reviewed and committed in a later authorized workflow, create a `git archive` of that exact revision, record the revision and SHA-256, and verify the archive manifest contains the CDR migration and English fixtures but no `.env*`, `.runtime`, or `node_modules`. The draft current-worktree archive used for local testing is not a release artifact.
5. Confirm `/opt/vaiket/node-v24.13.0/bin/node` is Node `v24.13.0`, both service accounts can read the candidate release, and the runtime `crm.env` and `voice.env` remain outside Git under `/etc/vaiket` with restricted ownership and permissions. Transfer the reviewed archive and public build values through the approved operator path. Do not put runtime secrets into the archive or build shell.

## Approved window: ordered manual actions

1. Record the artifact revision, SHA-256 and unique release name. Compare the transferred archive hash with the local recorded hash. Verify the current CRM and Voice health endpoints and the separate SaaS port 3000 baseline. Stop on any mismatch.
2. Apply the separately approved CDR migration only after backup and isolated restore evidence has been accepted. Verify the expected function signature and execute grant and preserve existing rows. If the live schema differs from the reviewed restore, stop; prepare a new reviewed forward correction. Database rollback is a separate data recovery decision.
3. Run `infra/deploy/prepare-release.sh VERSION source.tar.gz` as the operator with only the two approved `NEXT_PUBLIC_SUPABASE_*` build values. It checks the archive, Node version, dependency install, full app tests, TypeScript, lint and production build. This step creates an inactive `/opt/vaiket/releases/VERSION`; it does not switch services. Confirm the candidate has `.next`, `package.json`, locked dependencies including `tsx`, and readable files for both service users.
4. If unit templates need replacement, compare their full effective definitions and drop-ins first; install only the CRM and Voice units after review, verify them with `systemd-analyze verify`, and reload systemd. Do not replace or restart the independent SaaS unit, tunnel or unrelated services. The two Vaiket units must use the same `/opt/vaiket/current`.
5. Run `infra/deploy/activate-release.sh VERSION` manually. It requires a prior release, atomically switches `/opt/vaiket/current`, restarts only `vaiket-crm.service` and `vaiket-voice.service`, and probes CRM `127.0.0.1:5000/api/health/ready` and Voice `127.0.0.1:8787/healthz`. If startup or readiness fails, its exit trap restores the prior symlink, restarts both Vaiket units, and reports whether prior readiness recovered. Treat any failed rollback restart/readiness as a manual recovery incident.
6. Verify the current symlink, both effective unit states, local and public CRM/Voice health, login/session behavior, recording access and monitoring. Confirm the independent SaaS process identity, port 3000 health and release path are unchanged. Keep disabled flags in place. Provider acceptance and any live call require their separate approved gate.

The operator's commands for steps 3, 5 and the local part of step 6, after all earlier gates are signed off, are:

```bash
RELEASE='REPLACE_WITH_APPROVED_UNIQUE_VERSION'
ARCHIVE='/tmp/REPLACE_WITH_REVIEWED_SOURCE.tar.gz'
sha256sum "$ARCHIVE" # compare exactly with the recorded local SHA-256
tar -xOf "$ARCHIVE" infra/deploy/prepare-release.sh > /tmp/vaiket-prepare-release.sh
sudo --preserve-env=NEXT_PUBLIC_SUPABASE_URL,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY \
  bash /tmp/vaiket-prepare-release.sh "$RELEASE" "$ARCHIVE"
sudo bash "/opt/vaiket/releases/$RELEASE/infra/deploy/activate-release.sh" "$RELEASE"
readlink -f /opt/vaiket/current
systemctl is-active vaiket-crm.service vaiket-voice.service
curl --fail --max-time 3 http://127.0.0.1:5000/api/health/ready
curl --fail --max-time 3 http://127.0.0.1:8787/healthz
```

Stop if a command fails. The operator must verify the public origins, SaaS baseline, and service-user access separately; these commands alone do not establish a GO decision.

## If activation or verification fails

1. Stop release progression. Record the script exit status, current and previous symlink targets, CRM/Voice unit state and health, and SaaS baseline. Preserve logs, database rows and both spools.
2. If activation failed, inspect its automatic rollback result before intervening. A restored symlink alone is insufficient: prior CRM and Voice must pass readiness. If it reports manual recovery required, recover only the two Vaiket services using the saved prior release and the reviewed operator runbook.
3. If activation succeeded but a later release check fails, use the saved `/opt/vaiket/previous` release as the rollback candidate under a separately approved operator action; then restart only CRM and Voice and verify both health endpoints and the SaaS baseline. Do not roll back database schema by replaying old migrations. Escalate an incompatible schema to the database recovery plan.
4. Leave the failed candidate and evidence intact for review. Record a new GO decision before any retry.

For that later failure only, the manual code rollback commands are:

```bash
PRIOR=$(readlink -f /opt/vaiket/previous)
case "$PRIOR" in /opt/vaiket/releases/*) ;; *) echo 'Invalid prior release' >&2; exit 1 ;; esac
ROLLBACK_LINK="/opt/vaiket/.manual-rollback-$$"
sudo ln -s "$PRIOR" "$ROLLBACK_LINK"
sudo mv -Tf "$ROLLBACK_LINK" /opt/vaiket/current
sudo systemctl restart vaiket-crm.service vaiket-voice.service
readlink -f /opt/vaiket/current
curl --fail --max-time 3 http://127.0.0.1:5000/api/health/ready
curl --fail --max-time 3 http://127.0.0.1:8787/healthz
```

Repeat the recorded SaaS baseline check after rollback. If prior CRM or Voice readiness fails, stop and use the separately reviewed recovery plan.

No production commands in this procedure were executed during local preparation.
