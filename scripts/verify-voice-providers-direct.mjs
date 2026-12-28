// Bounded provider checks using only synthetic audio/text. No CRM or call API.
import { readFile } from "node:fs/promises";
import { config } from "dotenv";
import { SarvamLiveTtsSession } from "../lib/ai/sarvam-live-tts.ts";
import { resolveSarvamSpeaker } from "../lib/ai/tts.ts";

config({ path: ".env.local", quiet: true });
const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" : "bulbul:v4-flash";
const speaker = resolveSarvamSpeaker(model, process.env.SARVAM_TTS_SPEAKER);
const groqKey = process.env.GROQ_API_KEY?.trim();
const sarvamKey = process.env.SARVAM_API_KEY?.trim();
const results = {};
const syntheticGreeting = "नमस्ते, मैं वैकेट से बोल रही हूँ।";
const bounded = async (response, maxBytes = 512_000) => {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = []; let size = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.length;
    if (size > maxBytes) { await reader.cancel(); throw new Error("response_too_large"); }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks);
};
const errorCode = async response => {
  const raw = await response.text().catch(() => "");
  try { const parsed = JSON.parse(raw); return String(parsed?.error?.code || parsed?.error?.type || parsed?.code || `http_${response.status}`).slice(0, 80); }
  catch { return `http_${response.status}`; }
};
async function check(name, fn) {
  const start = Date.now();
  try { const result = await fn(); results[name] = { ok: true, elapsedMs: Date.now() - start, ...result }; }
  catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    results[name] = { ok: false, elapsedMs: Date.now() - start,
      error: /^[a-z0-9_:-]{1,80}$/i.test(message) ? message : (error instanceof Error ? error.name : "unknown") };
  }
}
if (!groqKey || !sarvamKey) throw new Error("Local Groq and Sarvam credentials are required.");

await check("groqModels", async () => {
  const response = await fetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${groqKey}` }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(await errorCode(response));
  const data = await response.json();
  const models = new Set((data.data ?? []).map(item => item.id));
  const chatAvailable = models.has("openai/gpt-oss-20b");
  const sttAvailable = models.has(process.env.VOBIZ_GROQ_STT_MODEL?.trim() || "whisper-large-v3");
  if (!chatAvailable || !sttAvailable) throw new Error("required_model_missing");
  return { chatAvailable, sttAvailable };
});

async function checkStt(name, fixture, language) {
  await check(name, async () => {
  const wav = await readFile(fixture);
  const form = new FormData();
  form.append("file", new Blob([wav], { type: "audio/wav" }), "synthetic.wav");
  form.append("model", process.env.VOBIZ_GROQ_STT_MODEL?.trim() || "whisper-large-v3");
  form.append("response_format", "verbose_json");
  form.append("language", language);
  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${groqKey}` }, body: form, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(await errorCode(response));
  const data = await response.json();
  if (!data.text?.trim()) throw new Error("empty_transcript");
  return { transcriptPresent: true, language: String(data.language ?? "unknown"), audioBytes: wav.length };
  });
}
await checkStt("groqSttHinglish", "test-audio/female-hinglish-16khz.wav", "hi");
await checkStt("groqSttHindi", "test-audio/male-hindi-16khz.wav", "hi");
await checkStt("groqSttEnglish", "test-audio/male-english-16khz.wav", "en");

await check("groqLlm", async () => {
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", { method: "POST",
    headers: { Authorization: `Bearer ${groqKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "openai/gpt-oss-20b", messages: [
      { role: "system", content: "Reply in one short Hindi sentence." },
      { role: "user", content: "Please confirm you can hear this synthetic test." },
    ], stream: true, temperature: 0.3, max_completion_tokens: 80, reasoning_effort: "low" }), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(await errorCode(response));
  const raw = new TextDecoder().decode(await bounded(response, 256_000));
  let chars = 0;
  for (const line of raw.split(/\r?\n/)) if (line.startsWith("data:")) {
    const payload = line.slice(5).trim(); if (!payload || payload === "[DONE]") continue;
    const event = JSON.parse(payload);
    if (event.error) throw new Error(String(event.error.code || event.error.type || "stream_error").slice(0, 80));
    chars += event.choices?.[0]?.delta?.content?.length ?? 0;
  }
  if (!chars) throw new Error("empty_stream");
  return { responseChars: chars };
});

await check("sarvamHttpStream", async () => {
  const response = await fetch("https://api.sarvam.ai/text-to-speech/stream", { method: "POST",
    headers: { "api-subscription-key": sarvamKey, "Content-Type": "application/json" },
    body: JSON.stringify({ text: syntheticGreeting, language_code: "hi-IN", model, speaker,
      speech_sample_rate: 8000, output_audio_codec: "mulaw", pace: 1, temperature: 0.6 }),
    signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(await errorCode(response));
  const contentType = response.headers.get("content-type") ?? "";
  const audio = await bounded(response);
  if (!audio.length || contentType.includes("json")) throw new Error("invalid_audio_stream");
  return { model, speaker, contentType, audioBytes: audio.length };
});

await check("sarvamWebSocket", async () => {
  let audioBytes = 0;
  const abort = AbortSignal.timeout(30_000);
  const session = await SarvamLiveTtsSession.open({ model, languageCode: "hi-IN", speaker,
    onAudio: audio => { audioBytes += audio.length; }, signal: abort });
  try { session.sendText(syntheticGreeting); await session.flush(); }
  finally { session.close(); }
  if (!audioBytes) throw new Error("empty_audio");
  return { model, speaker, audioBytes };
});

console.log(JSON.stringify(results));
if (Object.values(results).some(value => !value.ok)) process.exitCode = 1;
