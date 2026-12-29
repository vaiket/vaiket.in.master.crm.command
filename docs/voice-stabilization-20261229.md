# Voice engine stabilization: operator notes

This change was developed and tested in the local repository. It did not inspect production logs, change production data, access the VPS, or place a telephone call.

## Reproduced failures and fixes

| Local reproduction | Fix | Safe production signal |
| --- | --- | --- |
| A Groq SSE stream using CRLF boundaries withheld an early token until the connection closed. | Normalize SSE line endings while streaming and bound event size. | `vobiz_voice_stage` events for `llm_first_token`, `first_tts_phrase`, and `first_audio`. |
| Durable transcript jobs used merge upserts even though the checked-in service role grants for `conversation_messages` and `call_events` allow insert and select. A mocked insert-only database retained the job. | Idempotent `ignoreDuplicates` inserts preserve the stable job ID without an update grant; failures now report a stage and code while retaining the file. | `voice_turn_delivery_pending` plus `voice_turn_spool_metrics.failureCounts`. |
| The edge closed a Vobiz stream that advertised documented 16 kHz L16 inbound audio. | Decode big-endian L16 and downsample 16 kHz input to 8 kHz PCM for VAD, STT WAV, and recording. The existing 8 kHz μ-law path remains. | `media_started` format and `media_diagnostics.resampledFrames`, `decodedPcmBytes`, RMS, VAD and endpoint counts. |
| A Sarvam in-band configuration error left the WebSocket open and allowed text submission, then could wait for audio. | Surface the provider code immediately and retire the rejected socket. | `vobiz_media_turn_failed` with `provider=sarvam` and `code=ws_provider_<status>`. |
| A mocked Sarvam HTTP response containing MP3 could be labeled as μ-law for Vobiz playback. | Validate the provider content type before forwarding greeting audio. | `provider=sarvam`, `code=unsupported_audio_codec`. |
| An empty streamed media response could count as a successful turn. | Require outbound frames before marking a turn successful, and report an empty audio stream. | `vobiz_ai_turn_failed` or `vobiz_greeting_failed` with `code=empty_audio_stream`. |
| The checked-in voice systemd unit still required the historical disabled-release policy. | Run the current edge environment check without `--disabled`. | `systemctl status vaiket-voice.service` after the operator updates the installed unit. |

The zero queue-byte metric alone does not identify a failed provider. `voice_audio_queue_metrics` now includes cumulative `producedAudioBytes`, `deliveredAudioBytes`, `sentTtsPhrases`, and `failedStreams`. The edge also reports actual `playAudioChunks`. Compare these with the turn's stage events. Logs contain turn UUIDs, stage names, status codes, timing, sizes, and audio levels; they do not contain transcripts, raw audio, provider responses, or credentials.

## Recording and transcript recovery

`503 recording_storage_unconfigured` is returned by the CRM recording route when the **CRM service process** lacks `TIGRIS_BUCKET_NAME` (or legacy `TIGRIS_BUCKET`), `TIGRIS_ACCESS_KEY_ID`, or `TIGRIS_SECRET_ACCESS_KEY`. Supply a scoped key pair and the correct bucket in `/etc/vaiket/crm.env`; keep `TIGRIS_ENDPOINT` and `TIGRIS_REGION` consistent with that bucket. The edge retains `.rec` files in `VOBIZ_RECORDING_SPOOL_DIR` and retries delivery. Do not remove, truncate, or move those files during deployment.

The five reported transcript jobs cannot be classified from the production count alone. `VOBIZ_TURN_SPOOL_DIR` must remain an absolute, persistent CRM state path with access for `vaiket-crm`. After deployment, run the existing `vaiket-turn-spool.service` and inspect the new stage/code counts. A job is removed only after its database writes succeed. Do not clear pending `.turn` files.

The change needs **no new database migration**. Migration `202612280005` and the call admission, authentication, consent, DNC, global AI kill switch, and single-call controls are untouched.

## Verification boundary

Offline tests cover μ-law and L16 inbound media, Hindi/English/Hinglish fixtures, silence, adaptive endpointing, interruptions, multiple turns, provider errors, spool retries, codec checks, and output chunk format. A bounded direct probe with synthetic audio/text confirmed Groq STT and LLM plus Sarvam HTTP and WebSocket TTS from the local environment. It made no call and did not use CRM data. A real telephone call is still required to establish the production handset's inbound level, Vobiz's live `start.mediaFormat`, actual playback audibility, and whether the production environment and stored jobs recover after the operator updates them.

Provider contracts checked against the official [Vobiz streaming guide](https://staging.vobiz.ai/docs/integrations/websockets), [Vobiz playAudio reference](https://www.vobiz.ai/docs/xml/stream/play-audio), [Groq speech-to-text documentation](https://console.groq.com/docs/speech-to-text), [Groq chat documentation](https://console.groq.com/docs/text-chat), [Sarvam HTTP stream](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/streaming-api/http-stream), and [Sarvam WebSocket stream](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/streaming-api/web-socket).
