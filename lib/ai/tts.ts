import { recordUsage, ProviderError } from "./providers";

export type TtsRequest = { text: string; languageCode?: string; speaker?: string; sampleRate?: number; pace?: number; model?: "bulbul:v4-flash" | "bulbul:v3"; codec?: string; deferUsage?: boolean };
export type TtsResult = { audioContent: string; contentType: string; latencyMs: number; provider: "sarvam"; model: string; speaker: string; languageCode: string; sampleRate: number; codec: string; characters: number; durationSeconds: number | null; requestId: string | null };
export type TtsStreamResult = { body: ReadableStream<Uint8Array>; contentType: string; latencyMs: number; model: string; speaker: string; languageCode: string; sampleRate: number; codec: string; characters: number; requestId: string | null };

export interface TtsProvider {
  readonly name: "sarvam";
  synthesize(request: TtsRequest): Promise<TtsResult>;
  stream(request: TtsRequest): Promise<TtsStreamResult>;
}

const v4SpeakerAliases: Record<string, string> = { shubh: "shubh_hi_customer", shubh_hi_conversational: "shubh_hi_customer", kavya: "kavya_hi_conversational" };

function requiredSarvamKey() {
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key) throw new ProviderError("sarvam", "missing_credentials", "SARVAM_API_KEY is not configured on the server.");
  return key;
}

export class SarvamTtsProvider implements TtsProvider {
  readonly name = "sarvam" as const;

  async synthesize(request: TtsRequest): Promise<TtsResult> {
    const text = request.text.trim();
    if (!text || text.length > 2500) throw new ProviderError("sarvam", "invalid_text", "Sarvam TTS text must contain 1 to 2,500 characters.", 400);
    const model = request.model || process.env.SARVAM_TTS_MODEL?.trim() || "bulbul:v4-flash";
    const requestedSpeaker = request.speaker?.trim() || process.env.SARVAM_TTS_SPEAKER?.trim() || (model === "bulbul:v3" ? "shubh" : "shubh_enhi_ads");
    const speaker = model === "bulbul:v4-flash" ? (v4SpeakerAliases[requestedSpeaker] || requestedSpeaker) : requestedSpeaker;
    const languageCode = request.languageCode?.trim() || process.env.SARVAM_TTS_LANGUAGE_CODE?.trim() || "hi-IN";
    const sampleRate = Number(request.sampleRate || process.env.SARVAM_TTS_SAMPLE_RATE || 16000);
    const codec = (request.codec || process.env.SARVAM_TTS_AUDIO_CODEC?.trim() || "wav").toLowerCase();
    if (![8000, 16000, 22050, 24000, 32000, 44100, 48000].includes(sampleRate)) throw new ProviderError("sarvam", "invalid_sample_rate", "Sarvam TTS sample rate must be one of 8000, 16000, 22050, 24000, 32000, 44100 or 48000.", 400);
    const pace = Number(request.pace ?? 1); if (!Number.isFinite(pace) || pace < 0.5 || pace > 2) throw new ProviderError("sarvam", "invalid_pace", "Sarvam TTS pace must be between 0.5 and 2.0.", 400);
    const started = Date.now();
    const response = await fetch("https://api.sarvam.ai/text-to-speech", { method: "POST", headers: { "api-subscription-key": requiredSarvamKey(), "Content-Type": "application/json" }, body: JSON.stringify({ text, language_code: languageCode, model, speaker, speech_sample_rate: sampleRate, output_audio_codec: codec, pace, temperature: 0.6 }), cache: "no-store" });
    const data = await response.json().catch(() => ({})) as { audios?: string[]; request_id?: string | null; error?: { code?: string; message?: string } };
    const latencyMs = Date.now() - started;
    if (!response.ok || !data.audios?.[0]) throw new ProviderError("sarvam", data.error?.code || `http_${response.status}`, data.error?.message || `Sarvam TTS returned HTTP ${response.status}`, response.status === 401 || response.status === 403 ? 502 : response.status, { upstreamStatus: response.status });
    const audioContent = data.audios[0];
    if (request.deferUsage) void recordUsage({ provider: "sarvam", operation: "text_to_speech", units: text.length, unitType: "characters", latencyMs, status: "success" }).catch(() => undefined);
    else await recordUsage({ provider: "sarvam", operation: "text_to_speech", units: text.length, unitType: "characters", latencyMs, status: "success" });
    return { audioContent, contentType: codec === "mp3" ? "audio/mpeg" : `audio/${codec}`, latencyMs, provider: "sarvam", model, speaker, languageCode, sampleRate, codec, characters: text.length, durationSeconds: null, requestId: data.request_id ?? null };
  }

