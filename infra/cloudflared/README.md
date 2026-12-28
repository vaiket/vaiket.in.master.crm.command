# Permanent Vobiz edge tunnel

## Start the current Windows calling environment

From the CRM workspace, run `./scripts/start-live-calling.ps1` in PowerShell.
The script downloads and verifies Cloudflare's signed Windows binary if needed,
starts a Quick Tunnel when no named tunnel is configured, writes its current
HTTPS/WSS URLs to `.env.local`, and starts Next.js on 127.0.0.1:3100 and the
media edge on 127.0.0.1:8787. It checks provider access, the database, signed
webhooks, WSS, and mocked call creation before enabling manual dialing. The
service PIDs and logs are saved in `.runtime/`; rerunning the script safely
restarts its own processes and refreshes temporary tunnel URLs. No call is
initiated by the script.

Use `./scripts/start-live-calling.ps1 -TunnelMode Named` after the one-time
named tunnel configuration below is complete. A Quick Tunnel URL changes when
the tunnel restarts.

The edge service listens only on 127.0.0.1:8787 and proxies only the signed
Vobiz answer/status webhook paths plus authenticated WSS /ws. Do not point the
tunnel at the CRM's Next.js port.

## One-time Cloudflare setup

Cloudflare login and DNS creation require the account owner to sign in. After
cloudflared is installed and authenticated on the host:

1. Run cloudflared tunnel create vaiket-vobiz-edge and keep the generated
   credentials JSON in %USERPROFILE%\.cloudflared.
2. Copy config.voice.vaiket.in.example.yml there as config.yml, replacing
   <TUNNEL_UUID> and <WINDOWS_USER> with the generated tunnel ID and the
   Windows account name.
3. Run cloudflared tunnel route dns vaiket-vobiz-edge voice.vaiket.in.
4. Start the service with
   cloudflared tunnel --config "%USERPROFILE%\.cloudflared\config.yml" run vaiket-vobiz-edge.

The Vobiz environment URLs should then be:

- VOBIZ_ANSWER_URL=https://voice.vaiket.in/api/telephony/vobiz/answer
- VOBIZ_STATUS_CALLBACK_URL=https://voice.vaiket.in/api/telephony/vobiz/events
- VOBIZ_MEDIA_WS_URL=wss://voice.vaiket.in/ws

Set VOBIZ_CRM_INTERNAL_ORIGIN to the local Next.js origin (normally
http://127.0.0.1:3100). Cloudflare routes the single hostname to the edge
service; the edge forwards only those webhook paths to the CRM internally.
The sample does not overwrite any existing tunnel or credentials.

For the production release, use `vaiket-named-tunnel.example.yml` instead:
`command.vaiket.in` routes to CRM at `127.0.0.1:5000` and `voice.vaiket.in`
routes to the Voice Engine at `127.0.0.1:8787`. Port 3000 belongs to the
independent SaaS and is not part of this release.
