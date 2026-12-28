# Disabled release commands

**Historical procedure.** For the frozen consolidated release, use [the current checklist](consolidated-release-checklist-20261228.md) and [manual procedure](manual-consolidated-release-20261228.md). Their NO-GO gates take precedence over the commands below.

These commands manage only Vaiket CRM on `127.0.0.1:5000` and Voice Engine on `127.0.0.1:8787`. The independent Vaiket SaaS remains on port 3000; do not restart or replace it. Activation requires a prior `/opt/vaiket/current` CRM/Voice release for temporary rollback protection.

The earlier database reconciliation is already applied. Do not rerun those migrations for
the existing project. GitHub branch tip was checked read-only; the local release
descends from it. Use a normal push; do not force-push or merge to another branch.
The later CDR recovery migration is not part of that completed reconciliation;
it requires its own reviewed, approved application within the consolidated release.

On Windows, from this repository:

```powershell
git push --set-upstream origin HEAD:refs/heads/codex/milestone-02-completion
git archive --format=tar.gz --output=voice-release.tar.gz HEAD
Get-FileHash voice-release.tar.gz -Algorithm SHA256
ssh OPERATOR@VPS 'install -d -m 0700 ~/vaiket-env'
scp voice-release.tar.gz OPERATOR@VPS:/tmp/voice-release.tar.gz
scp .runtime/production-env-20261228/crm.env .runtime/production-env-20261228/voice.env .runtime/production-env-20261228/build.env OPERATOR@VPS:~/vaiket-env/
```

Replace OPERATOR/VPS with your account and host. The three private files are
already prepared locally, excluded from Git, and access restricted. Both runtime
files passed disabled-release validation. Voice secrets are newly generated and
match between CRM and edge. The build file has only the two public Supabase
values. Storage key ID/secret are intentionally empty: supply newly rotated keys.

On the VPS, first complete the Node 24.13.0, account, directory and firewall setup
in [the deployment guide](MANUAL-VOICE-DEPLOYMENT.md). Then run:

```bash
set -euo pipefail
chmod 0600 "$HOME"/vaiket-env/*.env
sudo install -d -m 0700 /etc/vaiket
for part in crm voice build; do
  sudo install -o root -g root -m 0600 "$HOME/vaiket-env/$part.env" "/etc/vaiket/$part.env"
done
sudoedit /etc/vaiket/crm.env # install the newly rotated Tigris key ID/secret
sha256sum /tmp/voice-release.tar.gz # must match the Windows SHA256 above
mkdir -p /tmp/voice-release-source
tar -xzf /tmp/voice-release.tar.gz -C /tmp/voice-release-source
cd /tmp/voice-release-source
sudo bash -c 'set -a; . /etc/vaiket/build.env; set +a; exec bash /tmp/voice-release-source/infra/deploy/prepare-release.sh voice-20261228-disabled /tmp/voice-release.tar.gz'
sudo install -m 0644 infra/systemd/vaiket-{crm,voice,turn-spool}.service /etc/systemd/system/
sudo install -m 0644 infra/systemd/vaiket-turn-spool.timer /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/vaiket-{crm,voice,turn-spool}.service /etc/systemd/system/vaiket-turn-spool.timer
sudo systemctl daemon-reload
sudo bash infra/deploy/activate-release.sh voice-20261228-disabled
sudo systemctl enable vaiket-crm vaiket-voice
sudo systemctl enable --now vaiket-turn-spool.timer
curl --fail http://127.0.0.1:5000/api/health/ready
curl --fail http://127.0.0.1:8787/healthz
sudo journalctl -u vaiket-crm -u vaiket-voice -n 40 --no-pager
```

The release name must be unused; the prepare script refuses an existing release.
Startup validates both environments with `--disabled`, binds only loopback, and
does not activate Cloudflare. Keep all four dialing/spending flags as shipped.

Actions requiring your access:

- Supabase Dashboard: disable public signup. The DB connection cannot change Auth configuration.
- Supabase platform owner/support: review/apply [future default grants](../supabase/sql-editor/20261228_platform_defaults_manual.sql). Current role cannot alter defaults owned by supabase_admin. Defaults for the current postgres creator are already restricted; current tables have no unsafe effective grants.
- Sign in and review historical ownership: 11 conversations, 2 calls and 2 recordings are preserved but hidden from the agent by assignment rules. All 39 assigned leads and 32 businesses remain accessible; no staff role was changed.
- Tigris: rotate/revoke historical keys, fill the new values into crm.env, and verify recording-object recovery.
- Recovery storage: export an independently keyed, off-machine backup. The local restored/verified encrypted snapshot is under `.runtime/release-recovery-20261228`; its current key protection requires the original Windows user profile.
- Run the push/transfer/VPS commands above and configure Cloudflare/DNS yourself using the prepared guide. No provider calls or spending acceptance were performed.
