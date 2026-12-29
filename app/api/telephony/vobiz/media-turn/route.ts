import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { recordUsage, respondWithGroq, transcribeWithGroq } from "../../../../../lib/ai/providers";
import { getTtsProvider, resolveSarvamSpeaker } from "../../../../../lib/ai/tts";
import { acquireSarvamCall, closeSarvamCall } from "../../../../../lib/ai/sarvam-call-pool";
import { createVoiceAudioStream } from "../../../../../lib/ai/voice-audio-stream";
import { rateLimit } from "../../../../../lib/server/rate-limit";
import { reserveAiBudget, sarvamCostUsd, settleAiBudget, withAiBudgetActor } from "../../../../../lib/ai/budget";
import { deliverVoiceTurns, enqueueVoiceTurn, stableVoiceTurnId, voiceTurnSpoolStats } from "../../../../../lib/telephony/voice-turn-spool";
import { voiceNowMs, voiceTraceDurations, type VoiceTrace } from "../../../../../lib/telephony/voice-trace";
import { voiceAudioQueueSnapshot } from "../../../../../lib/ai/voice-audio-stream";
import { voiceFailure, voiceStageEvent } from "../../../../../lib/ai/voice-diagnostics";
import { ProviderError } from "../../../../../lib/ai/provider-error";

export const runtime = "nodejs";
export const maxDuration = 120;

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;
type AgentConfig = { id: string; name: string; active: boolean; system_prompt: string; master_instructions: string | null; language: string; voice: string | null; voice_name: string | null; greeting: string | null; conversation_goal: string | null; conversation_rules: string[] | null; capture_transcript: boolean | null; allow_interruptions: boolean | null };
type ConversationMessage = { sender: string; content: string };
type TurnBody = { audio?: string; callId?: string; agentId?: string; conversationId?: string; turnId?: string; edgeTrace?: { lastSpeechFrame?: number; endOfTurn?: number }; greeting?: boolean; simulate?: boolean; streamAudio?: boolean; preload?: boolean; cleanup?: boolean; aiRetryAttempts?: number };
function logVoiceStage(turnId: string, stage: string, outcome: "started" | "completed" | "failed", started: number, metrics: Record<string, number> = {}) {
  console.log(JSON.stringify(voiceStageEvent(turnId, stage, outcome, Date.now() - started, metrics)));
}
let turnDeliveryStarted = false;
function scheduleTurnDelivery() {
  if (!turnDeliveryStarted) {
    turnDeliveryStarted = true;
    const timer = setInterval(() => { void drainVoiceTurnSpool(); }, 30_000);
    timer.unref?.();
    const queueTimer = setInterval(() => console.log(JSON.stringify({ event: "voice_audio_queue_metrics", ...voiceAudioQueueSnapshot() })), 30_000);
    queueTimer.unref?.();
  }
  void drainVoiceTurnSpool();
}
async function drainVoiceTurnSpool() {
  try {
    const delivery = await deliverVoiceTurns();
    const spool = await voiceTurnSpoolStats();
    console.log(JSON.stringify({ event: "voice_turn_spool_metrics", ...delivery, ...spool }));
  } catch { console.error("Voice turn spool scan failed."); }
}
const AGENT_CACHE_TTL_MS = 60000;
const CONTEXT_CACHE_TTL_MS = 10 * 60 * 1000;
const agentCache = new Map<string, { expiresAt: number; value: AgentConfig }>();
const agentInflight = new Map<string, Promise<AgentConfig | null>>();
const contextCache = new Map<string, { expiresAt: number; value: ConversationMessage[] }>();
function evictExpiredAndOldest<T>(cache: Map<string, { expiresAt: number; value: T }>, maxEntries: number) {
  const now = Date.now();
  for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);
  while (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
}

