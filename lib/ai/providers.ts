import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createAdminClient } from "../supabase/admin";
import { reserveAiBudget, settleAiBudget } from "./budget";
import { ProviderError } from "./provider-error";
export { ProviderError } from "./provider-error";

function providerErrorPayload(raw: string) {
  let parsed: { error?: { message?: string; type?: string; code?: string } } = {};
  try { parsed = JSON.parse(raw) as typeof parsed; } catch { /* non-JSON edge responses are handled below */ }
  const edgeCode = raw.match(/error\s*code\s*:\s*(\d{4})/i)?.[1];
  if (edgeCode === "1010") return { code: "cloudflare_1010", type: "edge_block", message: "Groq’s edge rejected this server request (Cloudflare error 1010) before normal API authentication. Check the server’s HTTP client fingerprint or contact Groq with the response Ray ID." };
  return { code: parsed.error?.code, type: parsed.error?.type, message: parsed.error?.message };
}

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
type GroqUsage = { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };

async function storeProviderUsage(input: Parameters<typeof recordUsage>[0], defer: boolean) {
  if (defer) { void recordUsage(input).catch(() => undefined); return; }
  await recordUsage(input);
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new ProviderError(name, "missing_credentials", `${name} is not configured on the server.`);
  return value;
}

export async function recordUsage(input: {
  provider: "groq" | "openai" | "google-chirp" | "sarvam";
  operation: string;
  units: number;
  unitType: string;
  latencyMs: number;
  status: "success" | "error" | "blocked";
  errorCode?: string;
  costUsd?: number;
}) {
  const admin = createAdminClient();
  if (!admin) { console.error("CRM usage tracking unavailable: admin client is not configured."); return; }
  const { error } = await admin.from("integration_usage").insert({
    provider: input.provider,
    operation: input.operation,
    units: input.units,
    unit_type: input.unitType,
    cost_usd: input.costUsd ?? 0,
    latency_ms: input.latencyMs,
    status: input.status,
    error_code: input.errorCode ?? null,
  });
  if (error) console.error("CRM usage tracking write failed.");
}

