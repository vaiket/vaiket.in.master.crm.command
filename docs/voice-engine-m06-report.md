# Milestone 06 — ultra-low-latency voice engine implementation report

Prepared 2026-12-27. This report supersedes the implementation-status descriptions in the Milestone 05 voice audits for the code changed locally. It does not supersede the requirement for an approved, controlled production validation. No VPS deployment, live migration, DNS change, provider API request, real call, or customer message was performed.

## Result

The voice path now overlaps Groq LLM generation with phrase-level Sarvam WebSocket synthesis. The edge can begin Vobiz playback when the first valid μ-law audio arrives, instead of waiting for the full LLM answer. Transcript and cost events are written to an idempotent local spool and delivered to Supabase asynchronously. Groq STT remains file-based and starts after adaptive endpoint detection; it is not represented as streaming STT.

The change is locally verified, but production readiness remains **NO-GO pending live validation**. There is no measured Vobiz-to-customer audible latency, real provider TTFT/TTFB, direct WSS comparison, or English speech endpoint test. The 400–800 ms median and 150 ms interruption goals are not established by these offline tests.

## Architecture after M06

```mermaid
flowchart LR
  Caller[Caller media: PCMU 8 kHz] --> Edge[Vobiz edge: adaptive VAD, bounded session]
  Edge -->|completed utterance WAV| CRM[CRM media-turn route]
  CRM --> STT[Groq Whisper: completed file]
  STT --> Knowledge[Supabase agent knowledge]
  Knowledge --> LLM[Groq SSE tokens]
  LLM -->|sentence-safe phrases| TTS[Sarvam persistent WebSocket]
  TTS -->|μ-law audio chunks| Stream[Bounded readable audio stream]
  Stream --> Edge
  Edge -->|20 ms PCMU frames| Caller
  CRM -->|idempotent local spool| Spool[Durable turn files]
  Spool -->|retrying asynchronous delivery| DB[Supabase transcript and call events]
```

Providers remain Vobiz, Groq Whisper, Groq LLM and Sarvam; Supabase and Tigris remain unchanged. Cloudflare Named Tunnel configuration and the existing `voice.vaiket.in` ingress are retained. A direct WSS path is only a later comparison candidate; it was not configured or tested here.

## Implemented changes

- `lib/ai/voice-phrases.ts` segments streamed model text at punctuation and bounded lengths. Hindi danda, decimals, and unpunctuated response limits are covered by unit tests.
- `lib/ai/voice-audio-stream.ts` starts LLM generation while the Sarvam connection opens, then sends completed phrases through a bounded queue. It waits for first audio, not full LLM completion, before returning the stream. Text backlog is bounded to 8 phrases/1,200 queued characters; audio chunks are capped at 64 KiB and stream buffering at 256 KiB.
- `lib/ai/sarvam-call-pool.ts` reuses an open Sarvam WebSocket per call, enforces a 16-connection pool, idles unused sessions out after 45 seconds, sends application keepalive, and closes aborted sessions. `sarvam-live-tts.ts` ignores late audio after a flush completes so a stale frame cannot enter the next turn.
- `backend/vobiz-edge/server.ts` uses 350/600/850 ms configurable adaptive silence thresholds, validates PCMU/L16 at 8 kHz, aborts stale turn work on barge-in, clears Vobiz queued audio, bounds session/frame buffers, and cleans up heartbeat and session timers. The default active-session cap remains 4 and the hard cap is 50.
- `lib/telephony/voice-turn-spool.ts` writes 0600 turn files in a 0700 directory, uses stable UUIDs for upsert-based retry, and retains failed deliveries. `infra/systemd/vaiket-turn-spool.service` and `.timer` prepare 30-second VPS retries. No database schema change was required for M06.
- `lib/telephony/voice-trace.ts` correlates epoch-aligned monotonic markers for last speech, endpoint, STT, LLM request/first token, first TTS phrase, first synthesized audio, first outbound frame, and barge-in clear. `voice-metrics.ts` keeps a bounded 512-sample window per stage and reports nearest-rank p50/p95/p99 without transcript content.
- `scripts/benchmark-vobiz-sessions.mjs` provides a local-only, mocked CRM/WebSocket capacity run at 1/5/10/25/50 sessions and fails if any session misses its first outbound dispatch.

## Before and after evidence

The pre-implementation local synthetic media test was measured at 6.653 seconds wall time. This is test duration, not conversational latency. The test was subsequently expanded from two turns to four and added a Hindi fixture, so its later wall time is not an apples-to-apples comparison.

