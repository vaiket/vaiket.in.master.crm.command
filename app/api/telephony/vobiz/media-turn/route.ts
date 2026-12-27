import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { respondWithGroq, transcribeWithGroq } from "../../../../../lib/ai/providers";
import { getTtsProvider } from "../../../../../lib/ai/tts";

export const runtime = "nodejs";
export const maxDuration = 120;

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;
type AgentConfig = { id: string; name: string; active: boolean; system_prompt: string; master_instructions: string | null; language: string; voice: string | null; voice_name: string | null; greeting: string | null; conversation_goal: string | null; conversation_rules: string[] | null; capture_transcript: boolean | null; allow_interruptions: boolean | null };
type ConversationMessage = { sender: string; content: string };
type TurnBody = { audio?: string; callId?: string; agentId?: string; conversationId?: string; greeting?: boolean; simulate?: boolean; streamAudio?: boolean; preload?: boolean; cleanup?: boolean; aiRetryAttempts?: number };
const AGENT_CACHE_TTL_MS = 60000;
const CONTEXT_CACHE_TTL_MS = 10 * 60 * 1000;
const agentCache = new Map<string, { expiresAt: number; value: AgentConfig }>();
const agentInflight = new Map<string, Promise<AgentConfig | null>>();
const contextCache = new Map<string, { expiresAt: number; value: ConversationMessage[] }>();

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
  const { data } = await admin.from("conversation_messages").select("sender,content").eq("conversation_id", conversationId).order("created_at", { ascending: true }).limit(30);
  const value = (data ?? []) as ConversationMessage[];
  contextCache.set(conversationId, { expiresAt: Date.now() + CONTEXT_CACHE_TTL_MS, value });
  return value;
}

function rememberMessages(conversationId: string, additions: ConversationMessage[]) {
  const current = contextCache.get(conversationId)?.value ?? [];
  contextCache.set(conversationId, { expiresAt: Date.now() + CONTEXT_CACHE_TTL_MS, value: [...current, ...additions].slice(-30) });
}

function languageCodeFor(language: string) {
  return ({ english: "en-IN", hindi: "hi-IN", hinglish: "hi-IN", marathi: "mr-IN", tamil: "ta-IN", telugu: "te-IN", kannada: "kn-IN", bengali: "bn-IN", gujarati: "gu-IN", malayalam: "ml-IN", punjabi: "pa-IN", odia: "od-IN" } as Record<string, string>)[String(language || "").trim().toLowerCase()] || language || process.env.SARVAM_TTS_LANGUAGE_CODE || "en-IN";
}

function sarvamCostInr(characters: number, model: string) {
  const defaultRate = model === "bulbul:v3" ? 3 : 2;
  const rate = Number(process.env.SARVAM_TTS_INR_PER_1000_CHARS ?? defaultRate);
  return Math.max(0, characters * (Number.isFinite(rate) ? rate : defaultRate) / 1000);
}

