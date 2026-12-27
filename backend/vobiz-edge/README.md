# Vobiz media edge

The edge process serves only Vobiz's signed answer and status callbacks and the signed `/ws` media path. It returns 404 for other HTTP routes, so the CRM itself is not exposed through the Cloudflare Tunnel.

Start the CRM and edge locally:

```powershell
npm run dev
npm run vobiz:edge
```

For a temporary test hostname, start Cloudflare's free quick tunnel against `http://127.0.0.1:8787`. Set `VOBIZ_ANSWER_URL`, `VOBIZ_STATUS_CALLBACK_URL`, and `VOBIZ_MEDIA_WS_URL` to its HTTPS and WSS paths. A quick-tunnel hostname is temporary; a stable `voice.vaiket.in` hostname needs the domain in a Cloudflare account and a DNS route.

`TELEPHONY_DIALING_ENABLED` remains `false` until a person explicitly authorizes the first real test call. The one-number UI and API do not accept a bulk destination. Recording is off unless the recipient separately consents in the call test UI.

The media server accepts Vobiz's 8 kHz μ-law input, uses Groq Whisper for utterance transcription and GPT-OSS 20B for replies, and receives raw 8 kHz μ-law audio from Sarvam's HTTP streaming TTS endpoint. It sends base64-encoded Vobiz playback frames at about 20 ms intervals and issues `clearAudio` on confirmed barge-in. A separate signed internal API boundary keeps AI and storage operations off the public edge.

Run the protocol simulations with:

```powershell
npm run test:vobiz-media
node scripts/test-vobiz-public.mjs
```

Both simulations use local test audio and do not contact the Vobiz call API.
For an isolated end-to-end simulation using actual Groq and Sarvam providers,
run `npm run test:vobiz-live-providers`. It uses the repository's noncustomer
audio fixture and does not create a phone call or CRM call record.
