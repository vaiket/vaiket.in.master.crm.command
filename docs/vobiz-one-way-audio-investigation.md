# Vobiz intermittent caller-audio investigation

Prepared 2026-12-25. This is a read-only comparison of two completed, consented calls. No new call was placed and no customer audio was exported.

## Call comparison

| Item | Successful two-way call | Caller-audio-silent call |
| --- | --- | --- |
| Vobiz CallUUID | `53f2b119-f12f-48a3-9f44-e71c13de8b02` | `d88ef95b-bc29-4127-9a76-c1628c9dc8e1` |
| Vobiz StreamID | `0e8d7c0f-3e02-4180-ad56-1ba81ca25055` | `138a5fca-a1df-4fc4-92aa-a90e5faef215` |
| Answered (UTC) | 2026-12-24 10:50:19 | 2026-12-25 03:18:13 |
| Stream started (UTC) | 2026-12-24 10:50:24 | 2026-12-25 03:18:14 |
| Stream CDR | `audio_track=inbound`, `bidirectional=true`, termination `Call Hangup` | Same |
| WebSocket `start` | `tracks=[inbound]`, `audio/x-mulaw`, 8000 Hz | Same |
| Inbound media | 8,884 frames; 1,421,440 PCMU bytes | 1,726 frames; 276,160 PCMU bytes |
| Decoded audio | mean RMS 1,425; peak frame RMS 13,784; 1,357 speech frames | mean RMS 2; peak frame RMS 6; 0 speech frames |
| VAD dispatch | 15 turns, 13 successful replies | 0 customer turns; no STT call |
| Outbound playback | 2,508 `playAudio` chunks, 3 checkpoints, 3 `PlayedStream` callbacks | 176 `playAudio` chunks, 1 checkpoint, no `PlayedStream` callback |
| WebSocket health | 0 malformed frames, 0 timestamp gaps, 1 sequence gap; close 1000 | 0 malformed frames, 0 timestamp gaps, 0 sequence gaps; close 1000 |
| CDR quality | PCMU; MOS 4.5; jitter 0 ms; packet loss 0.08%; `network_addr=3.111.255.163` | PCMU; MOS 4.5; jitter 0 ms; packet loss 0.45%; `network_addr=13.233.44.61` |
| CDR hangup | Vobiz allotted timeout | Callee normal clearing |

The two calls used the same Vobiz account, caller ID, destination, and `voice-api` context. The successful baseline and current answer route both produce `<Stream bidirectional="true" audioTrack="inbound" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">` with a WSS media URL and POST status callback. The public tunnel hostname and signed URL query parameters changed, but the stream attributes did not. The historical exact response body was not archived, so the source comparison cannot prove every byte of XML that Vobiz received.

The silent call's stored stereo recording has customer-channel RMS 2 and peak sample 16, versus agent-channel RMS 1,758 and peak sample 32,124. This corroborates the live media counters. Historical raw PCMU bytes were not retained, so their exact codeword distribution cannot be reconstructed. New diagnostics count the raw `0xff`/`0x7f` digital-silence bytes and all-silence PCMU frames for future calls without storing payloads.

The decoder passes reference G.711 μ-law codewords and all 128 sign pairs. Simulated Vobiz media carrying a non-private speech fixture passes VAD, turn dispatch, playback, interruption, and separate-channel recording. These checks rule out a constant decoder or VAD configuration failure. They cannot establish whether the silent signal originated at the receiving handset, the carrier leg, or Vobiz's media processor. CDR MOS, jitter, and packet loss measure call quality but do not show whether the caller's speech entered the stream.