async function streamGreeting(input: { admin: Admin; agent: AgentConfig; callId: string; conversationId: string; text: string; routeStarted: number; agentLoadMs: number }) {
  const { admin, agent, callId, conversationId, text, routeStarted, agentLoadMs } = input;
  const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" as const : "bulbul:v4-flash" as const;
  const tts = await getTtsProvider().stream({ text, languageCode: languageCodeFor(agent.language), speaker: agent.voice_name || agent.voice || undefined, sampleRate: 8000, model, codec: "mulaw", deferUsage: true });
  if (tts.codec !== "mulaw" || tts.sampleRate !== 8000 || !tts.contentType.includes("mulaw")) throw new Error("Sarvam greeting must be 8 kHz μ-law audio.");
  const latency = { totalMs: Date.now() - routeStarted, agentLoadMs, sttMs: null, llmMs: null, llmFirstTokenMs: null, ttsMs: tts.latencyMs, contextLoadMs: null, firstAudioByteMs: null, streaming: 1 };
  try {
    await persistTurn(admin, { callId, conversationId, agent, text: "", responseText: text, language: null, greeting: true, provider: "sarvam-tts-http-stream" });
    await persistLatencyAndCost(admin, { callId, conversationId, agentId: agent.id, latency, sttCostUsd: 0, llmCostUsd: 0, sarvamCost: sarvamCostInr(text.length, model), sarvamCurrency: "INR", sttSeconds: 0, promptTokens: 0, completionTokens: 0, ttsCharacters: text.length });
  } catch (error) {
    await tts.body.cancel().catch(() => undefined);
    throw error;
  }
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
  await admin.from("conversations").update({ last_message_at: new Date().toISOString(), status: "open" }).eq("id", conversationId);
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
  await admin.from("conversations").update({ last_message_at: new Date().toISOString(), status: "open" }).eq("id", conversationId);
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
  admin: Admin; agent: AgentConfig; callId: string; conversationId: string; messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  text: string; language: string | null; sttMs: number; sttCostUsd: number; sttSeconds: number; agentLoadMs: number; contextLoadMs: number; routeStarted: number; aiRetryAttempts: number;
}) {
  const { admin, agent, callId, conversationId, messages, text, language, sttMs, sttCostUsd, sttSeconds, agentLoadMs, contextLoadMs, routeStarted, aiRetryAttempts } = input;
  const customerPersistence = agent.capture_transcript === false ? Promise.resolve() : (async () => {
    const [message, event] = await Promise.all([
      admin.from("conversation_messages").insert({ conversation_id: conversationId, sender: "customer", content: text, provider: "groq-whisper", external_id: callId }),
      admin.from("call_events").insert({ event_type: "vobiz.transcript", payload: { CallUUID: callId, conversationId, speaker: "customer", text, language } }),
    ]);
    if (message.error || event.error) throw new Error("Could not persist customer transcript.");
    rememberMessages(conversationId, [{ sender: "customer", content: text }]);
  })();
  void customerPersistence.catch(() => undefined);
  const answer = await respondWithGroq(messages, "openai/gpt-oss-20b", { deferUsage: true, maxAttempts: aiRetryAttempts });
  const responseText = answer.text.trim();
  if (!responseText) throw new Error("The AI returned an empty response.");
  const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" as const : "bulbul:v4-flash" as const;
  const tts = await getTtsProvider().stream({
    text: responseText, languageCode: languageCodeFor(agent.language), speaker: agent.voice_name || agent.voice || undefined,
    sampleRate: 8000, model, codec: "mulaw", deferUsage: true,
  });
  if (tts.codec !== "mulaw" || tts.sampleRate !== 8000 || !tts.contentType.includes("mulaw")) {
    await tts.body.cancel().catch(() => undefined);
    throw new Error("Sarvam reply must be 8 kHz μ-law audio.");
  }
  try {
    await customerPersistence;
    await persistAssistant(admin, { callId, conversationId, agent, responseText, provider: "groq-gpt-oss-20b-sarvam-http-stream" });
    const latency: Record<string, number | null> = {
      totalMs: Date.now() - routeStarted, agentLoadMs, sttMs, llmMs: answer.latencyMs,
      llmFirstTokenMs: answer.firstTokenLatencyMs, ttsMs: tts.latencyMs, contextLoadMs, firstAudioByteMs: null,
    };
    latency.pipelineOverheadMs = Math.max(0, Number(latency.totalMs) - sttMs - answer.latencyMs - tts.latencyMs);
    await persistLatencyAndCost(admin, {
      callId, conversationId, agentId: agent.id, latency, sttCostUsd,
      llmCostUsd: answer.costUsd, sarvamCost: sarvamCostInr(responseText.length, model), sarvamCurrency: "INR",
      sttSeconds, promptTokens: answer.usage?.prompt_tokens ?? 0, completionTokens: answer.usage?.completion_tokens ?? 0,
      ttsCharacters: responseText.length,
    });
  } catch (error) {
    await tts.body.cancel().catch(() => undefined);
    throw error;
  }
  return new Response(tts.body, {
    headers: {
      "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "x-vobiz-audio-codec": "mulaw",
      "x-vobiz-sample-rate": "8000", "x-vobiz-latency": Buffer.from(JSON.stringify({
        totalMs: Date.now() - routeStarted, agentLoadMs, sttMs, llmMs: answer.latencyMs,
        llmFirstTokenMs: answer.firstTokenLatencyMs, ttsMs: tts.latencyMs, contextLoadMs, firstAudioByteMs: null, streaming: 1,
      })).toString("base64url"), "x-vobiz-allow-interruptions": String(agent.allow_interruptions !== false),
    },
  });
}
export async function POST(request: Request) {
  const routeStarted = Date.now();
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const body = await request.json().catch(() => null) as TurnBody | null;
  if (!body?.callId || !body.agentId || (!body.greeting && !body.audio && !body.preload && !body.cleanup) || (body.audio?.length ?? 0) > 10_000_000) return NextResponse.json({ error: "Invalid media turn." }, { status: 400 });
  if (body.cleanup && body.conversationId) {
    contextCache.delete(body.conversationId);
    return NextResponse.json({ cleaned: true });
  }
  if (body.simulate) {
    if (process.env.VOBIZ_MEDIA_SIMULATION !== "true") return NextResponse.json({ error: "Media simulation is disabled." }, { status: 403 });
    const bytes = await readFile(`${process.cwd()}/test-audio/sarvam-stream-8khz.wav`);
    return NextResponse.json({ transcript: "Simulated caller audio", response: "Simulated AI response", audio: bytes.toString("base64"), simulated: true });
  }

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "CRM database is unavailable." }, { status: 503 });
  const { agent, loadMs: agentLoadMs } = await loadAgent(admin, body.agentId);
  const aiRetryAttempts = Math.max(1, Math.min(2, Math.floor(Number(body.aiRetryAttempts ?? process.env.VOBIZ_AI_RETRY_ATTEMPTS ?? 1)) || 1));
  if (!agent) return NextResponse.json({ error: "The selected AI agent is unavailable." }, { status: 404 });
  if (body.preload) {
    if (!body.conversationId) return NextResponse.json({ error: "Conversation ID is required for call preloading." }, { status: 400 });
    await loadConversationContext(admin, body.conversationId);
    return NextResponse.json({ preloaded: true, agentCached: true, contextCached: true, ttsMode: "http_stream" });
  }

  try {
    let text = "";
    let transcribedLanguage: string | null = null;
    let sttMs: number | null = null;
    let sttCostUsd = 0;
    let sttSeconds = 0;
    const contextStarted = Date.now();
    const historyPromise = body.conversationId ? loadConversationContext(admin, body.conversationId) : Promise.resolve([] as ConversationMessage[]);
    if (body.greeting) {
      const responseText = agent.greeting?.trim() || "Hello, I'm calling from Vaiket. How can I help you today?";
      const model = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" as const : "bulbul:v4-flash" as const;
      if (body.streamAudio) {
        if (!body.conversationId) return NextResponse.json({ error: "Conversation ID is required for streamed greeting audio." }, { status: 400 });
        return await streamGreeting({ admin, agent, callId: body.callId, conversationId: body.conversationId, text: responseText, routeStarted, agentLoadMs });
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
    const sttPrompt = process.env.VOBIZ_STT_PROMPT?.trim() || `${agent.name}; Vaiket; Vaiket ReVibe; seller profile; seller registration; refurbished laptops; product listing; GST; PAN; verification. This is a Hindi and Hinglish phone call. Transcribe exactly what the caller says, preserving English business terms in English. Do not summarize or translate.`;
    const transcribed = await transcribeWithGroq(audioFile, agent.language || undefined, { deferUsage: true, prompt: sttPrompt, model: process.env.VOBIZ_GROQ_STT_MODEL?.trim() || "whisper-large-v3" });
    text = transcribed.text.trim();
    transcribedLanguage = transcribed.language;
    sttMs = transcribed.latencyMs;
    sttCostUsd = transcribed.costUsd;
    sttSeconds = transcribed.duration ?? 0;
    if (!text) {
      if (body.conversationId) await admin.from("call_events").insert({ event_type: "vobiz.stt_no_speech", payload: { CallUUID: body.callId, conversationId: body.conversationId, sttMs, audioBytes: audioBytes.length } });
      return NextResponse.json({ error: "No speech was detected.", latency: { sttMs } }, { status: 422 });
    }
    const knowledgeResult = await admin.rpc("retrieve_agent_knowledge", { p_agent_id: agent.id, p_query: text, p_max_sources: 8 });
    const contextLoadMs = Date.now() - contextStarted;
    if (knowledgeResult.error) return NextResponse.json({ error: "Agent knowledge retrieval failed." }, { status: 503 });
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
    if (body.streamAudio && body.conversationId) {
      return await streamLlmReply({ admin, agent, callId: body.callId, conversationId: body.conversationId, messages, text, language: transcribedLanguage, sttMs: sttMs ?? 0, sttCostUsd, sttSeconds, agentLoadMs, contextLoadMs, routeStarted, aiRetryAttempts });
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
    return NextResponse.json({ error: error instanceof Error ? error.message : "AI media turn failed." }, { status: 502 });
  }
}
