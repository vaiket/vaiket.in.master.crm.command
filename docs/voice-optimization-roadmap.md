# Milestone 05 — prioritized voice optimization roadmap

Prepared 2026-12-27. This is the historical Milestone 05 **audit-only proposal**. The locally implemented work and new evidence are recorded in the [Milestone 06 implementation report](./voice-engine-m06-report.md). Findings, code references and expected benefits remain in [architecture](./voice-architecture-audit.md), [latency](./voice-latency-audit.md), [provider capability](./voice-provider-capability-audit.md), and [network](./voice-network-audit.md) audits. Benefit magnitudes remain unknown until measured against live providers and an approved controlled test.

## Proposed order after review

| Priority | Finding IDs | Proposed work and reason | Expected benefit / complexity | Acceptance evidence |
| --- | --- | --- | --- | --- |
| 0: establish baseline | V05-11, V05-14, V05-18 | Define a privacy-safe turn ID and timings from last speech through provider playback acknowledgement; investigate the historical silent inbound signal; compare candidate VPS/network paths. This prevents attributing all delay to the tunnel or Groq without evidence. | Reliable diagnosis and deployment placement; medium. | Offline timing-contract tests, then separately approved consented/live measurements with p50/p95/p99, failure counts, provider media counters and no customer content in logs. |
| 1: preserve calls under stress | V05-03, V05-04, V05-09, V05-12, V05-15, V05-19 | Propagate cancellation, bound recording memory/CPU, define heartbeat/reconnect, playback acknowledgement and spoken failure recovery, then size concurrency from load. These changes touch session lifecycle and require careful regression tests. | Fewer stale or silent turns, less resource pressure and clearer recovery; high. | Synthetic interruption, upstream failure, half-open socket, 15-minute recording, 1/4/8/16-session stress and failure-injection tests; checksum and consent preservation. |
| 2: remove avoidable critical-path work | V05-02, V05-07, V05-08, V05-16 | Reassess which Supabase writes must precede speech, cap prompt context, reduce nonessential diagnostic writes, and measure actual preload cache hits. Preserve durable call history and budget enforcement. | Lower first-audio variance and DB load; medium to high. | Delayed/failed DB mocks, no lost audit events, prompt faithfulness, cache-hit and timing histograms. |
| 3: reduce conversational delay | V05-01, V05-06, V05-13, V05-05 | Compare endpoint thresholds/STT segmentation, then prototype sentence-safe partial-LLM-to-Sarvam streaming and natural pause handling. Keep existing providers. | Earlier speech and better turn-taking if multilingual quality holds; high. | Paired Hindi/English/Hinglish WER, false-turn rate, interruption response, blind naturalness study and first-audio p50/p95 against unchanged baseline. |
| 4: protocol/configuration consistency | V05-10, V05-17 | Validate/resample negotiated L16 rates and separate the Windows Quick Tunnel dialing script from the persistent production service path. | Avoids codec mismatch and temporary-URL operational drift; low to medium. | Codec vectors and deployment configuration review without placing a call. |

## Design constraints for later implementation

1. Keep `TELEPHONY_DIALING_ENABLED=false` and automated messaging disabled during offline work. Do not infer consent from a test fixture.
2. Preserve Vobiz, Groq, Sarvam, Supabase and Tigris integrations unless a future milestone explicitly authorizes provider changes. Maintain signed webhooks/media URLs and the edge-secret boundary.
3. Preserve call admission, budget reservation, transcript retention settings, recording consent, recording checksum, spool retries and existing UI behavior. A faster first byte is not acceptable if it loses audit events or speaks an unapproved response.
4. Compare changes against the same audio corpus and network conditions. Separate last-speech-to-first-byte, first-byte-to-first-playback, and complete-turn timing. Do not claim an improvement from a local fake provider alone.
5. Reassess production readiness only after independent live network, provider, database and restoration verification. Current Milestone 04 [NO-GO status](./production-go-no-go-m04.md) is unaffected by this documentation audit.

## Verification matrix proposed for implementation review

| Scenario | Relevant findings | Evidence to retain |
| --- | --- | --- |
| Overlapping utterance during greeting, LLM, TTS and Vobiz playback | V05-01, V05-03, V05-12 | Exactly one current response heard; stale providers canceled; no lost customer transcript; bounded cancellation time. |
| Quiet, noisy, accented Hindi/Hinglish/English, echo and short acknowledgement | V05-05, V05-06, V05-13, V05-14 | Labeled speech/no-speech truth, WER, false turn rate, intelligibility and listener ratings. |
| Provider timeout, 429, partial stream, database interruption | V05-02, V05-09, V05-11 | User-visible fallback timing, retry count, durable event result, no duplicate spend/turn. |
| 1/4/8/16 parallel synthetic sessions and long consented-recording simulations | V05-04, V05-08, V05-15 | RSS/heap peaks, event-loop delay, socket buffered bytes, DB ops/second, recording checksum and rejection behavior. |
| Matched Cloudflare Tunnel and direct-ingress candidate measurements | V05-09, V05-11, V05-18 | Equivalent VPS region, Vobiz media-node location, route, codec, concurrency, p50/p95/p99 and disconnect rate; no claim before measurement. |

## Audit evidence and readiness boundary

Offline tests on Node.js 24.13.0 passed: `test:vobiz-media` (396 inbound frames, two turns, barge-in clear and stereo WAV), `test:vobiz-session-limits` (second connection rejected at configured one-session cap), `test:vobiz-ai-stream` (local fake Sarvam WebSocket protocol), and G.711 μ-law vector checks. No existing voice latency benchmark measured Groq, Sarvam, Vobiz, Cloudflare or an actual caller. Current implementation-evidence scores are architecture **70**, latency **38**, conversation quality **55**, scalability **45**, reliability **50** out of 100; their rationale and limits are in [voice-architecture-audit.md](./voice-architecture-audit.md). These scores are not a production GO decision or numerical targets to be achieved by paperwork.

**Historical review gate:** M06 is now authorized and implemented locally; its evidence and remaining validation needs are in the [M06 report](./voice-engine-m06-report.md). Live calls, production configuration and deployment remain outside this audit.
