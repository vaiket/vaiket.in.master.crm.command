// Bounded local provider probe. Uses synthetic text, a mocked budget database, and no call API.
import assert from "node:assert/strict";
import { config } from "dotenv";
import { respondWithGroq } from "../lib/ai/providers.ts";
import { getTtsProvider, resolveSarvamSpeaker } from "../lib/ai/tts.ts";
import { acquireSarvamCall, closeSarvamCall } from "../lib/ai/sarvam-call-pool.ts";
import { createVoiceAudioStream, voiceAudioQueueSnapshot } from "../lib/ai/voice-audio-stream.ts";
import { voiceFailure } from "../lib/ai/voice-diagnostics.ts";

config({ path: ".env.local", quiet: true });
assert.ok(process.env.GROQ_API_KEY?.trim() && process.env.SARVAM_API_KEY?.trim(), "Local provider credentials are required.");
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://synthetic-voice-budget.supabase.invalid";
process.env.SUPABASE_SECRET_KEY = "synthetic-service-role-key";
process.env.AI_SPENDING_ENABLED = "true";
process.env.AI_SPENDING_KILL_SWITCH = "false";
const providerFetch = globalThis.fetch;
globalThis.fetch = (async (input, init) => {
  const url = String(input);
  if (url.includes("synthetic-voice-budget.supabase.invalid")) {
    if (url.includes("crm_reserve_ai_budget")) return new Response(JSON.stringify("00000000-0000-4000-8000-000000000001"), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("crm_settle_ai_budget")) return new Response(null, { status: 204 });
    if (url.includes("integration_usage")) return new Response(null, { status: 201 });
    throw new Error("Unexpected synthetic database request.");
  }
  return providerFetch(input, init);
});

const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" : "bulbul:v4-flash";
const speaker = resolveSarvamSpeaker(model, process.env.SARVAM_TTS_SPEAKER);
const greeting = await getTtsProvider().stream({ text: "नमस्ते, मैं वैकेट से बोल रहा हूँ।", languageCode: "hi-IN", speaker,
  model, sampleRate: 8000, codec: "mulaw", deferUsage: true });
const greetingBytes = Buffer.from(await new Response(greeting.body).arrayBuffer());
assert.ok(greetingBytes.length > 160 && greetingBytes.some(byte => byte !== 0xff), "HTTP greeting has no audible μ-law audio.");

const callId = "synthetic-integrated-conversation";
const prompts = [
  ["Hindi", "कृपया मेरी seller profile के बारे में एक छोटा वाक्य कहें।"],
  ["English", "Please reply in one short English sentence about a seller profile."],
  ["Hinglish", "Seller profile ke next step par ek chhota Hinglish sentence boliye."],
  ["Hindi", "मेरे दस्तावेज़ तैयार हैं, अगला कदम संक्षेप में बताइए।"],
  ["English", "Please briefly confirm the next step for product listing."],
];
const turns = [];
try {
  for (const [language, prompt] of prompts) {
    const before = voiceAudioQueueSnapshot();
    const aborter = new AbortController();
    const timer = setTimeout(() => aborter.abort(), 15000);
    try {
    const stream = await createVoiceAudioStream({
      signal: aborter.signal,
      openTts: (onAudio, signal) => acquireSarvamCall({ callId, model, languageCode: language === "English" ? "en-IN" : "hi-IN", speaker }, onAudio, signal),
      runLlm: (onDelta, signal) => respondWithGroq([
        { role: "system", content: `Reply in one short ${language} sentence. Use only synthetic seller-profile context.` },
        { role: "user", content: prompt },
      ], "openai/gpt-oss-20b", { maxAttempts: 1, deferUsage: true, onDelta, signal }),
      onTrace: stage => console.log(JSON.stringify({ event: "synthetic_voice_trace", language, stage })),
      onFailure: (error, stage) => console.log(JSON.stringify({ event: "synthetic_voice_failure", language, ...voiceFailure(error, stage) })),
    });
    console.log(JSON.stringify({ event: "synthetic_first_audio", language, ...voiceAudioQueueSnapshot() }));
    const audio = Buffer.from(await new Response(stream.body).arrayBuffer());
    await stream.completion;
    const after = voiceAudioQueueSnapshot();
    assert.ok(audio.length > 160 && audio.some(byte => byte !== 0xff), `${language} turn has no audible μ-law audio.`);
    assert.ok(after.producedAudioBytes > before.producedAudioBytes && after.deliveredAudioBytes > before.deliveredAudioBytes);
    assert.ok(after.sentTtsPhrases > before.sentTtsPhrases);
    turns.push({ language, audioBytes: audio.length, ttsPhrases: after.sentTtsPhrases - before.sentTtsPhrases });
    } catch (error) {
      console.log(JSON.stringify({ event: "synthetic_turn_failed", language, ...voiceFailure(error, "llm_tts"), ...voiceAudioQueueSnapshot() }));
      process.exitCode = 1;
      break;
    } finally { clearTimeout(timer); }
  }
  assert.equal(turns.length, prompts.length, "Not all synthetic conversation turns completed.");
  console.log(JSON.stringify({ result: "passed", greetingAudioBytes: greetingBytes.length, turns }));
} finally {
  closeSarvamCall(callId);
  globalThis.fetch = providerFetch;
}
