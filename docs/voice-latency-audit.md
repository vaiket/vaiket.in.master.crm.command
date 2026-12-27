# Milestone 05 — voice latency audit

Prepared 2026-12-27. This document separates code-derived timing floors from measurements. No live provider, carrier, tunnel or VPS latency was measured. The offline tests in [voice-architecture-audit.md](./voice-architecture-audit.md) demonstrate behavior only; their wall-clock runtime is **not** conversational latency.

**Status update:** The sequential pipeline described below is the Milestone 05 baseline. The current local implementation and synthetic concurrency measurements are documented in the [Milestone 06 report](./voice-engine-m06-report.md). Provider, network, end-of-turn-to-audible, and customer-audible latency remain unmeasured.

## Critical path: caller stops speaking to first audible AI audio

```mermaid
flowchart LR
  A[Last speech frame] --> B[End silence / VAD]
  B --> C[PCM → WAV → base64; edge → CRM]
  C --> D[Agent/context and budget RPC]
  D --> E[Groq file STT]
  E --> F[Supabase knowledge RPC]
  F --> G[Groq SSE, complete answer]
  G --> H[Sarvam HTTP stream headers]
  H --> I[Transcript/event DB writes]
  I --> J[First Sarvam body byte → edge]
  J --> K[20 ms μ-law frame → Vobiz queue]
  K --> L[Carrier/handset playback]
```