export async function transcribeWithGroq(file: File, language?: string, options: { deferUsage?: boolean; prompt?: string; model?: string; onRequest?: () => void; signal?: AbortSignal } = {}) {
  const started = Date.now();
  const key = required("GROQ_API_KEY");
  const model = options.model?.trim() || process.env.VOBIZ_GROQ_STT_MODEL?.trim() || process.env.GROQ_STT_MODEL?.trim() || "whisper-large-v3-turbo";
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(await file.arrayBuffer())], { type: file.type || "audio/webm" }), file.name || "microphone.webm");
  form.append("model", model);
  form.append("response_format", "verbose_json");
  const languageName = language?.trim().toLowerCase();
  const languageAliases: Record<string, string> = {
    arabic: "ar", bengali: "bn", chinese: "zh", dutch: "nl", english: "en", farsi: "fa", french: "fr",
    german: "de", gujarati: "gu", hebrew: "he", hindi: "hi", hinglish: "hi", indonesian: "id", italian: "it",
    japanese: "ja", kannada: "kn", korean: "ko", malayalam: "ml", marathi: "mr", nepali: "ne", norwegian: "no",
    persian: "fa", polish: "pl", portuguese: "pt", punjabi: "pa", russian: "ru", spanish: "es", swahili: "sw",
    swedish: "sv", tamil: "ta", telugu: "te", thai: "th", turkish: "tr", ukrainian: "uk", urdu: "ur", vietnamese: "vi",
  };
  if (languageName && languageName !== "auto") {
    const normalizedLanguage = languageName.split(/[-_(]/, 1)[0];
    const languageCode = languageAliases[normalizedLanguage] ?? (normalizedLanguage.length <= 3 ? normalizedLanguage : undefined);
    if (languageCode) form.append("language", languageCode);
  }
  if (options.prompt?.trim()) form.append("prompt", options.prompt.trim().slice(0, 900));
  form.append("temperature", "0");
  const reservation = await reserveAiBudget("groq", "speech_to_text", Number(process.env.AI_STT_RESERVE_USD ?? 0.5));
  let billedUsd = reservation.estimateUsd; let succeeded = false;
  try {
  options.onRequest?.();
  const timeoutMs = Math.max(1000, Math.min(120000, Number(process.env.VOBIZ_GROQ_STT_TIMEOUT_MS ?? 30000) || 30000));
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  let response: Response;
  try {
    response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "User-Agent": "vaiket-ai-agent-studio/1.0" }, body: form, cache: "no-store", signal });
  } catch {
    if (timeoutSignal.aborted) throw new ProviderError("groq", "stt_timeout", "Groq transcription timed out.", 504);
    if (options.signal?.aborted) throw new ProviderError("groq", "stt_cancelled", "Groq transcription was cancelled.", 499);
    throw new ProviderError("groq", "stt_network_error", "Groq transcription could not reach the provider.", 503);
  }
  let raw: string;
  try { raw = await response.text(); }
  catch {
    if (timeoutSignal.aborted) throw new ProviderError("groq", "stt_timeout", "Groq transcription timed out.", 504);
    if (options.signal?.aborted) throw new ProviderError("groq", "stt_cancelled", "Groq transcription was cancelled.", 499);
    throw new ProviderError("groq", "stt_network_error", "Groq transcription response could not be read.", 503);
  }
  let data: { text?: string; language?: string; duration?: number; error?: { message?: string; type?: string; code?: string } } = {};
  try { data = JSON.parse(raw) as typeof data; } catch { /* preserve meaningful edge failures below */ }
  const providerError = providerErrorPayload(raw);
  const latencyMs = Date.now() - started;
  if (!response.ok || typeof data.text !== "string") {
    const rateLimitHeaders = Object.fromEntries([...response.headers.entries()].filter(([name]) => name.toLowerCase().includes("ratelimit") || name.toLowerCase() === "retry-after"));
    const retryAfterMs = parseRetryAfter(rateLimitHeaders["retry-after"]);
    const status = response.status === 429 ? 429 : response.status === 401 || response.status === 403 ? 502 : response.status >= 500 ? 503 : 502;
    throw new ProviderError("groq", providerError.code || data.error?.code || providerError.type || data.error?.type || `http_${response.status}`, providerError.message || data.error?.message || `Groq STT returned HTTP ${response.status}`, status, { upstreamStatus: response.status, retryAfterMs, rateLimitHeaders, attempts: 1 });
  }
  const defaultSttRate = model.includes("turbo") ? process.env.GROQ_STT_TURBO_USD_PER_HOUR ?? 0.04 : process.env.GROQ_STT_LARGE_USD_PER_HOUR ?? 0.111;
  const sttRatePerHour = Number(process.env.GROQ_STT_COST_USD_PER_HOUR ?? defaultSttRate);
  const costUsd = Number.isFinite(data.duration) && Number(data.duration) > 0
    ? Math.max(0, Number(data.duration) * (Number.isFinite(sttRatePerHour) ? sttRatePerHour : 0) / 3600)
    : reservation.estimateUsd;
  billedUsd = costUsd; succeeded = true;
  await storeProviderUsage({ provider: "groq", operation: "speech_to_text", units: data.duration || 0, unitType: "audio_seconds", latencyMs, status: "success", costUsd }, options.deferUsage === true);
  return { text: data.text, language: data.language ?? null, duration: data.duration ?? null, latencyMs, model, costUsd };
  } finally { await settleAiBudget(reservation, billedUsd, succeeded); }
}

export async function respondWithOpenAI(messages: ChatMessage[], model?: string) {
  const started = Date.now();
  const key = required("OPENAI_API_KEY");
  const selectedModel = model || process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini";
  const reservation = await reserveAiBudget("openai", "conversation_response", Number(process.env.AI_OPENAI_RESERVE_USD ?? 1));
  let billedUsd = reservation.estimateUsd; let succeeded = false;
  try {
  const response = await fetch("https://api.openai.com/v1/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: selectedModel, messages, temperature: 0.3, max_completion_tokens: 400 }), cache: "no-store" });
  const data = await response.json().catch(() => ({})) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string; type?: string } };
  const latencyMs = Date.now() - started;
  if (!response.ok || typeof data.choices?.[0]?.message?.content !== "string") throw new ProviderError("openai", data.error?.type || "request_failed", data.error?.message || `OpenAI returned HTTP ${response.status}`, response.status === 401 ? 502 : 503);
  const inputRate = Number(process.env.AI_OPENAI_INPUT_USD_PER_MILLION ?? 0.15);
  const outputRate = Number(process.env.AI_OPENAI_OUTPUT_USD_PER_MILLION ?? 0.6);
  billedUsd = data.usage && Number.isFinite(data.usage.prompt_tokens) && Number.isFinite(data.usage.completion_tokens)
    ? ((data.usage.prompt_tokens ?? 0) * inputRate + (data.usage.completion_tokens ?? 0) * outputRate) / 1_000_000
    : reservation.estimateUsd;
  succeeded = true;
  await recordUsage({ provider: "openai", operation: "conversation_response", units: (data.usage?.prompt_tokens || 0) + (data.usage?.completion_tokens || 0), unitType: "tokens", latencyMs, status: "success", costUsd: billedUsd });
  return { text: data.choices[0].message.content, latencyMs, model: selectedModel, usage: data.usage ?? null };
  } finally { await settleAiBudget(reservation, billedUsd, succeeded); }
}