function authorized(request: Request) {
  const expected = process.env.VOBIZ_EDGE_SECRET ?? "";
  const supplied = request.headers.get("x-vobiz-edge-secret") ?? "";
  if (!expected || supplied.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

async function loadAgent(admin: Admin, agentId: string) {
  const cached = agentCache.get(agentId);
  if (cached && cached.expiresAt > Date.now()) return { agent: cached.value, loadMs: 0 };
  let pending = agentInflight.get(agentId);
  const started = Date.now();
  if (!pending) {
    pending = (async () => {
      const { data, error } = await admin.from("ai_agents")
        .select("id,name,active,system_prompt,master_instructions,language,voice,voice_name,greeting,conversation_goal,conversation_rules,capture_transcript,allow_interruptions")
        .eq("id", agentId).single();
      if (error || !data?.active) return null;
      const value = data as AgentConfig;
      agentCache.set(agentId, { expiresAt: Date.now() + AGENT_CACHE_TTL_MS, value });
      evictExpiredAndOldest(agentCache, 100);
      return value;
    })();
    agentInflight.set(agentId, pending);
  }
  const agent = await pending;
  if (agentInflight.get(agentId) === pending) agentInflight.delete(agentId);
  return { agent, loadMs: Date.now() - started };
}

async function loadConversationContext(admin: Admin, conversationId: string) {
  const cached = contextCache.get(conversationId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const { data, error } = await admin.from("conversation_messages").select("sender,content").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(30);
  if (error) throw new Error("Conversation context could not be loaded.");
  const value = ((data ?? []) as ConversationMessage[]).reverse();
  contextCache.set(conversationId, { expiresAt: Date.now() + CONTEXT_CACHE_TTL_MS, value });
  evictExpiredAndOldest(contextCache, 200);
  return value;
}

function rememberMessages(conversationId: string, additions: ConversationMessage[]) {
  const current = contextCache.get(conversationId)?.value ?? [];
  contextCache.set(conversationId, { expiresAt: Date.now() + CONTEXT_CACHE_TTL_MS, value: [...current, ...additions].slice(-30) });
  evictExpiredAndOldest(contextCache, 200);
}

function languageCodeFor(language: string) {
  return ({ english: "en-IN", hindi: "hi-IN", hinglish: "hi-IN", marathi: "mr-IN", tamil: "ta-IN", telugu: "te-IN", kannada: "kn-IN", bengali: "bn-IN", gujarati: "gu-IN", malayalam: "ml-IN", punjabi: "pa-IN", odia: "od-IN" } as Record<string, string>)[String(language || "").trim().toLowerCase()] || language || process.env.SARVAM_TTS_LANGUAGE_CODE || "en-IN";
}

function sarvamCostInr(characters: number, model: string) {
  const defaultRate = model === "bulbul:v3" ? 3 : 2;
  const rate = Number(process.env.SARVAM_TTS_INR_PER_1000_CHARS ?? defaultRate);
  return Math.max(0, characters * (Number.isFinite(rate) ? rate : defaultRate) / 1000);
}

async function streamGreeting(input: { agent: AgentConfig; callId: string; conversationId: string; turnId: string; text: string; routeStarted: number; agentLoadMs: number }) {
  const { agent, callId, conversationId, turnId, text, routeStarted, agentLoadMs } = input;
  const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" as const : "bulbul:v4-flash" as const;
  const ttsStarted = Date.now();
  logVoiceStage(turnId, "greeting_tts", "started", ttsStarted, { textCharacters: text.length });
  const tts = await getTtsProvider().stream({ text, languageCode: languageCodeFor(agent.language), speaker: agent.voice_name || agent.voice || undefined, sampleRate: 8000, model, codec: "mulaw", deferUsage: true });
  if (tts.codec !== "mulaw" || tts.sampleRate !== 8000 || !tts.contentType.includes("mulaw")) throw new Error("Sarvam greeting must be 8 kHz μ-law audio.");
  logVoiceStage(turnId, "greeting_tts", "completed", ttsStarted);
  const latency = { totalMs: Date.now() - routeStarted, agentLoadMs, sttMs: null, llmMs: null, llmFirstTokenMs: null, ttsMs: tts.latencyMs, contextLoadMs: null, firstAudioByteMs: null, streaming: 1 };
  const persistence = enqueueVoiceTurn({ id: turnId, kind: "assistant", callId, conversationId, text: agent.capture_transcript === false ? "" : text,
    greeting: true, captureTranscript: agent.capture_transcript !== false, provider: "sarvam-tts-http-stream",
    latency, cost: { sttSeconds: 0, sttUsd: 0, llmUsd: 0, sarvamInr: sarvamCostInr(text.length, model), promptTokens: 0, completionTokens: 0, ttsCharacters: text.length } });
  try { await persistence; scheduleTurnDelivery(); rememberMessages(conversationId, [{ sender: "ai", content: text }]); }
  catch (error) { await tts.body.cancel().catch(() => undefined); throw error; }
  logVoiceStage(turnId, "transcript_spool", "completed", routeStarted);
  return new Response(tts.body, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "x-vobiz-audio-codec": "mulaw", "x-vobiz-sample-rate": "8000", "x-vobiz-latency": Buffer.from(JSON.stringify(latency)).toString("base64url"), "x-vobiz-allow-interruptions": String(agent.allow_interruptions !== false) } });
}

function transcriptEvents(callId: string, conversationId: string, text: string, responseText: string, language: string | null, greeting: boolean) {
  if (greeting) return [{ event_type: "vobiz.transcript", payload: { CallUUID: callId, conversationId, speaker: "agent", text: responseText } }];
  return [
    { event_type: "vobiz.transcript", payload: { CallUUID: callId, conversationId, speaker: "customer", text, language } },
    { event_type: "vobiz.transcript", payload: { CallUUID: callId, conversationId, speaker: "agent", text: responseText } },
  ];
}

async function persistTurn(admin: Admin, input: { callId: string; conversationId: string; agent: AgentConfig; text: string; responseText: string; language: string | null; greeting: boolean; provider: string }) {
  const { callId, conversationId, agent, text, responseText, language, greeting, provider } = input;
  if (agent.capture_transcript !== false) {
    const messageRows = greeting
      ? [{ conversation_id: conversationId, sender: "ai", content: responseText, provider, external_id: callId }]
      : [
        { conversation_id: conversationId, sender: "customer", content: text, provider: "groq-whisper", external_id: callId },
        { conversation_id: conversationId, sender: "ai", content: responseText, provider, external_id: callId },
      ];
    const [messages, events] = await Promise.all([
      admin.from("conversation_messages").insert(messageRows),
      admin.from("call_events").insert(transcriptEvents(callId, conversationId, text, responseText, language, greeting)),
    ]);
    if (messages.error || events.error) throw new Error("Could not persist the live call transcript.");
    rememberMessages(conversationId, greeting ? [{ sender: "ai", content: responseText }] : [{ sender: "customer", content: text }, { sender: "ai", content: responseText }]);
  }
  const updated = await admin.from("conversations").update({ last_message_at: new Date().toISOString() }).eq("id", conversationId);
  if (updated.error) throw new Error("Conversation activity could not be persisted.");
}

async function persistAssistant(admin: Admin, input: { callId: string; conversationId: string; agent: AgentConfig; responseText: string; provider: string }) {
  const { callId, conversationId, agent, responseText, provider } = input;
  if (agent.capture_transcript !== false) {
    const [message, event] = await Promise.all([
      admin.from("conversation_messages").insert({ conversation_id: conversationId, sender: "ai", content: responseText, provider, external_id: callId }),
      admin.from("call_events").insert({ event_type: "vobiz.transcript", payload: { CallUUID: callId, conversationId, speaker: "agent", text: responseText } }),
    ]);
    if (message.error || event.error) throw new Error("Could not persist AI transcript.");
    rememberMessages(conversationId, [{ sender: "ai", content: responseText }]);
  }
  const updated = await admin.from("conversations").update({ last_message_at: new Date().toISOString() }).eq("id", conversationId);
  if (updated.error) throw new Error("Conversation activity could not be persisted.");
}

async function persistLatencyAndCost(admin: Admin, input: { callId: string; conversationId: string; agentId: string; latency: Record<string, number | null>; sttCostUsd: number; llmCostUsd: number; sarvamCost: number; sarvamCurrency: "INR"; sttSeconds: number; promptTokens: number; completionTokens: number; ttsCharacters: number }) {
  const { callId, conversationId, agentId, latency, sttCostUsd, llmCostUsd, sarvamCost, sarvamCurrency, sttSeconds, promptTokens, completionTokens, ttsCharacters } = input;
  const { data: started } = await admin.from("call_events").select("call_history_id").eq("event_type", "vobiz.call_started").filter("payload->>CallUUID", "eq", callId).maybeSingle();
  await admin.from("call_events").insert([
    { call_history_id: started?.call_history_id ?? null, event_type: "vobiz.ai_latency", payload: { CallUUID: callId, conversationId, agentId, model: "openai/gpt-oss-20b", ...latency } },
    { call_history_id: started?.call_history_id ?? null, event_type: "vobiz.ai_cost", payload: { CallUUID: callId, conversationId, stt: { audioSeconds: sttSeconds, costUsd: sttCostUsd }, llm: { inputTokens: promptTokens, outputTokens: completionTokens, costUsd: llmCostUsd }, tts: { characters: ttsCharacters, currency: sarvamCurrency, cost: sarvamCost }, groqTotalUsd: sttCostUsd + llmCostUsd, sarvamTotalInr: sarvamCost, pricingBasis: "configured or public pay-as-you-go estimate" } },
  ]);
}

async function streamLlmReply(input: {
  agent: AgentConfig; callId: string; conversationId: string; turnId: string; messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  text: string; language: string | null; sttMs: number; sttCostUsd: number; sttSeconds: number; agentLoadMs: number; contextLoadMs: number; routeStarted: number; aiRetryAttempts: number; signal: AbortSignal; trace: VoiceTrace;
}) {
  const { agent, callId, conversationId, turnId, messages, text, language, sttMs, sttCostUsd, sttSeconds, agentLoadMs, contextLoadMs, routeStarted, aiRetryAttempts, signal, trace } = input;
  const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" as const : "bulbul:v4-flash" as const;
  const customerPersistence = agent.capture_transcript === false ? Promise.resolve() : enqueueVoiceTurn({
    id: stableVoiceTurnId(turnId, "customer"), kind: "customer", callId, conversationId, text,
    language, captureTranscript: true, provider: "groq-whisper" });
  void customerPersistence.catch(() => undefined);
  rememberMessages(conversationId, [{ sender: "customer", content: text }]);
  const reservation = await reserveAiBudget("sarvam", "text_to_speech_stream", sarvamCostUsd(2500, model) * 1.5);
  const streamStarted = Date.now();
  let assistantQueued = false;
  let ttsFailedBeforeAudio = false;
  let wsAudioReady = false;
  let completedAnswer: Awaited<ReturnType<typeof respondWithGroq>> | null = null;
  let assistantPersistence: Promise<void> | null = null;
  const persistAnswer = (answer: Awaited<ReturnType<typeof respondWithGroq>>, provider: string) => {
    if (assistantPersistence) return assistantPersistence;
    assistantPersistence = (async () => {
      const responseText = answer.text.trim();
      if (!responseText) throw new Error("The AI returned an empty response.");
      await enqueueVoiceTurn({ id: stableVoiceTurnId(turnId, "assistant"), kind: "assistant", callId, conversationId,
        text: agent.capture_transcript === false ? "" : responseText, captureTranscript: agent.capture_transcript !== false, provider,
        latency: { totalMs: Date.now() - routeStarted, agentLoadMs, llmMs: answer.latencyMs,
          ttsMs: null, contextLoadMs,
          firstTtsPhraseMs: trace.firstTtsPhrase ? trace.firstTtsPhrase - (trace.endOfTurn ?? trace.sttRequest) : null,
          firstAudioByteMs: trace.firstAudio ? trace.firstAudio - (trace.endOfTurn ?? trace.sttRequest) : null,
          ...voiceTraceDurations(trace) }, trace,
        cost: { sttSeconds, sttUsd: sttCostUsd, llmUsd: answer.costUsd, sarvamInr: sarvamCostInr(responseText.length, model),
          promptTokens: answer.usage?.prompt_tokens ?? 0, completionTokens: answer.usage?.completion_tokens ?? 0, ttsCharacters: responseText.length } });
      assistantQueued = true;
      rememberMessages(conversationId, [{ sender: "ai", content: responseText }]);
      scheduleTurnDelivery();
      logVoiceStage(turnId, "transcript_spool", "completed", routeStarted);
    })();
    return assistantPersistence;
  };
  let audio: Awaited<ReturnType<typeof createVoiceAudioStream<Awaited<ReturnType<typeof respondWithGroq>>>>>;
  try {
    audio = await createVoiceAudioStream({
      signal,
      openTts: async (onAudio, ttsSignal) => {
        const started = Date.now();
        logVoiceStage(turnId, "tts_connect", "started", started);
        try {
          const session = await acquireSarvamCall({ callId, model,
            languageCode: languageCodeFor(agent.language), speaker: resolveSarvamSpeaker(model, agent.voice_name || agent.voice || undefined),
          }, onAudio, ttsSignal);
          logVoiceStage(turnId, "tts_connect", "completed", started);
          return session;
        } catch (error) { logVoiceStage(turnId, "tts_connect", "failed", started); throw error; }
      },
      runLlm: (onDelta, llmSignal) => respondWithGroq(messages, "openai/gpt-oss-20b", { deferUsage: true, maxAttempts: aiRetryAttempts,
        onDelta, signal: llmSignal, onRequest: () => { trace.llmRequest = voiceNowMs(); logVoiceStage(turnId, "llm_request", "started", routeStarted); },
        onFirstToken: () => { if (!trace.llmFirstToken) trace.llmFirstToken = voiceNowMs(); logVoiceStage(turnId, "llm_first_token", "completed", routeStarted); } }),
      onTrace: stage => { if (stage === "first_tts_phrase") trace.firstTtsPhrase = voiceNowMs(); else trace.firstAudio = voiceNowMs(); logVoiceStage(turnId, stage, "completed", routeStarted); },
      onFailure: (error, stage) => {
        if (stage === "tts" && !trace.firstAudio) ttsFailedBeforeAudio = true;
        console.error(JSON.stringify({ level: "error", event: "vobiz_audio_stream_failed", turnId, ...voiceFailure(error, stage) }));
      },
      onLlmComplete: async answer => {
        const responseText = answer.text.trim();
        if (!responseText) throw new Error("The AI returned an empty response.");
        completedAnswer = answer;
        logVoiceStage(turnId, "llm_response", "completed", routeStarted, { responseCharacters: responseText.length });
        if (wsAudioReady && !ttsFailedBeforeAudio) await persistAnswer(answer, "groq-gpt-oss-20b-sarvam-ws");
      },
      onLlmPartial: async partial => {
        if (ttsFailedBeforeAudio || assistantQueued || agent.capture_transcript === false) return;
        await enqueueVoiceTurn({ id: stableVoiceTurnId(turnId, "assistant"), kind: "assistant", callId, conversationId,
          text: partial, captureTranscript: true, provider: "groq-gpt-oss-20b-sarvam-ws-partial" });
        assistantQueued = true;
        scheduleTurnDelivery();
      },
    });
  } catch (error) {
    await settleAiBudget(reservation, 0, false);
    const policyFailure = error instanceof ProviderError && (error.code.startsWith("ai_budget_") || error.code === "ai_spending_disabled");
    if (!ttsFailedBeforeAudio || trace.firstAudio || signal.aborted || policyFailure) throw error;
    logVoiceStage(turnId, "tts_http_fallback", "started", Date.now());
    const answer = completedAnswer ?? await respondWithGroq(messages, "openai/gpt-oss-20b", { deferUsage: true, maxAttempts: 1, signal,
      onRequest: () => logVoiceStage(turnId, "llm_fallback_request", "started", routeStarted) });
    const responseText = answer.text.trim();
    if (!completedAnswer) logVoiceStage(turnId, "llm_fallback_response", "completed", routeStarted, { responseCharacters: responseText.length });
    if (!responseText || responseText.length > 2500) throw new ProviderError("sarvam", "tts_fallback_text_limit", "HTTP fallback text is outside the supported length.", 503);
    if (signal.aborted) throw new ProviderError("sarvam", "tts_cancelled", "Voice turn was cancelled.", 499);
    const tts = await getTtsProvider().stream({ text: responseText, languageCode: languageCodeFor(agent.language),
      speaker: agent.voice_name || agent.voice || undefined, sampleRate: 8000, model, codec: "mulaw", deferUsage: true, signal });
    const reader = tts.body.getReader();
    let first: ReadableStreamReadResult<Uint8Array>;
    try { first = await reader.read(); }
    catch (failure) { await reader.cancel().catch(() => undefined); throw failure; }
    if (first.done || !first.value?.byteLength) {
      await reader.cancel().catch(() => undefined);
      throw new ProviderError("sarvam", "tts_empty_audio", "HTTP fallback produced no audio.", 503);
    }
    if (signal.aborted) { await reader.cancel().catch(() => undefined); throw new ProviderError("sarvam", "tts_cancelled", "Voice turn was cancelled.", 499); }
    trace.firstAudio = voiceNowMs();
    logVoiceStage(turnId, "tts_http_fallback", "completed", routeStarted, { firstAudioBytes: first.value.byteLength });
    try { await persistAnswer(answer, "groq-gpt-oss-20b-sarvam-http-fallback"); await customerPersistence; scheduleTurnDelivery(); }
    catch (failure) { await reader.cancel().catch(() => undefined); throw failure; }
    let firstChunk: Uint8Array | null = first.value;
    let deliveredBytes = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (firstChunk) { deliveredBytes += firstChunk.byteLength; controller.enqueue(firstChunk); firstChunk = null; return; }
          const chunk = await reader.read();
          if (chunk.done) { controller.close(); reader.releaseLock(); logVoiceStage(turnId, "tts_http_fallback_delivery", "completed", routeStarted, { deliveredAudioBytes: deliveredBytes }); }
          else { deliveredBytes += chunk.value.byteLength; controller.enqueue(chunk.value); }
        } catch (failure) { logVoiceStage(turnId, "tts_http_fallback_delivery", "failed", routeStarted, { deliveredAudioBytes: deliveredBytes }); controller.error(failure); }
      },
      async cancel() { await reader.cancel().catch(() => undefined); logVoiceStage(turnId, "tts_http_fallback_delivery", "completed", routeStarted, { deliveredAudioBytes: deliveredBytes }); },
    }, new ByteLengthQueuingStrategy({ highWaterMark: 0 }));
    return new Response(body, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store",
      "x-vobiz-audio-codec": "mulaw", "x-vobiz-sample-rate": "8000",
      "x-vobiz-allow-interruptions": String(agent.allow_interruptions !== false),
      "x-vobiz-latency": Buffer.from(JSON.stringify({ totalMs: Date.now() - routeStarted, agentLoadMs,
        llmMs: answer.latencyMs, ttsMs: tts.latencyMs, contextLoadMs, ...voiceTraceDurations(trace), trace, streaming: 1, fallback: 1 })).toString("base64url") } });
  }
  wsAudioReady = true;
  try {
    if (completedAnswer) await persistAnswer(completedAnswer, "groq-gpt-oss-20b-sarvam-ws");
    await customerPersistence;
    scheduleTurnDelivery();
  }
  catch (error) { audio.cancel(); await settleAiBudget(reservation, 0, false); throw error; }
  void audio.completion.then(async answer => {
    await settleAiBudget(reservation, sarvamCostUsd(answer.text.length, model), true);
    void recordUsage({ provider: "sarvam", operation: "text_to_speech_stream", units: answer.text.length, unitType: "characters",
      latencyMs: Date.now() - streamStarted, status: "success", costUsd: sarvamCostUsd(answer.text.length, model) }).catch(() => undefined);
  }, async () => { await settleAiBudget(reservation, 0, false); });
  return new Response(audio.body, {
    headers: {
      "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "x-vobiz-audio-codec": "mulaw",
      "x-vobiz-sample-rate": "8000", "x-vobiz-latency": Buffer.from(JSON.stringify({
        totalMs: Date.now() - routeStarted, agentLoadMs, llmMs: null,
        ttsMs: null, contextLoadMs, ...voiceTraceDurations(trace), trace, streaming: 1,
      })).toString("base64url"), "x-vobiz-allow-interruptions": String(agent.allow_interruptions !== false),
    },
  });
}
export async function POST(request: Request) {
  const routeStarted = Date.now();
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const parsedBody = await readJsonBody(request, 12_000_000);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as (TurnBody & { callId: string; agentId: string }) | null;
  if (!body?.callId || !body.agentId || (!body.greeting && !body.audio && !body.preload && !body.cleanup) || (body.audio?.length ?? 0) > 10_000_000) return NextResponse.json({ error: "Invalid media turn." }, { status: 400 });
  const turnId = body.turnId && /^[0-9a-f-]{36}$/i.test(body.turnId) ? body.turnId : randomUUID();
  logVoiceStage(turnId, "media_turn", "started", routeStarted);
  const trace: VoiceTrace = {};
  const now = voiceNowMs();
  for (const stage of ["lastSpeechFrame", "endOfTurn"] as const) {
    const value = body.edgeTrace?.[stage];
    if (typeof value === "number" && Number.isFinite(value) && value > now - 300_000 && value <= now + 5_000) trace[stage] = value;
  }
  const limited = rateLimit(`media:${body.callId}`, 120);
  if (limited) return limited;
  if (body.cleanup && body.conversationId) {
    contextCache.delete(body.conversationId);
    closeSarvamCall(body.callId);
    return NextResponse.json({ cleaned: true });
  }
  if (body.simulate) {
    if (process.env.VOBIZ_MEDIA_SIMULATION !== "true") return NextResponse.json({ error: "Media simulation is disabled." }, { status: 403 });
    const bytes = await readFile(`${process.cwd()}/test-audio/sarvam-stream-8khz.wav`);
    return NextResponse.json({ transcript: "Simulated caller audio", response: "Simulated AI response", audio: bytes.toString("base64"), simulated: true });
  }

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "CRM database is unavailable." }, { status: 503 });
  let budgetActor: string | null = null;
  if (body.conversationId) {
    const { data: attempt, error: attemptError } = await admin.from("call_attempts").select("created_by").eq("conversation_id", body.conversationId).maybeSingle();
    if (attemptError) return NextResponse.json({ error: "Call ownership could not be verified." }, { status: 503 });
    budgetActor = attempt?.created_by ?? null;
  }
  return withAiBudgetActor(budgetActor, async () => {
  const { agent, loadMs: agentLoadMs } = await loadAgent(admin, body.agentId);
  logVoiceStage(turnId, "agent_load", agent ? "completed" : "failed", routeStarted, { loadMs: agentLoadMs });
  const aiRetryAttempts = Math.max(1, Math.min(2, Math.floor(Number(body.aiRetryAttempts ?? process.env.VOBIZ_AI_RETRY_ATTEMPTS ?? 1)) || 1));
  if (!agent) return NextResponse.json({ error: "The selected AI agent is unavailable." }, { status: 404 });
  if (body.preload) {
    if (!body.conversationId) return NextResponse.json({ error: "Conversation ID is required for call preloading." }, { status: 400 });
    await loadConversationContext(admin, body.conversationId);
    return NextResponse.json({ preloaded: true, agentCached: true, contextCached: true, ttsMode: "http_stream" });
  }

  let stage = body.greeting ? "greeting_tts" : "stt";
  try {
    let text = "";
    let transcribedLanguage: string | null = null;
    let sttMs: number | null = null;
    let sttCostUsd = 0;
    let sttSeconds = 0;
    const contextStarted = Date.now();
    const historyPromise = body.conversationId ? loadConversationContext(admin, body.conversationId) : Promise.resolve([] as ConversationMessage[]);
    void historyPromise.catch(() => undefined);
    if (body.greeting) {
      const responseText = agent.greeting?.trim() || "Hello, I'm calling from Vaiket. How can I help you today?";
      const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" as const : "bulbul:v4-flash" as const;
      if (body.streamAudio) {
        if (!body.conversationId) return NextResponse.json({ error: "Conversation ID is required for streamed greeting audio." }, { status: 400 });
        return await streamGreeting({ agent, callId: body.callId, conversationId: body.conversationId, turnId, text: responseText, routeStarted, agentLoadMs });
      }
      const tts = await getTtsProvider().synthesize({ text: responseText, languageCode: languageCodeFor(agent.language), speaker: agent.voice_name || agent.voice || undefined, sampleRate: 24000, model, deferUsage: true });
      const latency: Record<string, number | null> = { totalMs: Date.now() - routeStarted, agentLoadMs, sttMs: null, llmMs: null, llmFirstTokenMs: null, ttsMs: tts.latencyMs, contextLoadMs: Date.now() - contextStarted };
      if (body.conversationId) {
        await persistTurn(admin, { callId: body.callId, conversationId: body.conversationId, agent, text: "", responseText, language: null, greeting: true, provider: body.streamAudio ? "sarvam-tts-stream" : "sarvam-tts" });
        await persistLatencyAndCost(admin, { callId: body.callId, conversationId: body.conversationId, agentId: agent.id, latency, sttCostUsd: 0, llmCostUsd: 0, sarvamCost: sarvamCostInr(responseText.length, model), sarvamCurrency: "INR", sttSeconds: 0, promptTokens: 0, completionTokens: 0, ttsCharacters: responseText.length });
      }
      if (!("audioContent" in tts)) return NextResponse.json({ error: "TTS audio is unavailable." }, { status: 502 });
      return NextResponse.json({ response: responseText, audio: tts.audioContent, audioCodec: tts.codec, sampleRate: tts.sampleRate, contentType: tts.contentType, allowInterruptions: agent.allow_interruptions !== false, latency });
    }

    const historyBeforeStt = await historyPromise;
    const audioBytes = Buffer.from(body.audio!, "base64");
    const audioFile = new File([audioBytes], "caller.wav", { type: "audio/wav" });
    const wavSampleRate = audioBytes.length >= 44 && audioBytes.toString("ascii", 0, 4) === "RIFF" ? audioBytes.readUInt32LE(24) : 8000;
    const wavChannels = audioBytes.length >= 44 ? audioBytes.readUInt16LE(22) : 1;
    const wavBits = audioBytes.length >= 44 ? audioBytes.readUInt16LE(34) : 16;
    const estimatedAudioSeconds = Math.max(1, Math.min(125, (audioBytes.length - 44) / Math.max(1, wavSampleRate * wavChannels * wavBits / 8)));
    const sttPrompt = process.env.VOBIZ_STT_PROMPT?.trim() || `${agent.name}; Vaiket; Vaiket ReVibe; seller profile; seller registration; refurbished laptops; product listing; GST; PAN; verification. This is a Hindi and Hinglish phone call. Transcribe exactly what the caller says, preserving English business terms in English. Do not summarize or translate.`;
    logVoiceStage(turnId, "stt_request", "started", routeStarted, { wavBytes: audioBytes.length });
    const transcribed = await transcribeWithGroq(audioFile, agent.language || undefined, { deferUsage: true, prompt: sttPrompt, estimatedAudioSeconds,
      model: process.env.VOBIZ_GROQ_STT_MODEL?.trim() || "whisper-large-v3", signal: request.signal, onRequest: () => { trace.sttRequest = voiceNowMs(); } });
    trace.sttComplete = voiceNowMs();
    logVoiceStage(turnId, "stt_response", "completed", routeStarted, { transcriptCharacters: transcribed.text.length, sttMs: transcribed.latencyMs });
    text = transcribed.text.trim();
    transcribedLanguage = transcribed.language;
    sttMs = transcribed.latencyMs;
    sttCostUsd = transcribed.costUsd;
    sttSeconds = transcribed.duration ?? 0;
    if (!text) {
      if (body.conversationId) await admin.from("call_events").insert({ event_type: "vobiz.stt_no_speech", payload: { CallUUID: body.callId, conversationId: body.conversationId, sttMs, audioBytes: audioBytes.length } });
      return NextResponse.json({ error: "No speech was detected.", latency: { sttMs } }, { status: 422 });
    }
    stage = "knowledge";
    logVoiceStage(turnId, "knowledge", "started", routeStarted);
    const knowledgeResult = await admin.rpc("retrieve_agent_knowledge", { p_agent_id: agent.id, p_query: text, p_max_sources: 8 });
    const contextLoadMs = Date.now() - contextStarted;
    if (knowledgeResult.error) {
      logVoiceStage(turnId, "knowledge", "failed", routeStarted);
      return NextResponse.json({ error: "Agent knowledge retrieval failed.", stage: "knowledge", provider: "crm", code: "knowledge_unavailable" }, { status: 503 });
    }
    logVoiceStage(turnId, "knowledge", "completed", routeStarted, { sourceCount: knowledgeResult.data?.length ?? 0 });
    const system = [
      agent.system_prompt,
      agent.master_instructions ? `Mandatory agent instructions:\n${agent.master_instructions}` : "",
      agent.conversation_goal ? `Conversation goal: ${agent.conversation_goal}` : "",
      Array.isArray(agent.conversation_rules) ? `Rules: ${agent.conversation_rules.join("; ")}` : "",
      "Use only the supplied approved agent knowledge for business or policy claims. This is a live phone call. Keep each reply to one or two short sentences (about 45 words maximum). Speak naturally in the caller's Hindi/Hinglish register; use Devanagari for Hindi and keep familiar English product terms in English. Do not use Markdown, headings, bullet lists, or numbering. Never claim the call is recorded unless asked and recording consent is confirmed. Never repeat a clarification question verbatim or ask again for information the caller already supplied. If you do not understand an answer, ask one specific short follow-up. After one failed follow-up, acknowledge what you understood and ask only for the missing detail, or offer at most two concrete choices or ask whether the caller wants to end the call.",
    ].filter(Boolean).join("\n\n");
    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [{ role: "system", content: system || "You are a concise, helpful phone assistant." }];
    for (const message of historyBeforeStt) {
      if (message.sender === "customer") messages.push({ role: "user", content: message.content });
      else if (message.sender === "ai" || message.sender === "agent") messages.push({ role: "assistant", content: message.content });
    }
    if (knowledgeResult.data?.length) messages[0].content += `\n\nApproved knowledge:\n${knowledgeResult.data.map((row: { source_type: string; title: string; content: string }) => `[${row.source_type}] ${row.title}\n${row.content}`).join("\n\n")}`;
    messages.push({ role: "user", content: text });
    stage = "llm_tts";
    if (body.streamAudio && body.conversationId) {
      return await streamLlmReply({ agent, callId: body.callId, conversationId: body.conversationId, turnId, messages, text, language: transcribedLanguage, sttMs: sttMs ?? 0, sttCostUsd, sttSeconds, agentLoadMs, contextLoadMs, routeStarted, aiRetryAttempts, signal: request.signal, trace });
    }

    const answer = await respondWithGroq(messages, "openai/gpt-oss-20b", { deferUsage: true, maxAttempts: aiRetryAttempts });
    const responseText = answer.text.trim();
    const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" as const : "bulbul:v4-flash" as const;
    const tts = await getTtsProvider().synthesize({ text: responseText, languageCode: languageCodeFor(agent.language), speaker: agent.voice_name || agent.voice || undefined, sampleRate: 24000, model, deferUsage: true });
    const latency: Record<string, number | null> = { totalMs: Date.now() - routeStarted, agentLoadMs, sttMs, llmMs: answer.latencyMs, llmFirstTokenMs: answer.firstTokenLatencyMs, ttsMs: tts.latencyMs, contextLoadMs };
    const persistenceStarted = Date.now();
    if (body.conversationId) {
      await persistTurn(admin, { callId: body.callId, conversationId: body.conversationId, agent, text, responseText, language: transcribedLanguage, greeting: false, provider: "groq-gpt-oss-20b-sarvam-tts" });
      latency.transcriptPersistMs = Date.now() - persistenceStarted;
      latency.totalMs = Date.now() - routeStarted;
      latency.pipelineOverheadMs = Math.max(0, Number(latency.totalMs) - Number(sttMs ?? 0) - answer.latencyMs - tts.latencyMs);
      await persistLatencyAndCost(admin, { callId: body.callId, conversationId: body.conversationId, agentId: agent.id, latency, sttCostUsd, llmCostUsd: answer.costUsd, sarvamCost: sarvamCostInr(responseText.length, model), sarvamCurrency: "INR", sttSeconds, promptTokens: answer.usage?.prompt_tokens ?? 0, completionTokens: answer.usage?.completion_tokens ?? 0, ttsCharacters: responseText.length });
    }
    return NextResponse.json({ transcript: text, response: responseText, audio: tts.audioContent, audioCodec: tts.codec, sampleRate: tts.sampleRate, contentType: tts.contentType, allowInterruptions: agent.allow_interruptions !== false, latency });
  } catch (error) {
    const failure = voiceFailure(error, stage);
    console.error(JSON.stringify({ level: "error", event: "vobiz_media_turn_failed", turnId, elapsedMs: Date.now() - routeStarted, ...failure }));
    return NextResponse.json({ error: "AI media turn failed.", ...failure }, { status: failure.stage === "budget" ? 503 : 502 });
  }
  }, budgetActor && body.conversationId
    ? { callId: body.callId, conversationId: body.conversationId, agentId: body.agentId }
    : undefined);
}