  async stream(request: TtsRequest): Promise<TtsStreamResult> {
    const text = request.text.trim();
    if (!text || text.length > 2500) throw new ProviderError("sarvam", "invalid_text", "Sarvam TTS text must contain 1 to 2,500 characters.", 400);
    const model = request.model || process.env.SARVAM_TTS_MODEL?.trim() || "bulbul:v4-flash";
    const requestedSpeaker = request.speaker?.trim() || process.env.SARVAM_TTS_SPEAKER?.trim() || "shubh_enhi_ads";
    const speaker = model === "bulbul:v4-flash" ? (v4SpeakerAliases[requestedSpeaker] || requestedSpeaker) : requestedSpeaker;
    const languageCode = request.languageCode?.trim() || process.env.SARVAM_TTS_LANGUAGE_CODE?.trim() || "hi-IN";
    const sampleRate = Number(request.sampleRate || process.env.SARVAM_TTS_SAMPLE_RATE || 16000);
    const codec = (request.codec || process.env.SARVAM_TTS_AUDIO_CODEC?.trim() || "mp3").toLowerCase();
    if (![8000, 16000, 22050, 24000].includes(sampleRate)) throw new ProviderError("sarvam", "invalid_sample_rate", "Sarvam streaming TTS sample rate must be 8000, 16000, 22050 or 24000 Hz.", 400);
    const pace = Number(request.pace ?? 1); if (!Number.isFinite(pace) || pace < 0.5 || pace > 2) throw new ProviderError("sarvam", "invalid_pace", "Sarvam TTS pace must be between 0.5 and 2.0.", 400);
    const started = Date.now();
    const response = await fetch("https://api.sarvam.ai/text-to-speech/stream", { method: "POST", headers: { "api-subscription-key": requiredSarvamKey(), "Content-Type": "application/json" }, body: JSON.stringify({ text, language_code: languageCode, model, speaker, speech_sample_rate: sampleRate, output_audio_codec: codec, pace, temperature: 0.6 }), cache: "no-store" });
    const latencyMs = Date.now() - started;
    if (!response.ok || !response.body) {
      const data = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string } };
      const rateLimitHeaders = Object.fromEntries([...response.headers.entries()].filter(([name]) => name.toLowerCase().includes("ratelimit") || name.toLowerCase() === "retry-after"));
      const retryValue = rateLimitHeaders["retry-after"];
      const retryAfterMs = retryValue ? (Number.isFinite(Number(retryValue)) ? Number(retryValue) * 1000 : Math.max(0, Date.parse(retryValue) - Date.now())) : undefined;
      const status = response.status === 429 ? 429 : response.status === 401 || response.status === 403 ? 502 : response.status >= 500 ? 503 : 502;
      throw new ProviderError("sarvam", data.error?.code || `http_${response.status}`, data.error?.message || `Sarvam streaming TTS returned HTTP ${response.status}`, status, { upstreamStatus: response.status, retryAfterMs, rateLimitHeaders, attempts: 1 });
    }
    if (request.deferUsage) void recordUsage({ provider: "sarvam", operation: "text_to_speech_stream", units: text.length, unitType: "characters", latencyMs, status: "success" }).catch(() => undefined);
    else await recordUsage({ provider: "sarvam", operation: "text_to_speech_stream", units: text.length, unitType: "characters", latencyMs, status: "success" });
    return { body: response.body, contentType: codec === "mp3" ? "audio/mpeg" : codec === "mulaw" ? "audio/mulaw" : codec === "linear16" ? "audio/pcm" : `audio/${codec}`, latencyMs, model, speaker, languageCode, sampleRate, codec, characters: text.length, requestId: response.headers.get("x-request-id") };
  }
}

export function getTtsProvider(): TtsProvider { return new SarvamTtsProvider(); }