export async function respondWithGroq(messages: ChatMessage[], model?: string, options: { deferUsage?: boolean; maxAttempts?: number; signal?: AbortSignal; onDelta?: (delta: string) => void; onRequest?: () => void; onFirstToken?: () => void } = {}): Promise<{ text: string; latencyMs: number; firstTokenLatencyMs: number; model: string; usage: GroqUsage | null; finishReason: string | null; rateLimitHeaders: Record<string, string>; costUsd: number }> {
  const started = Date.now();
  const key = required("GROQ_API_KEY");
  const requestedModel = model || process.env.GROQ_LLM_MODEL?.trim() || "openai/gpt-oss-20b";
  const selectedModel = requestedModel === "gpt-oss-20b" ? "openai/gpt-oss-20b" : requestedModel === "gpt-oss-120b" ? "openai/gpt-oss-120b" : requestedModel;
  const requestBody = { model: selectedModel, messages, temperature: 0.3, max_completion_tokens: 300, reasoning_effort: "low", stream: true, stream_options: { include_usage: true } };
  const configuredAttempts = Number(process.env.GROQ_LLM_MAX_ATTEMPTS ?? 2);
  const maxAttempts = Math.max(1, Math.min(3, Math.floor(options.maxAttempts ?? configuredAttempts) || 1));
  const reservation = await reserveAiBudget("groq", "conversation_response", Number(process.env.AI_GROQ_LLM_RESERVE_USD ?? 0.1) * maxAttempts);
  const timeoutMs = Math.max(1000, Math.min(120000, Number(process.env.VOBIZ_GROQ_LLM_TIMEOUT_MS ?? 30000) || 30000));
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  let billedUsd = reservation.estimateUsd; let succeeded = false;
  try {
  let attempts = 0;
  while (attempts < maxAttempts) {
    attempts += 1;
    options.onRequest?.();
    let response: Response;
    try {
      response = await fetch("https://api.groq.com/openai/v1/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "User-Agent": "vaiket-ai-agent-studio/1.0" }, body: JSON.stringify(requestBody), cache: "no-store", signal });
    } catch {
      if (timeoutSignal.aborted) throw new ProviderError("groq", "llm_timeout", "Groq response timed out.", 504, { attempts });
      if (options.signal?.aborted) throw new ProviderError("groq", "llm_cancelled", "Groq response was cancelled.", 499, { attempts });
      throw new ProviderError("groq", "request_failed", "Groq request could not be completed.", 503, { attempts });
    }
    const rateLimitHeaders = Object.fromEntries([...response.headers.entries()].filter(([name]) => name.toLowerCase().includes("ratelimit") || name.toLowerCase() === "retry-after"));
    if (!response.ok || !response.body) {
      let raw: string;
      try { raw = await response.text(); }
      catch {
        const details = { upstreamStatus: response.status, rateLimitHeaders, attempts };
        if (timeoutSignal.aborted) throw new ProviderError("groq", "llm_timeout", "Groq response timed out.", 504, details);
        if (options.signal?.aborted) throw new ProviderError("groq", "llm_cancelled", "Groq response was cancelled.", 499, details);
        throw new ProviderError("groq", "request_failed", "Groq error response could not be read.", 503, details);
      }
      let data: { error?: { message?: string; type?: string; code?: string } } = {};
      try { data = JSON.parse(raw) as typeof data; } catch { /* preserve meaningful edge failures below */ }
      const providerError = providerErrorPayload(raw);
      const retryAfterMs = parseRetryAfter(rateLimitHeaders["retry-after"]);
      const temporary = response.status === 408 || response.status === 429 || response.status >= 500;
      if (temporary && attempts < maxAttempts && (retryAfterMs === undefined || retryAfterMs <= 5000)) {
        await new Promise((resolve) => setTimeout(resolve, retryAfterMs ?? 250 * 2 ** (attempts - 1)));
        continue;
      }
      const outwardStatus = response.status === 429 ? 429 : response.status >= 500 ? 503 : 502;
      throw new ProviderError("groq", providerError.code || data.error?.code || providerError.type || data.error?.type || `http_${response.status}`, providerError.message || data.error?.message || `Groq LLM returned HTTP ${response.status}`, outwardStatus, { upstreamStatus: response.status, retryAfterMs, rateLimitHeaders, attempts });
    }
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ""; let text = ""; let usage: GroqUsage | null = null; let finishReason: string | null = null; let firstTokenLatencyMs: number | null = null;
    const consume = (payload: string) => {
      if (!payload || payload === "[DONE]") return;
      let chunk: { choices?: Array<{ delta?: { content?: string; reasoning_content?: string }; finish_reason?: string }>; usage?: GroqUsage; error?: { message?: string; code?: string; type?: string } };
      try { chunk = JSON.parse(payload) as typeof chunk; }
      catch { throw new ProviderError("groq", "invalid_stream_event", "Groq returned an unreadable streaming event.", 503, { upstreamStatus: 200, rateLimitHeaders, attempts }); }
      if (chunk.error) throw new ProviderError("groq", chunk.error.code || chunk.error.type || "stream_provider_error", chunk.error.message || "Groq returned an error inside its stream.", 503, { upstreamStatus: 200, rateLimitHeaders, attempts });
      const choice = chunk.choices?.[0]; const token = choice?.delta?.content || choice?.delta?.reasoning_content || ""; if (token && firstTokenLatencyMs === null) { firstTokenLatencyMs = Date.now() - started; options.onFirstToken?.(); } const delta = choice?.delta?.content || ""; text += delta; if (delta) options.onDelta?.(delta); if (choice?.finish_reason) finishReason = choice.finish_reason; if (chunk.usage) usage = chunk.usage;
    };
    const consumeEvent = (event: string) => {
      const payload = event.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
      if (payload) consume(payload);
    };
    const drainEvents = () => {
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        consumeEvent(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");
      }
      if (buffer.length > 1_048_576) throw new ProviderError("groq", "stream_event_too_large", "Groq returned an oversized streaming event.", 503, { upstreamStatus: 200, rateLimitHeaders, attempts });
    };
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        buffer = buffer.replace(/\r\n|\r(?=.)/g, "\n");
        drainEvents();
      }
      buffer += decoder.decode();
      buffer = buffer.replace(/\r\n?/g, "\n");
      drainEvents();
      if (buffer.trim()) consumeEvent(buffer);
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      if (timeoutSignal.aborted) throw new ProviderError("groq", "llm_timeout", "Groq response timed out.", 504, { upstreamStatus: 200, rateLimitHeaders, attempts });
      if (options.signal?.aborted) throw new ProviderError("groq", "llm_cancelled", "Groq response was cancelled.", 499, { upstreamStatus: 200, rateLimitHeaders, attempts });
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("groq", "stream_interrupted", "Groq closed the response stream before completion.", 503, { upstreamStatus: 200, rateLimitHeaders, attempts });
    }
    const latencyMs = Date.now() - started;
    if (!text) throw new ProviderError("groq", "empty_response", "Groq LLM returned an empty response.", 503, { upstreamStatus: 200, rateLimitHeaders, attempts });
    const usageValue = usage as GroqUsage | null;
    const inputRate = Number(process.env.GROQ_GPT_OSS_20B_INPUT_USD_PER_MILLION ?? 0.17);
    const outputRate = Number(process.env.GROQ_GPT_OSS_20B_OUTPUT_USD_PER_MILLION ?? 0.36);
    const costUsd = usageValue && Number.isFinite(usageValue.prompt_tokens) && Number.isFinite(usageValue.completion_tokens)
      ? ((usageValue.prompt_tokens ?? 0) * (Number.isFinite(inputRate) ? inputRate : 0) + (usageValue.completion_tokens ?? 0) * (Number.isFinite(outputRate) ? outputRate : 0)) / 1_000_000
      : reservation.estimateUsd;
    billedUsd = attempts > 1 ? reservation.estimateUsd : costUsd; succeeded = true;
    await storeProviderUsage({ provider: "groq", operation: "conversation_response", units: usageValue?.total_tokens || 0, unitType: "tokens", latencyMs, status: "success", costUsd }, options.deferUsage === true);
    return { text, latencyMs, firstTokenLatencyMs: firstTokenLatencyMs ?? latencyMs, model: selectedModel, usage, finishReason, rateLimitHeaders, costUsd };
  }
  throw new ProviderError("groq", "retry_exhausted", "Groq LLM temporary failure after bounded retries.", 503, { attempts: maxAttempts });
  } finally { await settleAiBudget(reservation, billedUsd, succeeded); }
}

