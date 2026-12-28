# Milestone 05 — voice network audit

Prepared 2026-12-27. Repository and provider-documentation review only. No DNS, TLS, VPS, Vobiz, Cloudflare or other network probe was run. No tunnel configuration was changed.

**Port update for release use:** The current named-tunnel template routes CRM to `127.0.0.1:5000`; the independent SaaS retains port 3000. The original Milestone 05 network observations remain historical.

## Current and proposed routes

The older Windows workflow in [`start-live-calling.ps1:108-134`](../scripts/start-live-calling.ps1#L108) selects a configured named Cloudflare Tunnel or creates a temporary Quick Tunnel to `127.0.0.1:8787`. Quick mode parses a `trycloudflare.com` hostname from the cloudflared log and rewrites three callback URLs in `.env.local`. The script later enables **manual dialing** after its checks ([`start-live-calling.ps1:138-151`](../scripts/start-live-calling.ps1#L138)); it is not a suitable disabled-dialing production entry point. Its [voice-only Windows example](../infra/cloudflared/config.voice.vaiket.in.example.yml#L1) is distinct from the proposed VPS layout.

The current [`vaiket-named-tunnel.example.yml:1-10`](../infra/cloudflared/vaiket-named-tunnel.example.yml#L1) has two hostname rules: `command.vaiket.in` → CRM on `127.0.0.1:5000`, and `voice.vaiket.in` → voice edge on `127.0.0.1:8787`; unmatched traffic receives 404. The [`vaiket-tunnel.service:1-23`](../infra/systemd/vaiket-tunnel.service#L1) template runs `cloudflared` under a dedicated account with restart-on-failure. [`vaiket-crm.service:10-15`](../infra/systemd/vaiket-crm.service#L10) binds the CRM to loopback, while the edge binds loopback in [`server.ts:674`](../backend/vobiz-edge/server.ts#L674). Repository templates alone do not prove the VPS uses them. Milestone 04's [GO/NO-GO report](./production-go-no-go-m04.md) records its then-unverified tunnel/VPS behavior.

```mermaid
flowchart LR
  User[Staff browser] -->|HTTPS command.vaiket.in| CF[Cloudflare edge]
  V[Vobiz] -->|HTTPS answer/events; WSS /ws| CF
  CF -->|persistent outbound tunnel| T[cloudflared on VPS]
  T -->|loopback :5000| CRM[Next.js CRM]
  T -->|loopback :8787| E[Voice edge]
  E -->|loopback HTTP with edge secret| CRM
  CRM -->|HTTPS| G[Groq]
  CRM -->|HTTPS| S[Sarvam]
  CRM -->|HTTPS| DB[Supabase]
  CRM -->|S3 HTTPS after call| TG[Tigris]
```

For a call, the request path includes Vobiz → Cloudflare → tunnel connector → voice edge → loopback CRM for answer/status webhooks; media stays on one Vobiz ↔ Cloudflare ↔ tunnel ↔ edge WebSocket. Each AI turn adds edge → loopback CRM, then outgoing CRM → Groq STT, Supabase knowledge/budget, Groq LLM, Sarvam TTS, then CRM → edge → Vobiz. The large delay risks are the **serialized provider and database stages**, not a measured tunnel RTT. We cannot assign tunnel milliseconds without a matched benchmark.

## Transport behavior visible in code

- The media edge has a 15-minute maximum session, 90-second media-idle default, socket buffer cap, 256 KB WebSocket message cap, and a four-session default concurrency cap ([`server.ts:37-46`](../backend/vobiz-edge/server.ts#L37), [`server.ts:576-598`](../backend/vobiz-edge/server.ts#L576)). It uses no explicit WebSocket ping/pong, reconnect or resumption logic. Idle detection depends on received messages ([`server.ts:599-600`](../backend/vobiz-edge/server.ts#L599)).
- Vobiz streaming sends `start`/`media`/playback acknowledgements; the application sends 160-byte PCMU frames every ~20 ms and a checkpoint ([`server.ts:304-330`](../backend/vobiz-edge/server.ts#L304), [`server.ts:609-649`](../backend/vobiz-edge/server.ts#L609)). The application can clear queued audio, but time until the handset stops playing is unknown.
- Groq and Sarvam requests use the Node global `fetch` per operation, with no application-specific connection pool, keepalive or DNS timing instrumentation ([`providers.ts:81`](../lib/ai/providers.ts#L81), [`providers.ts:140`](../lib/ai/providers.ts#L140), [`tts.ts:67`](../lib/ai/tts.ts#L67)). This does **not** prove every request opens a new connection; runtime reuse was not measured. Sarvam HTTP streaming is a separate request for each turn. The Sarvam persistent WebSocket helper is not used by the live call path ([`sarvam-live-tts.ts:33-78`](../lib/ai/sarvam-live-tts.ts#L33)).
- The edge has a 120-second timeout for a media-turn HTTP request ([`server.ts:160-165`](../backend/vobiz-edge/server.ts#L160)). WebSocket closure or barge-in does not cancel that request. Cloudflare documents support for tunneled WebSockets and notes that long-lived connections can terminate during infrastructure changes; heartbeat/reconnect behavior must therefore be validated against the provider's contract. [Cloudflare Tunnel FAQ](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/), [WebSocket behavior](https://developers.cloudflare.com/network/websockets/).

## Tunnel versus direct TLS/WSS ingress

| Option | Architectural tradeoff | Evidence needed before choosing |
| --- | --- | --- |
| Persistent named Cloudflare Tunnel | Matches prepared two-host layout and keeps app listeners on loopback. Adds Cloudflare routing/connector dependency and another transport segment; true latency cost is unknown. | Stable DNS/TLS/WSS, p50/p95 one-way media and first-audio timing, disconnect/restart behavior. |
| Direct VPS HTTPS/WSS reverse proxy | Removes the tunnel connector as one dependency, but requires an independently operated public TLS ingress. It may still traverse Cloudflare if DNS is proxied. No performance advantage is established by this audit. | Matched provider-region, codec, load and call conditions; availability and operational review. |
| Quick Tunnel | Development-only temporary hostname; script rewrites callbacks after restart. | Not a production candidate. [Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). |

Keeping `command.vaiket.in` and `voice.vaiket.in` separate is appropriate for the current code: the CRM has interactive/API routes, while the edge deliberately exposes only health, signed provider callbacks and signed media upgrades ([`server.ts:558-583`](../backend/vobiz-edge/server.ts#L558)). One named tunnel can carry both hostnames; separation does not require two connectors. The public voice host needs provider-reachable HTTPS/WSS, while interactive CRM access can have different identity controls. No recommendation to change DNS or public exposure is executable under this audit.

## Network findings

| Severity and ID | Exact evidence / current implementation | Recommended improvement | Expected benefit | Complexity | Verification |
| --- | --- | --- | --- | --- | --- |
| Medium V05-09 | [`server.ts:596-620`](../backend/vobiz-edge/server.ts#L596), [`server.ts:652-670`](../backend/vobiz-edge/server.ts#L652): timeout and cleanup, no heartbeat/resume; Vobiz documents configurable stream reconnects, but XML does not set them ([`answer/route.ts:81-83`](../app/api/telephony/vobiz/answer/route.ts#L81)). | Define tested heartbeat and reconnect semantics with the provider, preserving call identity and avoiding duplicate turns. | Faster dead-link recognition and less ambiguous recovery. | Medium | Fault-injected local half-open/close tests, then approved live interruption test. |
| Medium V05-11 | [`server.ts:320-338`](../backend/vobiz-edge/server.ts#L320): first audio recorded at the edge only; no cross-service turn correlation. | Measure transport and application segments with privacy-safe identifiers. | Distinguishes tunnel from provider/DB delay. | Medium | Matched timing histograms and independent client-side audio capture. |
| Medium V05-12 | [`server.ts:623`](../backend/vobiz-edge/server.ts#L623): speaking state depends on `playedStream`/`clearedAudio`; historic missing acknowledgement is documented in [one-way-audio investigation](./vobiz-one-way-audio-investigation.md). | Add a bounded acknowledgement watchdog and distinguish queued, sent and played states. | Avoids stale speaking state. | Medium | Delayed/lost/duplicate acknowledgement fixtures. |
| Medium V05-15 | [`server.ts:37-42`](../backend/vobiz-edge/server.ts#L37), [`server.ts:145-157`](../backend/vobiz-edge/server.ts#L145): four sessions default; no measured saturation curve. | Run isolated resource/load tests and size ingress/session capacity from evidence. | More predictable overload behavior. | Medium | CPU, RSS, event-loop delay, socket buffer and 503 measurements at 1/4/8/16 sessions. |
| Medium V05-17 | [`start-live-calling.ps1:108-151`](../scripts/start-live-calling.ps1#L108): local Auto may start a temporary Quick Tunnel and later enables manual dialing; prepared VPS named tunnel is separate. | Keep the Windows script outside production startup and use the reviewed persistent ingress design with dialing disabled. | Removes URL churn and accidental operational-mode drift. | Low | Configuration review and approved deployment smoke checks; no real call. |
| Medium V05-18 | [`vaiket-named-tunnel.example.yml:1-10`](../infra/cloudflared/vaiket-named-tunnel.example.yml#L1): route template exists, but no current VPS region or route measurements are recorded. | Choose a VPS region only after matched, non-customer benchmarks to Vobiz media nodes and Groq/Sarvam/Supabase from candidate regions. Include latency and failure rate, not geography alone. | Better evidence-based placement; gain unknown. | Medium | Repeated p50/p95 RTT, first audio and outage tests under equivalent conditions. |

**Region conclusion:** no optimal VPS region can be named from the repository. A nearby India region is a reasonable benchmark candidate because calls and language use are India-focused, but Vobiz media-node selection and the locations of Groq, Sarvam and Supabase are unverified here. Deployment decisions require actual matched measurements, not an assumed geographic ranking.