For the normal streamed voice path, [`processTurn`](../backend/vobiz-edge/server.ts#L384) calls [`media-turn`](../app/api/telephony/vobiz/media-turn/route.ts#L204) with a completed 8 kHz WAV. The `streamAudio=true` flag streams **audio after synthesis starts**; it does not stream audio into STT, pipe partial LLM text to Sarvam, or confirm handset playback. On a greeting the STT/LLM stages are omitted, but the Sarvam stream still waits for persistence before the CRM returns its response ([`media-turn/route.ts:85-98`](../app/api/telephony/vobiz/media-turn/route.ts#L85)).

## Budget by stage

| Stage | Code-derived bound or work | Measured in this audit | Missing live measurement |
| --- | --- | --- | --- |
| Vobiz carrier and media transport | Bidirectional WSS with 8 kHz μ-law requested by [`answer/route.ts:81-83`](../app/api/telephony/vobiz/answer/route.ts#L81). | None | End-to-end one-way media delay, jitter, packet loss and delivered audio time. |
| Cloudflare Tunnel | Proposed `voice.vaiket.in` → loopback :8787 ([`named tunnel`](../infra/cloudflared/vaiket-named-tunnel.example.yml#L5)). | None | Provider-to-Cloudflare-to-VPS p50/p95 and disconnect behavior. |
| Audio buffering and VAD | Minimum confirmed speech 200 ms; default ending silence 600 ms; 10-frame pre-roll ([`server.ts:43-46`](../backend/vobiz-edge/server.ts#L43), [`server.ts:519-553`](../backend/vobiz-edge/server.ts#L519)). **600 ms is a configured post-speech floor**, assuming regular media frames. | Local fixture dispatch passed; elapsed latency not recorded. | Silence-to-dispatch p50/p95 in normal/noisy calls. |
| WAV/base64 and loopback | Whole utterance concatenated, WAV wrapped, base64 encoded and POSTed ([`server.ts:393-396`](../backend/vobiz-edge/server.ts#L393), [`server.ts:160-165`](../backend/vobiz-edge/server.ts#L160)). | None | Buffering/copy and local HTTP timing. |
| Agent/context and budget | Agent cached 60 s, context 10 min, ownership query per turn, budget reserve/settle via Supabase ([`media-turn/route.ts:18-73`](../app/api/telephony/vobiz/media-turn/route.ts#L18), [`budget.ts:9-37`](../lib/ai/budget.ts#L9)). | None | Cache hit rate and each RPC duration. |
| Groq STT | Completed file upload to `audio/transcriptions`, `whisper-large-v3` for voice ([`media-turn/route.ts:266-270`](../app/api/telephony/vobiz/media-turn/route.ts#L266), [`providers.ts:55-81`](../lib/ai/providers.ts#L55)). | None | Upload, queue, transcription and response p50/p95. |
| Knowledge retrieval | RPC `retrieve_agent_knowledge` after STT, up to 8 sources ([`media-turn/route.ts:280-295`](../app/api/telephony/vobiz/media-turn/route.ts#L280)). | None | RPC p50/p95 and result/token size. |
| Groq LLM | SSE `stream: true`, but complete output is awaited before TTS; 300 completion-token cap ([`providers.ts:126-183`](../lib/ai/providers.ts#L126), [`media-turn/route.ts:164-168`](../app/api/telephony/vobiz/media-turn/route.ts#L164)). | None | Time to first **content** token, full generation, prompt tokens, retries. |
| Sarvam TTS | HTTP streaming to 8 kHz μ-law; `tts.latencyMs` stops at response headers, not first audio byte ([`tts.ts:63-80`](../lib/ai/tts.ts#L63)). | None | Time to first audio body byte, stream stalls, full audio duration. |
| Persistence before audio | Customer transcript, assistant transcript and cost/latency event are awaited before returning TTS body ([`media-turn/route.ts:155-202`](../app/api/telephony/vobiz/media-turn/route.ts#L155)). | None | Added first-audio delay and failure rate. |
| Edge playback and Vobiz queue | 160-byte frames paced at 20 ms; checkpoint acknowledges queued playback progression ([`server.ts:304-330`](../backend/vobiz-edge/server.ts#L304)). | None | First frame sent → first audio heard, queue depth and acknowledgement delay. |

The total cannot be calculated reliably from repository constants. A useful future definition is `first audible response after last caller speech = endpointing + local transport/copies + STT + knowledge/budget/agent operations + full LLM generation + TTS first byte + persistence gate + edge/provider playback`. These terms overlap in a few places (for example, context loading starts before STT, and customer transcript persistence overlaps Groq), so an observed total should be measured directly rather than summing independently sampled percentiles.

## Existing instrumentation and its limits

- [`providers.ts:156-183`](../lib/ai/providers.ts#L156) records time from helper entry to the first SSE token and to complete response, including budget and retry time. This is not a pure model-only TTFT. It treats reasoning-content as a first token even if audible reply content has not begun.
- [`tts.ts:63-80`](../lib/ai/tts.ts#L63) records time to HTTP response headers. It does not time the first or last audio byte.
- [`media-turn/route.ts:179-200`](../app/api/telephony/vobiz/media-turn/route.ts#L179) calculates route total before the body is consumed, and persists `firstAudioByteMs: null`. The `pipelineOverheadMs` subtraction is approximate and includes database/network work.
- [`server.ts:304-338`](../backend/vobiz-edge/server.ts#L304) records first streamed byte relative to the edge request, but a provider playback acknowledgement and caller-heard marker are not correlated to the same turn. [`server.ts:203-251`](../backend/vobiz-edge/server.ts#L203) emits diagnostic counters, which can in turn create frequent Supabase writes.
- The historical [one-way-audio investigation](./vobiz-one-way-audio-investigation.md) has real call frame/energy counts, but no reliable stage-by-stage conversational timing. It cannot be reused as a latency benchmark.

## Latency findings

| Severity and ID | Exact evidence / current implementation | Recommended improvement | Expected benefit | Complexity | Verification |
| --- | --- | --- | --- | --- | --- |
| High V05-01 | [`media-turn/route.ts:164-170`](../app/api/telephony/vobiz/media-turn/route.ts#L164): full Groq answer precedes TTS despite SSE tokens. | Benchmark sentence-safe text handoff into existing Sarvam WS capability. | Potential reduction in first-audio delay; amount unmeasured. | High | Same utterances and voice settings; compare first audible response p50/p95 and quality. |
| High V05-02 | [`media-turn/route.ts:176-202`](../app/api/telephony/vobiz/media-turn/route.ts#L176): Supabase persistence gates TTS body. | Separate required durable records from telemetry that can be safely persisted with retry. | Removes avoidable database wait from response; amount unknown. | High | Fault injection and durability assertions. |
| Medium V05-06 | [`server.ts:550-553`](../backend/vobiz-edge/server.ts#L550), [`providers.ts:55-81`](../lib/ai/providers.ts#L55): 600 ms default endpoint silence and full-file transcription. | Test endpoint thresholds and safe segmentation against a labeled corpus. | May lower silence-to-STT delay without harming WER. | High | Paired WER/no-speech/latency evaluation. |
| Medium V05-07 | [`media-turn/route.ts:59-73`](../app/api/telephony/vobiz/media-turn/route.ts#L59), [`media-turn/route.ts:280-296`](../app/api/telephony/vobiz/media-turn/route.ts#L280): history and knowledge lack token budget; ordered query `.limit(30)` takes oldest messages on cache miss. | Bound, prioritize and measure prompt content. | Lower prompt work and improved recent-context relevance. | Medium | Long-session fixtures and prompt-token/TTFT distributions. |
| Medium V05-11 | [`media-turn/route.ts:179-200`](../app/api/telephony/vobiz/media-turn/route.ts#L179), [`server.ts:320`](../backend/vobiz-edge/server.ts#L320): first-audio timing is incomplete. | Correlate monotonic timings across edge, CRM and provider calls with a non-PII turn identifier. | Reliable bottleneck attribution. | Medium | Mock clock tests, then approved production histograms. |
| Medium V05-13 | [`media-turn/route.ts:167-170`](../app/api/telephony/vobiz/media-turn/route.ts#L167): one full-text TTS request; no sentence segmentation. | Evaluate segmentation only if naturalness and pronunciation remain acceptable. | Potential earlier first speech. | High | Blind multilingual listening and latency tests. |

Priority: establish trustworthy end-to-end timing before claiming numerical gains. External guidance supports file-based Groq STT and distinct Sarvam REST, HTTP-stream and WebSocket modes: [Groq STT](https://console.groq.com/docs/speech-to-text), [Sarvam API comparison](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/which-api-to-use). No production p50/p95, network RTT, TTFT or TTFB value is available from this audit.