function parseRetryAfter(value: string | undefined) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function base64Url(value: string | Buffer) {
  return Buffer.from(value).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function googleAccessToken() {
  const configured = required("GOOGLE_APPLICATION_CREDENTIALS");
  let raw = configured;
  if (!configured.trim().startsWith("{")) raw = await readFile(configured, "utf8");
  const credentials = JSON.parse(raw) as { client_email?: string; private_key?: string; token_uri?: string };
  if (!credentials.client_email || !credentials.private_key) throw new ProviderError("google-chirp", "invalid_credentials", "Google service-account credentials are incomplete.");
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(JSON.stringify({ iss: credentials.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud: credentials.token_uri || "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const signature = base64Url(signer.sign(credentials.private_key.replace(/\\n/g, "\n")));
  const tokenResponse = await fetch(credentials.token_uri || "https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claim}.${signature}` }) });
  const token = await tokenResponse.json().catch(() => ({})) as { access_token?: string; error?: string };
  if (!tokenResponse.ok || !token.access_token) throw new ProviderError("google-chirp", token.error || "oauth_failed", `Google OAuth token request failed with HTTP ${tokenResponse.status}`, 502);
  return token.access_token;
}

export async function synthesizeWithGoogle(text: string) {
  if (!text.trim() || text.length > 2500) throw new ProviderError("google-chirp", "invalid_text", "Google TTS text must contain 1 to 2,500 characters.", 400);
  const started = Date.now();
  const project = required("GOOGLE_CLOUD_PROJECT_ID");
  const voiceName = required("GOOGLE_TTS_VOICE_NAME");
  const languageCode = process.env.GOOGLE_TTS_LANGUAGE_CODE?.trim() || "en-IN";
  const token = await googleAccessToken();
  const reservation = await reserveAiBudget("google-chirp", "text_to_speech", Number(process.env.AI_GOOGLE_TTS_RESERVE_USD ?? 0.1));
  let succeeded = false;
  try {
  const response = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "x-goog-user-project": project }, body: JSON.stringify({ input: { text }, voice: { languageCode, name: voiceName }, audioConfig: { audioEncoding: process.env.GOOGLE_TTS_AUDIO_ENCODING?.trim() || "MP3", sampleRateHertz: Number(process.env.GOOGLE_TTS_SAMPLE_RATE || 16000) } }), cache: "no-store" });
  const data = await response.json().catch(() => ({})) as { audioContent?: string; error?: { message?: string; status?: string } };
  const latencyMs = Date.now() - started;
  if (!response.ok || !data.audioContent) throw new ProviderError("google-chirp", data.error?.status || "request_failed", data.error?.message || `Google TTS returned HTTP ${response.status}`, response.status === 401 || response.status === 403 ? 502 : 503);
  succeeded = true;
  await recordUsage({ provider: "google-chirp", operation: "text_to_speech", units: text.length, unitType: "characters", latencyMs, status: "success", costUsd: reservation.estimateUsd });
  return { audioContent: data.audioContent, contentType: "audio/mpeg", latencyMs, voiceName, languageCode };
  } finally { await settleAiBudget(reservation, reservation.estimateUsd, succeeded); }
}

export function providerStatus() {
  return { groq: Boolean(process.env.GROQ_API_KEY), groqLlm: Boolean(process.env.GROQ_API_KEY), openai: Boolean(process.env.OPENAI_API_KEY), sarvam: Boolean(process.env.SARVAM_API_KEY) };
}