The post-implementation synthetic concurrency benchmark ran on the local Windows development environment with a local mocked CRM and a WAV fixture. No Vobiz, Groq, Sarvam, Cloudflare, Supabase, Tigris or customer network path was used. “First outbound dispatch” is a local edge-to-WebSocket command measurement from wave start; it is not end-of-turn or audible-response latency.

| Synthetic sessions | First outbound dispatch p50 | p95 | p99 | Completed dispatches |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 141 ms | 141 ms | 141 ms | 1/1 |
| 5 | 69 ms | 87 ms | 87 ms | 5/5 |
| 10 | 66 ms | 99 ms | 99 ms | 10/10 |
| 25 | 146 ms | 189 ms | 193 ms | 25/25 |
| 50 | 228 ms | 356 ms | 363 ms | 50/50 |

The child edge process reported RSS of 123,060,224 bytes while 50 synthetic sessions were active, then 148,881,408 bytes with zero active sessions in a later sample. Heap was 37,990,920 bytes at 50 sessions and 62,609,088 bytes in the last zero-session sample. Reported event-loop p95 samples ranged from 32.21 to 40.47 ms. This short run has no forced-GC or soak phase; retained memory after session cleanup is an unresolved capacity risk, not proof of a leak or of memory reclamation. The benchmark does not record actual queue depth; bounded queues and overflow behavior are verified by code and unit tests.

Only local outbound dispatch p50/p95/p99 has measured samples. Other stage metrics are instrumented but are not populated by the mocked benchmark:

| Stage | Instrumented | Local provider-free p50/p95/p99 evidence |
| --- | --- | --- |
| Last speech to endpoint | Yes | No duration distribution; media test verifies selected 350/600/850 ms thresholds. |
| Edge to STT request and STT processing | Yes | No sample; Groq is not called. |
| LLM request to first token and phrase | Yes | No sample; Groq is not called. |
| TTS phrase to first audio | Yes | No sample; Sarvam is not called in the load benchmark. |
| First audio to first outbound frame | Yes | No correlated stream sample in the load benchmark. |
| End of turn to first outbound dispatch | Yes | No end-to-end sample; the mocked benchmark starts from connection wave time. |
| Interruption detection to audio clear | Yes | Barge-in regression confirms `clearAudio`; elapsed p50/p95/p99 was not sampled. |
| Actual customer-audible response | Not observable locally | Requires approved controlled live validation. |

## Verification completed

The Node.js runtime is pinned to 24.13.0 in the repository and the local runtime check confirms native WebSocket support. TypeScript, lint, and optimized production build passed in the final verification pass. The full test command passed: runtime check, media simulation, session-cap rejection, fake Sarvam WebSocket protocol/pool reuse, mocked call-start integration, 38 unit tests and 3 callback/replay integration tests.

The media simulation uses repository Hindi and Hinglish speech fixtures. It passed four dispatched turns, sequence/chunk gap checks, interruption clear checks, and stereo 8 kHz recording integrity. It observed adaptive endpoint thresholds `[350, 350, 850, 600]` ms across long Hinglish, long Hindi, short acknowledgement, and medium acknowledgement cases. This validates endpoint selection and fixture routing; it does not establish WER, natural-pause false-positive rate, or recording quality under real noise. No English speech fixture is present, so English endpoint quality remains unverified. English phrase segmentation is covered separately by unit tests.

The dependency audit did not complete: `npm audit` could not reach `https://registry.npmjs.org/-/npm/v1/security/advisories/bulk` in this restricted environment. No dependency vulnerability-free claim is made. `npm ls`/lockfile validation and a network-enabled dependency audit remain required before deployment.

## Remaining production checks

1. With approval, exercise the retained providers on synthetic/non-customer audio, measuring all turn stages and interruption p50/p95/p99 on the target VPS.
2. Validate Hindi, English and Hinglish accuracy, noise false turns, pronunciation and naturalness with an approved labeled speech set. Current repository fixtures cover Hindi/Hinglish only.
3. Run repeated 1/5/10/25/50 session waves and a long soak with forced-GC observation, provider timeouts/429/disconnect injection, measured queue peaks and recovery checks.
4. Compare Cloudflare Named Tunnel and direct WSS using the same VPS, provider edge and workload. Do not infer network benefit from local dispatch measurements.
5. Independently verify Supabase, Tigris, production environment, firewall, TLS, restart, spool permissions and backup/restore on the target deployment.
6. Keep `TELEPHONY_DIALING_ENABLED=false` and automated customer messaging disabled until separately reviewed. No live configuration was changed here.

The Milestone 04 NO-GO gate remains active. This report records local implementation and test evidence only.