Official references: [Stream XML](https://www.vobiz.ai/docs/xml/stream), [WebSocket integration](https://www.vobiz.ai/docs/integrations/websockets), [CDR fields](https://www.vobiz.ai/docs/cdr). Vobiz documents `audioTrack="inbound"` for bidirectional streams, decoding according to `start.mediaFormat`, and the 8 kHz μ-law format. It documents that `StopStream` is not expected on ordinary caller hangup; the Hangup callback is authoritative.

The published Stream troubleshooting section does not identify a known intermittent inbound-silence defect. A Vobiz [one-way audio note](https://www.vobiz.ai/events/agora-hackathon/) concerns SIP trunk regional SBC selection, which does not apply to this direct Voice API/WebSocket route.

## Controlled manual diagnostic procedure

1. Only the CRM operator starts a consented manual call; no automatic redial or bulk dialing. Confirm the recipient has an unmuted microphone and can hear the greeting.
2. After the greeting, ask the recipient to speak one short Hindi/Hinglish phrase for at least two seconds, then pause. Repeat once with a different headset or speakerphone setting only if the recipient agrees.
3. Watch **Live audio diagnostics** every two seconds: inbound frame count, raw PCMU silence-byte percentage, all-silence frames, decoded RMS versus VAD threshold, speech frames, dispatched turns, and STT status. Note whether `PlayedStream` is reported after the greeting.
4. If frames arrive and raw PCMU silence is high while RMS remains near zero, capture the CallUUID and stop the test. If raw PCMU has energy but decoded RMS is zero, investigate the decoder/codec claim. If speech frames rise but turns do not dispatch, investigate buffering/VAD. If a turn dispatches but no transcript appears, inspect Groq STT error and latency.
5. Compare the same call's Vobiz CDR and stream CDR with the CRM diagnostics. Do not export customer recordings or signed WSS URLs.

## Draft Vobiz support ticket — ready to send, not submitted

**Subject:** Intermittent one-way caller audio on bidirectional Voice API Stream; request directional RTP/media trace

We have two outbound calls from the same Vobiz account, caller ID, and destination, using the same Answer XML stream attributes (`bidirectional=true`, `audioTrack=inbound`, `keepCallAlive=true`, `contentType=audio/x-mulaw;rate=8000`). The successful call `53f2b119-f12f-48a3-9f44-e71c13de8b02`, stream `0e8d7c0f-3e02-4180-ad56-1ba81ca25055`, delivered 8,884 inbound 160-byte frames and 1,357 speech frames. The silent call `d88ef95b-bc29-4127-9a76-c1628c9dc8e1`, stream `138a5fca-a1df-4fc4-92aa-a90e5faef215`, delivered 1,726 inbound 160-byte frames but peak decoded frame RMS was only 6 and there were zero speech frames. Both streams negotiated PCMU/8 kHz and closed cleanly on call hangup. The AI greeting was transmitted on the silent call. Its checkpoint had no `PlayedStream` callback; the successful call received three.

CDRs report MOS 4.5 and jitter 0 ms for both. Packet loss is 0.08% versus 0.45%, and `network_addr` is `3.111.255.163` versus `13.233.44.61`. The silent call's local stereo recording contains near-silence in the caller channel and speech in the agent channel. We have not attached or exported customer audio.

Please inspect directional RTP packet/byte counters, SSRC, codec negotiation, comfort-noise/silence suppression, inbound audio energy at the carrier ingress and Vobiz media engine, media-node routing, and any voice-isolation or VAD processing for both CallUUIDs. Did Vobiz receive non-silent caller RTP on the silent call, and if so why did the WebSocket stream carry near-silence? Please also check why the greeting checkpoint lacked a `PlayedStream` callback.

Read-only `GET /Call/{call_uuid}/Stream/` and `GET /Call/{call_uuid}/Stream/{stream_id}/` return HTTP 500 (`Failed to fetch streams` / `Failed to fetch stream`) for both completed calls, while `GET /cdr/{call_uuid}` returns embedded `stream_cdrs`. Error `api_id` values for the silent call: `33e0f3c7-9128-45cc-9426-bded21775325` and `77f0d327-3c0c-4eb2-8f8f-c36adc0e75c7`. Please advise whether historical stream GET is supported and investigate these failures.
