# Ubuntu 24.04 deployment preparation

**Review state:** files are prepared only. No VPS service, DNS record, Cloudflare Tunnel, Supabase Auth setting, or live database object was changed. Dialing stays disabled.

## Release layout and order

Use `/opt/vaiket/releases/<version>` for immutable, versioned releases, `/opt/vaiket/current` for the active symlink, and `/opt/vaiket/previous` for the last healthy symlink. Install the exact Node.js 24.13.0 binary under `/opt/vaiket/node-v24.13.0`. `infra/deploy/prepare-release.sh` accepts a reviewed source archive, rejects local `.env` files, installs locked dependencies, and runs local tests, TypeScript, lint, and the Next build. It does not switch services. The public Supabase URL and publishable key must be present **at build time**; `npm run build` refuses developer-specific `.env.local` files. Build output and archive provenance must be retained with the version.

Create restricted non-root service accounts `vaiket-crm`, `vaiket-voice`, `vaiket-tunnel`, and `vaiket-monitor`, with only the read or state-directory access they require. Store CRM and voice process environment files in `/etc/vaiket` outside the release. The voice spool at `/var/lib/vaiket/voice/spool` must persist across releases and restarts, be writable only by the voice service, and be included in recovery monitoring. Do not remove or rotate pending `.rec` files before successful delivery. The CRM and voice services bind to `127.0.0.1:5000` and `127.0.0.1:8787` respectively. The independent SaaS retains port 3000 and is not managed by these services. Review unit ownership, directory permissions, and `systemd-analyze verify` on a disposable Ubuntu 24.04 host before installation.

`infra/systemd/vaiket-crm.service`, `vaiket-voice.service`, `vaiket-tunnel.service`, and `vaiket-monitor.*` provide separate supervised processes. The service files use systemd restart handling and journald. `journald-vaiket.example.conf` is a proposed **host-wide** journal cap and must be reviewed with the VPS operator. Connect monitor failures and service restart events to an owned alert destination before declaring monitoring complete.

After an approved backup and migration window, `infra/deploy/activate-release.sh` requires a prior `/opt/vaiket/current` release, retains a temporary rollback symlink while switching the active release, restarts only CRM and Voice Engine, checks local readiness, and restores the prior symlink if activation fails. It never restarts the independent SaaS or alters DNS or tunnel routes. Ten Ubuntu mock activation cases passed with a temporary root; real Linux services and the VPS remain untested. A rollback of application code cannot automatically reverse database migrations; use forward correction after a reviewed schema change.

## Named tunnel and domain plan

`infra/cloudflared/vaiket-named-tunnel.example.yml` maps `command.vaiket.in` to `http://127.0.0.1:5000`, `voice.vaiket.in` to `http://127.0.0.1:8787`, then returns HTTP 404 for all unmatched hosts. Create a named tunnel and its credentials under `/etc/cloudflared` only after deployment approval. Validate the ingress file and both hostname rules, then create the two DNS routes in a separate approved change. The tunnel service should reconnect on failure and start after reboot. HTTPS and WSS must be checked externally and across a restart; local route checks alone do not prove them.

Protect interactive CRM access at `command.vaiket.in` using the chosen identity control. Preserve the provider callback paths under `voice.vaiket.in` so Vobiz can reach them; application signature and replay checks remain required. Review ingress rate limits against real provider retry patterns before enabling them. The local monitoring timer starts with public tunnel checks disabled, then can be enabled after DNS exists. Set the Supabase Auth site URL to `https://command.vaiket.in` and explicitly review allowed redirect URLs in the separately approved Auth configuration change.

## Environment checklist

| Process | Required names or values |
| --- | --- |
| Build and CRM | `NODE_ENV=production`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` |
| Initial state | `TELEPHONY_DIALING_ENABLED=false`, `DIALING_ENABLED=false`, `VOBIZ_MEDIA_SIMULATION=false`, `AI_SPENDING_ENABLED=false`, `AI_SPENDING_KILL_SWITCH=true` |
| Voice edge | `VOBIZ_AUTH_TOKEN`, `VOBIZ_MEDIA_SECRET`, `VOBIZ_EDGE_SECRET`, `VOBIZ_CRM_INTERNAL_ORIGIN=http://127.0.0.1:5000`, `VOBIZ_EDGE_PORT=8787`, persistent absolute `VOBIZ_RECORDING_SPOOL_DIR` |
| Public voice URLs | `VOBIZ_ANSWER_URL=https://voice.vaiket.in/api/telephony/vobiz/answer`, `VOBIZ_STATUS_CALLBACK_URL=https://voice.vaiket.in/api/telephony/vobiz/events`, `VOBIZ_MEDIA_WS_URL=wss://voice.vaiket.in/ws` |
| AI, only after migration/policy approval | Provider credentials actually used, `AI_SPENDING_ENABLED`, `AI_SPENDING_KILL_SWITCH`, reserve values and provider price conversion values in `.env.example` |
| Consented recordings | `TIGRIS_BUCKET_NAME`, `TIGRIS_ACCESS_KEY_ID`, `TIGRIS_SECRET_ACCESS_KEY`, optional endpoint/region and signed URL lifetime |
| Monitor | `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, optional `MONITOR_PUBLIC_ENDPOINTS`, `MONITOR_DISK_PATH`; backup `PG*`, `BACKUP_DIR`, `BACKUP_RECIPIENTS_FILE` are separate from app process files |

`NEXT_PUBLIC_*` values are browser-visible and must be supplied for the production build. All service, provider, Tigris, database, tunnel, and backup credentials are server-only. The checked-in `.env.example` is a template; the existing developer `.env.local` must never be included in a release. `scripts/check-production-env.mjs` rejects such local files and temporary or localhost public callbacks at CRM startup. The voice edge independently validates its callback URLs and persistent spool path. The default maximum is four simultaneous voice sessions, 15 minutes per session, and 90 seconds of media idle time; tune only after measured synthetic load tests.

## Execution gates

1. Obtain reviewed backup recipient, independent backup destination, and a tested live restore. Reconcile live schema and Auth settings as recorded in `live-database-compatibility-m03.md`.
2. Apply approved forward migrations in a separate window, verify all protected RPCs and staff boundaries, and keep dialing disabled.
3. Prepare a versioned release, validate systemd units on Ubuntu, install environment files with restricted permissions, activate CRM and voice, and run local readiness checks.
4. Create and validate the named tunnel, then make approved DNS and Auth URL changes. Test HTTPS, WSS, callbacks, restart recovery, and monitoring without placing calls.
5. Only after recording object backup, budget policy, alerting, and provider callback checks pass should a separate milestone consider enabling AI spending or outbound dialing.

Reference documentation: [Cloudflare locally managed tunnel ingress](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/), [Cloudflare Linux service](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/as-a-service/linux/), [systemd service restart behavior](https://freedesktop.org/software/systemd/man/latest/systemd.service.html), and [systemd execution directories](https://freedesktop.org/software/systemd/man/latest/systemd.exec.html).
