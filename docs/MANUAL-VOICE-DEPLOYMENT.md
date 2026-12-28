# Manual Voice Engine release

**Historical voice-only guide.** The frozen CRM and Voice release uses [the consolidated checklist](consolidated-release-checklist-20261228.md) and [manual procedure](manual-consolidated-release-20261228.md). Its NO-GO gates take precedence over the older sequence below.

The existing Supabase project's release reconciliation and access correction
have been applied and verified. Remaining blockers before public traffic or calls:
disable Supabase public signup; review platform-owned future default grants;
revoke the historically exposed Tigris keys and install new scoped credentials;
complete recording-object recovery verification and export an independently
recoverable off-machine database backup. Auth/CRM recovery was tested locally.
This release keeps calls and AI spending disabled. Production startup rejects
enabled flags. External alert delivery and real provider/call behavior remain unverified.

## 1. Supabase, in execution order

Use the intended project's SQL Editor as `postgres`. First rehearse against an
isolated restore. Preserve all rows. Do not run a reset or blindly mark migrations.
Steps 1–3 below are already complete for the existing project; retain them as the
reconciliation procedure for a separately reviewed target.

1. Confirm baseline migrations through `202612250001_business_profile_actions.sql`
   match the restored schema. For a NEW empty project only, apply all files under
   `supabase/migrations` in filename order instead of the reconciliation bundle.
2. Execute `supabase/sql-editor/20261228_voice_release.sql` as ONE script. It is an
   atomic forward reconciliation of 202612270001–012 then 202612280001–002, with
   repeatable policy/table creation, restrictive retention FKs, service-only RPCs,
   callback receipts, AI budgets disabled, and unsafe grants revoked. Orphan/FK,
   baseline, RLS, or incompatible-definition errors roll back: stop and resolve
   drift without deleting records. Do not execute older migrations afterward.
3. Execute `supabase/sql-editor/20261228_verify_release.sql`. First five result
   sets must be empty. Inspect remaining policies for unknown broad-access
   policies and default grants for other creator roles. These require review
   before proceeding; the bundle replaces only repository-named policies.
4. Supabase Dashboard → Authentication → disable **Allow new users to sign up**.
   Set Site URL to your CRM URL; allow only its login redirects. Verify admin
   employee provisioning, two-agent isolation, and revoked-session denial on the
   isolated restore. SQL alone does not change the Auth signup setting.

The approved live reconciliation and access correction completed on 2026-12-28.
The later CDR recovery migration `202612280003_vobiz_cdr_reconciliation.sql`
is local release work and is not included in that completed reconciliation.
Review it against the current live schema and the isolated restore before any
separately approved application.
All 65 pre-existing Auth/CRM tables retained identical row counts and content
fingerprints. The new forward correction also removes PostgreSQL MAINTAIN
privileges and closes remaining cross-agent activity/review access. Do not
reapply older migration files over the reconciled schema.

Remaining operator actions: disable public signup in the Supabase Dashboard;
complete a real sign-in; review ownership of 11 historical conversations,
2 calls and 2 recordings hidden from the current agent by assignment policies.
No records were deleted or reassigned. The sole existing profile remains an
agent, with access to all 39 assigned leads and 32 businesses; no admin was
automatically created or promoted. Supabase-owned future default grants require
platform-owner access: see `supabase/sql-editor/20261228_platform_defaults_manual.sql`.
The fresh encrypted local recovery archive and DPAPI-wrapped key are in
`.runtime/release-recovery-20261228`; the DPAPI key requires the original Windows
user profile. Rewrap the archive using an independently held recovery key before
moving it off-machine. Recording-object backup/restore remains unverified.

Optional `psql` equivalent (configure PGHOST/PGPORT/PGUSER/PGDATABASE and protected
`.pgpass`; use the direct/session endpoint, SSL required):

```bash
export PGSSLMODE=require
psql -X -v ON_ERROR_STOP=1 -f supabase/sql-editor/20261228_voice_release.sql
psql -X -v ON_ERROR_STOP=1 -f supabase/sql-editor/20261228_verify_release.sql
```

## 2. Package locally, transfer manually

Run from the repository after the release commit:

```powershell
git push --set-upstream origin HEAD:refs/heads/codex/milestone-02-completion
git -c safe.directory=C:/Users/ASUS/Desktop/vaiket.in_internal_crm archive --format=tar.gz --output=voice-release.tar.gz HEAD
Get-FileHash voice-release.tar.gz -Algorithm SHA256
scp voice-release.tar.gz OPERATOR@VPS:/tmp/voice-release.tar.gz
```

## 3. VPS setup (Ubuntu 24.04, x86_64)

Run these commands yourself. Restrict SSH to your operator keys/IPs and keep
CRM port 5000 and Voice Engine port 8787 closed publicly. The independent SaaS
on port 3000 remains untouched. Cloudflare needs outbound TCP 7844 for this HTTP/2
configuration, plus DNS and HTTPS for providers. Do not enable a firewall until
your actual SSH port has been allowed.

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl xz-utils openssl postgresql-client
sudo groupadd --system -f vaiket
for u in crm voice tunnel; do
  id "vaiket-$u" >/dev/null 2>&1 || sudo useradd --system --gid vaiket --home-dir /nonexistent --shell /usr/sbin/nologin "vaiket-$u"
done
sudo groupadd --system -f vaiket-tunnel
sudo usermod -g vaiket-tunnel vaiket-tunnel
sudo install -d -m 0755 /opt/vaiket/releases
sudo install -d -m 0700 /etc/vaiket
sudo install -d -o vaiket-crm -g vaiket -m 0700 /var/lib/vaiket/crm
sudo install -d -o vaiket-voice -g vaiket -m 0750 /var/lib/vaiket/voice
cd /tmp
curl -fLO https://nodejs.org/dist/v24.13.0/node-v24.13.0-linux-x64.tar.xz
curl -fLO https://nodejs.org/dist/v24.13.0/SHASUMS256.txt
grep ' node-v24.13.0-linux-x64.tar.xz$' SHASUMS256.txt | sha256sum -c -
sudo tar -xJf node-v24.13.0-linux-x64.tar.xz -C /opt/vaiket
sudo ln -s node-v24.13.0-linux-x64 /opt/vaiket/node-v24.13.0
sha256sum /tmp/voice-release.tar.gz # compare with local hash
mkdir -p /tmp/voice-release-source
tar -xzf /tmp/voice-release.tar.gz -C /tmp/voice-release-source
cd /tmp/voice-release-source
sudo sh -c 'cat infra/deploy/common.env.example infra/deploy/crm.env.example > /etc/vaiket/crm.env'
sudo sh -c 'cat infra/deploy/common.env.example infra/deploy/voice.env.example > /etc/vaiket/voice.env'
sudo chmod 0600 /etc/vaiket/*.env
sudoedit /etc/vaiket/crm.env /etc/vaiket/voice.env
```

Replace EVERY placeholder. Generate three independent values with `openssl rand
-hex 32`; copy each corresponding value identically into both files. Do not give
the edge Supabase, Groq, Sarvam, or storage credentials. Public Supabase values
must match the build. Set an active agent's UUID as `VOBIZ_DEFAULT_AGENT_ID` in
crm.env only if inbound calls are intended. Retain all disabled flags initially.

Build with ONLY public settings, never source crm.env into the build shell:
`npm run build` refuses `.env.local` and other local Next environment files.

```bash
export NEXT_PUBLIC_SUPABASE_URL='https://PROJECT.supabase.co'
export NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY='YOUR_PUBLIC_PUBLISHABLE_KEY'
RELEASE="voice-$(date -u +%Y%m%d%H%M%S)"
sudo --preserve-env=NEXT_PUBLIC_SUPABASE_URL,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY bash infra/deploy/prepare-release.sh "$RELEASE" /tmp/voice-release.tar.gz
sudo cp infra/systemd/vaiket-{crm,voice,turn-spool}.service /etc/systemd/system/
sudo cp infra/systemd/vaiket-turn-spool.timer /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/vaiket-{crm,voice,turn-spool}.service /etc/systemd/system/vaiket-turn-spool.timer
sudo systemctl daemon-reload
readlink -f /opt/vaiket/current # must identify the prior healthy CRM/Voice release
sudo bash infra/deploy/activate-release.sh "$RELEASE"
sudo systemctl enable vaiket-crm vaiket-voice
sudo systemctl enable --now vaiket-turn-spool.timer
curl --fail http://127.0.0.1:5000/api/health/ready
curl --fail http://127.0.0.1:8787/healthz
```

Startup commands are encoded in the units: CRM runs the production validator then
`node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 5000`; CRM validation
uses `--disabled`; edge validates with
`node scripts/check-production-env.mjs --edge --disabled`, then runs
`node --import tsx backend/vobiz-edge/server.ts`. Use the pinned absolute Node
path in the units. Keep dev dependencies installed because edge uses `tsx`.

## 4. Cloudflare Tunnel — manual activation

Install through [Cloudflare's signed APT repository](https://pkg.cloudflare.com/index.html).
The symlink matches the systemd unit's binary path. Run login/create as your
operator, then install only this tunnel's JSON:

```bash
sudo install -d -m 0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update
sudo apt-get install -y cloudflared
sudo ln -s /usr/bin/cloudflared /usr/local/bin/cloudflared
cloudflared --version
cloudflared tunnel login
cloudflared tunnel create vaiket-voice
TUNNEL_UUID='REPLACE_WITH_RETURNED_UUID'
sudo install -d -m 0750 -o root -g vaiket-tunnel /etc/cloudflared
sudo install -m 0640 -o root -g vaiket-tunnel "$HOME/.cloudflared/$TUNNEL_UUID.json" "/etc/cloudflared/$TUNNEL_UUID.json"
sed "s/<TUNNEL_UUID>/$TUNNEL_UUID/g" infra/cloudflared/vaiket-named-tunnel.example.yml | sudo tee /etc/cloudflared/vaiket.yml >/dev/null
sudo chown root:vaiket-tunnel /etc/cloudflared/vaiket.yml
sudo chmod 0640 /etc/cloudflared/vaiket.yml
sudo -u vaiket-tunnel cloudflared tunnel --config /etc/cloudflared/vaiket.yml ingress validate
cloudflared tunnel route dns "$TUNNEL_UUID" voice.vaiket.in
cloudflared tunnel route dns "$TUNNEL_UUID" command.vaiket.in
sudo cp infra/systemd/vaiket-tunnel.service /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/vaiket-tunnel.service
sudo systemctl daemon-reload
sudo systemctl enable --now vaiket-tunnel
curl --fail https://voice.vaiket.in/healthz
curl -i https://voice.vaiket.in/ # expect 404
curl -i https://voice.vaiket.in/api/telephony/vobiz/answer # expect 401/403
sudo journalctl -u vaiket-crm -u vaiket-voice -u vaiket-tunnel -n 50 --no-pager
```

The DNS route commands above change DNS when YOU run them. The named template
routes `command.vaiket.in` → `127.0.0.1:5000` and `voice.vaiket.in` →
`127.0.0.1:8787`, with default 404. It does not route the independent SaaS.
Enable WebSockets; bypass caching and interactive Access
or bot challenges for voice callbacks and `/ws`. Keep signature checks enabled.
Do not use debug logging, which can expose signed URLs.
See [Cloudflare configuration](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/)
and [DNS routing](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/).

Set Vobiz answer/status callbacks to the exact URLs in common.env.example.
Media uses `wss://voice.vaiket.in/ws`. Unsigned WSS must fail; successful upgrade
requires an application-issued signed session and is checked during acceptance.

## 5. Disabled startup acceptance

Keep `TELEPHONY_DIALING_ENABLED=false`, `DIALING_ENABLED=false`,
`AI_SPENDING_ENABLED=false`, `AI_SPENDING_KILL_SWITCH=true`, and
`public.ai_budget_policy.enabled=false`. Verify login, assigned leads, local
readiness, and recordings playback after installing rotated storage credentials.
Do not place a test call or invoke AI providers in this release preparation.
The systemd preflight and `npm start` reject enabled dialing/spending flags.

Emergency stop: stop vaiket-voice, restore disabled flags in crm.env, restart
vaiket-crm. Code rollback: use the previous release path with an atomic symlink
swap and restart both services. Preserve both `/var/lib/vaiket` spool directories;
database rollback needs a forward correction or isolated restore/cutover.
