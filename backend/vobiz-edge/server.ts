import http from "node:http";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { config as loadEnv } from "dotenv";
import { isAbsolute } from "node:path";
import { muLawToPcm } from "../../lib/telephony/pcmu";
import { createIncrementalRecording, deliverPendingRecordingFiles, type IncrementalRecordingWriter } from "../../lib/telephony/recording-spool";
import { voiceNowMs, voiceTraceDurations, type VoiceTrace } from "../../lib/telephony/voice-trace";
import { adaptiveEndpointSilenceMs } from "../../lib/telephony/adaptive-endpoint";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { observeVoiceMetric, voiceMetricSnapshot } from "../../lib/telephony/voice-metrics";

if (process.env.NODE_ENV !== "production") loadEnv({ path: ".env.local" });
if (process.env.NODE_ENV === "production") {
  if (process.versions.node !== "24.13.0" || typeof globalThis.WebSocket !== "function") throw new Error("Node.js 24.13.0 is required.");
  for (const [name, pathname, protocol] of [
    ["VOBIZ_ANSWER_URL", "/api/telephony/vobiz/answer", "https:"],
    ["VOBIZ_STATUS_CALLBACK_URL", "/api/telephony/vobiz/events", "https:"],
    ["VOBIZ_MEDIA_WS_URL", "/ws", "wss:"],
  ]) {
    const url = new URL(process.env[name] ?? "");
    if (url.hostname !== "voice.vaiket.in" || url.pathname !== pathname || url.protocol !== protocol) throw new Error(`${name} must use voice.vaiket.in`);
  }
}

const port = Number(process.env.VOBIZ_EDGE_PORT ?? 8787);
const crmOrigin = process.env.VOBIZ_CRM_INTERNAL_ORIGIN ?? (process.env.NODE_ENV === "production" ? "http://127.0.0.1:5000" : "http://127.0.0.1:3000");
const sessionSecret = process.env.VOBIZ_MEDIA_SECRET ?? process.env.VOBIZ_AUTH_TOKEN ?? "";
const edgeSecret = process.env.VOBIZ_EDGE_SECRET ?? "";
const webhookSecret = process.env.VOBIZ_AUTH_TOKEN ?? "";
const recordingSpoolDir = process.env.VOBIZ_RECORDING_SPOOL_DIR?.trim() || (process.env.NODE_ENV === "production" ? "" : ".runtime/vobiz-recording-spool");
if (!sessionSecret || !edgeSecret) throw new Error("VOBIZ_MEDIA_SECRET and VOBIZ_EDGE_SECRET are required.");
if (!recordingSpoolDir) throw new Error("VOBIZ_RECORDING_SPOOL_DIR is required in production.");
if (process.env.NODE_ENV === "production" && !isAbsolute(recordingSpoolDir)) throw new Error("VOBIZ_RECORDING_SPOOL_DIR must be an absolute persistent path.");

type Diagnostics = { mediaFrames: number; inboundFrames: number; ignoredTrackFrames: number; missingTrackFrames: number; malformedFrames: number; decodedBytes: number; decodedPcmBytes: number; resampledFrames: number; pcmuPayloadBytes: number; pcmuSilenceBytes: number; pcmuAllSilenceFrames: number; sequenceGaps: number; chunkGaps: number; timestampGaps: number; timestampBackwards: number; firstMediaTimestampMs: number | null; lastMediaTimestampMs: number | null; lastChunk: number | null; rmsSumSquares: number; rmsFrames: number; maxRms: number; lastThresholdRms: number; lastEndpointThresholdMs: number | null; framesAboveThreshold: number; speechFrames: number; speechDuringPlaybackFrames: number; speechDuringProcessingFrames: number; speechOnsets: number; dispatchedTurns: number; noSpeechTurns: number; successfulTurns: number; playAudioChunks: number; clearAudioCount: number; checkpointCount: number; stopCommands: number; firstAudioByteMs: number | null; lastStageLatency: Record<string, number | null>; lastTurnStatus: string };
type Session = { callId: string; streamId: string; agentId: string; conversationId: string; direction: string; recordingConsent: boolean; silenceTimeoutSeconds: number; aiRetryAttempts: number; allowInterruptions: boolean; socket: WebSocket; generation: number; speaking: boolean; silenceMs: number; speechMs: number; speechCandidateMs: number; bargeInTriggered: boolean; utterance: Buffer[]; utteranceBytes: number; preRoll: Buffer[]; processing: boolean; turnAborter: AbortController | null; currentTurnId: string; currentTrace: VoiceTrace; lastSpeechFrameMs: number; lastEndpointMs: number; recordingWriter: IncrementalRecordingWriter | null; recordingWriteTail: Promise<void>; recordingPendingBytes: number; recordingFailed: boolean; recordedBytes: number; closed: boolean; tracks: string[]; encoding: string; sampleRate: number; startedAt: number; lastMediaAt: number; lastPongAt: number; lifetimeTimer: NodeJS.Timeout | null; idleTimer: NodeJS.Timeout | null; heartbeatTimer: NodeJS.Timeout | null; recordingClockOffsetMs: number | null; lastDiagnosticAt: number; lastSpeechAt: number; silenceTimeoutMs: number; silenceTimer: NodeJS.Timeout | null; hangupRequested: boolean; noiseFloor: number; lastSequenceNumber: number | null; diagnostics: Diagnostics };
const sessions = new Set<Session>();
const pendingRecordingSaves = new Set<Promise<void>>();
let sessionsAccepted = 0;
let sessionsClosed = 0;
let abnormalSessionCloses = 0;
let sessionsErrored = 0;
let failedMediaTurns = 0;
let failedGreetings = 0;
let peakSessionCount = 0;
let peakOutboundBufferedBytes = 0;
let peakUtteranceBytes = 0;
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
let lastResourceSample = performance.now();
let lastCpuSample = process.cpuUsage();
const MAX_SESSIONS = 1;
const MAX_SESSION_MS = Math.max(60_000, Math.min(14_400_000, Number(process.env.VOBIZ_EDGE_MAX_SESSION_MS ?? 14_400_000) || 14_400_000));
const IDLE_SESSION_MS = Math.max(15_000, Math.min(180_000, Number(process.env.VOBIZ_EDGE_IDLE_MS ?? 90_000) || 90_000));
const MAX_RECORDING_PENDING_BYTES = 8_000_000;
const MAX_UTTERANCE_BYTES = 2_000_000;
const MAX_SOCKET_BUFFER_BYTES = 1_000_000;
const VAD_BASE_RMS = Math.max(100, Math.min(2000, Number(process.env.VOBIZ_VAD_RMS_THRESHOLD ?? 250) || 250));
const VAD_MIN_SPEECH_MS = Math.max(100, Math.min(1000, Number(process.env.VOBIZ_VAD_MIN_SPEECH_MS ?? 200) || 200));
const VAD_END_SILENCE_MS = Math.max(300, Math.min(1500, Number(process.env.VOBIZ_VAD_END_SILENCE_MS ?? 600) || 600));
const VAD_END_MIN_MS = Math.max(250, Math.min(VAD_END_SILENCE_MS, Number(process.env.VOBIZ_VAD_END_MIN_MS ?? 550) || 550));
const VAD_END_MAX_MS = Math.max(VAD_END_SILENCE_MS, Math.min(1500, Number(process.env.VOBIZ_VAD_END_MAX_MS ?? 850) || 850));
const VAD_END_BASE_MS = Math.max(VAD_END_MIN_MS, Math.min(VAD_END_MAX_MS, Number(process.env.VOBIZ_VAD_END_BASE_MS ?? VAD_END_SILENCE_MS) || VAD_END_SILENCE_MS));
const VAD_INTERRUPT_MIN_MS = Math.max(60, Math.min(300, Number(process.env.VOBIZ_VAD_INTERRUPT_MIN_MS ?? 120) || 120));

function hmac(value: string) { return createHmac("sha256", sessionSecret).update(value).digest("hex"); }
function safeEqual(a: string, b: string) { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
function authorizedMedia(url: URL) {
  const callId = url.searchParams.get("callId") ?? "";
  const agentId = url.searchParams.get("agentId") ?? "";
  const conversationId = url.searchParams.get("conversationId") ?? "";
  const expires = url.searchParams.get("expires") ?? "";
  const recordingConsent = url.searchParams.get("recordingConsent") === "true";
  const silenceTimeoutSeconds = Number(url.searchParams.get("silenceTimeoutSeconds") ?? "0");
  const aiRetryAttempts = Number(url.searchParams.get("aiRetryAttempts") ?? "1");
  const signature = url.searchParams.get("signature") ?? "";
  if (!callId || !agentId || !conversationId || !/^\d{10,}$/.test(expires) || Number(expires) < Date.now()) return null;
  const direction = url.searchParams.get("direction") ?? "outgoing";
  if (!Number.isInteger(silenceTimeoutSeconds) || silenceTimeoutSeconds < 0 || silenceTimeoutSeconds > 900 || !Number.isInteger(aiRetryAttempts) || aiRetryAttempts < 1 || aiRetryAttempts > 2) return null;
  const expected = hmac(`${callId}.${agentId}.${conversationId}.${direction}.${recordingConsent}.${silenceTimeoutSeconds}.${aiRetryAttempts}.${expires}`);
  return safeEqual(signature, expected) ? { callId, agentId, conversationId, direction, recordingConsent, silenceTimeoutSeconds, aiRetryAttempts } : null;
}

function validVobizWebhook(request: http.IncomingMessage) {
  if (!webhookSecret) return false;
  const signatureV3 = request.headers["x-vobiz-signature-v3"];
  const nonceV3 = request.headers["x-vobiz-signature-v3-nonce"];
  const signatureV2 = request.headers["x-vobiz-signature-v2"];
  const nonceV2 = request.headers["x-vobiz-signature-v2-nonce"];
  if (typeof request.headers.host !== "string") return false;
  const baseUrl = `https://${request.headers.host}${new URL(request.url ?? "/", `https://${request.headers.host}`).pathname}`;
  const signature = typeof signatureV3 === "string" ? signatureV3 : signatureV2;
  const nonce = typeof signatureV3 === "string" ? nonceV3 : nonceV2;
  if (typeof signature !== "string" || typeof nonce !== "string") return false;
  const message = typeof signatureV3 === "string" ? `${baseUrl}.${nonce}` : `${baseUrl}${nonce}`;
  const expected = createHmac("sha256", webhookSecret).update(message).digest("base64");
  return safeEqual(signature, expected);
}

function pcmToMuLaw(input: Buffer) {
  const out = Buffer.alloc(Math.floor(input.length / 2));
  for (let i = 0; i < out.length; i++) {
    let sample = input.readInt16LE(i * 2);
    const sign = sample < 0 ? 0x80 : 0;
    if (sample < 0) sample = -sample;
    sample = Math.min(32635, sample) + 0x84;
    let exponent = 7;
    for (let mask = 0x4000; exponent > 0 && !(sample & mask); exponent--, mask >>= 1) { /* find segment */ }
    out[i] = ~(sign | (exponent << 4) | ((sample >> (exponent + 3)) & 0x0f)) & 0xff;
  }
  return out;
}

function decodeInbound(payload: Buffer, encoding: string, sampleRate: number) {
  const kind = encoding.toLowerCase();
  if (kind.includes("mulaw") || kind.includes("pcmu")) {
    if (sampleRate !== 8000) throw new Error("Unsupported PCMU sample rate.");
    return muLawToPcm(payload);
  }
  if (kind.includes("l16")) {
    if (payload.length % (sampleRate === 16000 ? 4 : 2)) throw new Error("Unaligned L16 audio frame.");
    const out = Buffer.from(payload);
    for (let i = 0; i + 1 < out.length; i += 2) { const a = out[i]; out[i] = out[i + 1]; out[i + 1] = a; }
    if (sampleRate === 8000) return out;
    if (sampleRate !== 16000) throw new Error("Unsupported L16 sample rate.");
    const downsampled = Buffer.alloc(out.length / 2);
    for (let i = 0; i < downsampled.length / 2; i++) {
      const first = out.readInt16LE(i * 4);
      const second = out.readInt16LE(i * 4 + 2);
      downsampled.writeInt16LE(Math.round((first + second) / 2), i * 2);
    }
    return downsampled;
  }
  throw new Error(`Unsupported Vobiz inbound format: ${encoding}`);
}

function wavPcm16(pcm: Buffer, sampleRate: number, channels = 1) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8); header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(channels, 22); header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28); header.writeUInt16LE(channels * 2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function wavToMuLaw(wav: Buffer) {
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") throw new Error("Sarvam TTS must return WAV audio for Vobiz playback.");
  let offset = 12; let format = 0; let channels = 1; let sampleRate = 0; let bits = 0; let data: Buffer = Buffer.alloc(0);
  while (offset + 8 <= wav.length) {
    const name = wav.toString("ascii", offset, offset + 4); const size = wav.readUInt32LE(offset + 4); const start = offset + 8;
    if (name === "fmt ") { format = wav.readUInt16LE(start); channels = wav.readUInt16LE(start + 2); sampleRate = wav.readUInt32LE(start + 4); bits = wav.readUInt16LE(start + 14); }
    if (name === "data") { data = wav.subarray(start, Math.min(start + size, wav.length)); break; }
    offset = start + size + (size & 1);
  }
  if (format !== 1 || bits !== 16 || ![8000, 16000, 24000].includes(sampleRate) || channels < 1) throw new Error("Sarvam TTS WAV format must be mono/stereo PCM16 at 8, 16 or 24 kHz.");
  const mono: number[] = [];
  for (let i = 0; i + channels * 2 <= data.length; i += channels * 2) {
    let total = 0; for (let c = 0; c < channels; c++) total += data.readInt16LE(i + c * 2);
    mono.push(total / channels);
  }
  const ratio = sampleRate / 8000; const count = Math.floor(mono.length / ratio); const pcm8 = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++) {
    const begin = Math.floor(i * ratio); const end = Math.max(begin + 1, Math.floor((i + 1) * ratio));
    let total = 0; for (let j = begin; j < Math.min(end, mono.length); j++) total += mono[j];
    pcm8.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(total / (Math.min(end, mono.length) - begin)))), i * 2);
  }
  return { muLaw: pcmToMuLaw(pcm8), pcm: pcm8 };
}

function rms(pcm: Buffer) {
  let sum = 0; const count = Math.floor(pcm.length / 2);
  for (let i = 0; i < count; i++) { const sample = pcm.readInt16LE(i * 2); sum += sample * sample; }
  return count ? Math.sqrt(sum / count) : 0;
}

function send(session: Session, message: unknown) {
  if (session.socket.readyState !== WebSocket.OPEN) return;
  if (session.socket.bufferedAmount > MAX_SOCKET_BUFFER_BYTES) {
    console.error("Vobiz playback backpressure exceeded; closing session.");
    session.socket.terminate();
    return;
  }
  const event = (message as { event?: string }).event;
  if (event === "playAudio") session.diagnostics.playAudioChunks++;
  if (event === "clearAudio") session.diagnostics.clearAudioCount++;
  if (event === "checkpoint") session.diagnostics.checkpointCount++;
  if (event === "stop") session.diagnostics.stopCommands++;
  session.socket.send(JSON.stringify(message));
}

async function aiTurnRequest(session: Session, input: { audio?: Buffer; greeting?: boolean }, turnId: string) {
  return fetch(`${crmOrigin}/api/telephony/vobiz/media-turn`, {
    method: "POST", headers: { "content-type": "application/json", "x-vobiz-edge-secret": edgeSecret },
    body: JSON.stringify({ callId: session.callId, agentId: session.agentId, conversationId: session.conversationId, turnId,
      edgeTrace: session.currentTrace, greeting: input.greeting, streamAudio: true, aiRetryAttempts: session.aiRetryAttempts, audio: input.audio?.toString("base64") }),
    signal: AbortSignal.any([AbortSignal.timeout(120000), session.turnAborter!.signal]),
  });
}

async function preloadSession(session: Session) {
  try {
    const response = await fetch(`${crmOrigin}/api/telephony/vobiz/media-turn`, {
      method: "POST", headers: { "content-type": "application/json", "x-vobiz-edge-secret": edgeSecret },
      body: JSON.stringify({ callId: session.callId, agentId: session.agentId, conversationId: session.conversationId, preload: true }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) console.error(`Vobiz AI preloading returned HTTP ${response.status}.`);
  } catch (error) { console.error("Vobiz AI preloading failed:", error instanceof Error ? error.name : "unknown"); }
}

function releaseCallContext(session: Session) {
  void fetch(`${crmOrigin}/api/telephony/vobiz/media-turn`, {
    method: "POST", headers: { "content-type": "application/json", "x-vobiz-edge-secret": edgeSecret },
    body: JSON.stringify({ callId: session.callId, agentId: session.agentId, conversationId: session.conversationId, cleanup: true }),
    signal: AbortSignal.timeout(5000),
  }).then(response => response.arrayBuffer()).catch(() => undefined);
}

function clearSilenceTimer(session: Session) {
  if (session.silenceTimer) clearTimeout(session.silenceTimer);
  session.silenceTimer = null;
}

function armSilenceTimer(session: Session) {
  clearSilenceTimer(session);
  if (!session.silenceTimeoutMs || session.closed || session.hangupRequested) return;
  const remaining = Math.max(250, session.silenceTimeoutMs - (Date.now() - session.lastSpeechAt));
  session.silenceTimer = setTimeout(() => {
    if (session.closed || session.hangupRequested) return;
    if (Date.now() - session.lastSpeechAt < session.silenceTimeoutMs) { armSilenceTimer(session); return; }
    session.hangupRequested = true;
    void mediaEvent(session, "media_diagnostics", { reason: "silence_timeout", silenceTimeoutMs: session.silenceTimeoutMs });
    void fetch(`${crmOrigin}/api/telephony/vobiz/control`, {
      method: "POST", headers: { "content-type": "application/json", "x-vobiz-edge-secret": edgeSecret },
      body: JSON.stringify({ callId: session.callId, action: "hangup", reason: "silence_timeout" }),
      signal: AbortSignal.timeout(8000),
    }).then(async (response) => { if (!response.ok) console.error(`Vobiz silence hangup returned HTTP ${response.status}.`); })
      .catch((error) => console.error("Vobiz silence hangup failed:", error instanceof Error ? error.name : "unknown"));
  }, remaining);
  session.silenceTimer.unref?.();
}

function reportDiagnostics(session: Session, reason: string) {
  const diagnostics = session.diagnostics;
  void mediaEvent(session, "media_diagnostics", {
    reason,
    turnId: session.currentTurnId,
    trace: session.currentTrace,
    traceDurations: voiceTraceDurations(session.currentTrace),
    voiceMetrics: reason === "websocket_closed" ? voiceMetricSnapshot() : undefined,
    tracks: session.tracks,
    encoding: session.encoding,
    sampleRate: session.sampleRate,
    uptimeMs: Date.now() - session.startedAt,
    mediaFrames: diagnostics.mediaFrames,
    inboundFrames: diagnostics.inboundFrames,
    ignoredTrackFrames: diagnostics.ignoredTrackFrames,
    missingTrackFrames: diagnostics.missingTrackFrames,
    malformedFrames: diagnostics.malformedFrames,
    decodedBytes: diagnostics.decodedBytes,
    decodedPcmBytes: diagnostics.decodedPcmBytes,
    resampledFrames: diagnostics.resampledFrames,
    pcmuPayloadBytes: diagnostics.pcmuPayloadBytes,
    pcmuSilenceBytes: diagnostics.pcmuSilenceBytes,
    pcmuAllSilenceFrames: diagnostics.pcmuAllSilenceFrames,
    sequenceGaps: diagnostics.sequenceGaps,
    chunkGaps: diagnostics.chunkGaps,
    timestampGaps: diagnostics.timestampGaps,
    timestampBackwards: diagnostics.timestampBackwards,
    firstMediaTimestampMs: diagnostics.firstMediaTimestampMs,
    lastMediaTimestampMs: diagnostics.lastMediaTimestampMs,
    lastChunk: diagnostics.lastChunk,
    meanRms: diagnostics.rmsFrames ? Math.round(Math.sqrt(diagnostics.rmsSumSquares / diagnostics.rmsFrames)) : 0,
    maxRms: diagnostics.maxRms,
    lastThresholdRms: diagnostics.lastThresholdRms,
    lastEndpointThresholdMs: diagnostics.lastEndpointThresholdMs,
    noiseFloorRms: Math.round(session.noiseFloor),
    framesAboveThreshold: diagnostics.framesAboveThreshold,
    speechFrames: diagnostics.speechFrames,
    speechDuringPlaybackFrames: diagnostics.speechDuringPlaybackFrames,
    speechDuringProcessingFrames: diagnostics.speechDuringProcessingFrames,
    speechOnsets: diagnostics.speechOnsets,
    vadBaseRms: VAD_BASE_RMS,
    vadMinSpeechMs: VAD_MIN_SPEECH_MS,
    vadEndSilenceMs: VAD_END_SILENCE_MS,
    currentSpeechMs: session.speechMs,
    currentSilenceMs: session.silenceMs,
    dispatchedTurns: diagnostics.dispatchedTurns,
    noSpeechTurns: diagnostics.noSpeechTurns,
    successfulTurns: diagnostics.successfulTurns,
    playAudioChunks: diagnostics.playAudioChunks,
    clearAudioCount: diagnostics.clearAudioCount,
    checkpointCount: diagnostics.checkpointCount,
    stopCommands: diagnostics.stopCommands,
    firstAudioByteMs: diagnostics.firstAudioByteMs,
    stageLatency: diagnostics.lastStageLatency,
    lastTurnStatus: diagnostics.lastTurnStatus,
  });
}

function maybeReportDiagnostics(session: Session) {
  if (Date.now() - session.lastDiagnosticAt < 2000) return;
  session.lastDiagnosticAt = Date.now();
  reportDiagnostics(session, "live");
}

function maxSessionDurationMs(session: Session) {
  return Math.min(MAX_SESSION_MS, session.direction === "incoming" ? 3_600_000 : 14_400_000);
}

function recordAudio(session: Session, track: "inbound" | "outbound", pcm: Buffer, providerTimestampMs?: number) {
  if (!session.recordingConsent || !pcm.length) return;
  if (session.recordingFailed) return;
  if (session.recordingPendingBytes + pcm.length > MAX_RECORDING_PENDING_BYTES) {
    session.recordingFailed = true;
    console.error("Vobiz incremental recording queue limit reached; closing session.");
    session.socket.terminate();
    return;
  }
  let timestampMs = Date.now();
  if (track === "inbound" && Number.isFinite(providerTimestampMs)) {
    if (session.recordingClockOffsetMs === null) session.recordingClockOffsetMs = Date.now() - Number(providerTimestampMs);
    timestampMs = Number(providerTimestampMs) + session.recordingClockOffsetMs;
  }
  const offsetMs = Math.max(0, timestampMs - session.startedAt);
  if (offsetMs > maxSessionDurationMs(session)) {
    session.recordingFailed = true;
    console.error("Vobiz recording exceeded the provider session duration limit.");
    session.socket.terminate();
    return;
  }
  session.recordingPendingBytes += pcm.length;
  session.recordingWriteTail = session.recordingWriteTail.then(async () => {
    if (session.recordingFailed) return;
    if (!session.recordingWriter) {
      session.recordingWriter = await createIncrementalRecording(recordingSpoolDir, {
        callId: session.callId, conversationId: session.conversationId,
        direction: session.direction === "incoming" ? "incoming" : "outgoing", channels: 2,
      }, Math.ceil(maxSessionDurationMs(session) / 1000));
    }
    await session.recordingWriter.write(track, offsetMs, pcm);
    session.recordedBytes += pcm.length;
  }).catch(() => {
    session.recordingFailed = true;
    console.error("Vobiz recording could not be incrementally written to the durable spool.");
    session.socket.terminate();
  }).finally(() => { session.recordingPendingBytes -= pcm.length; });
}

async function mediaEvent(session: Session, eventType: "media_started" | "media_diagnostics" | "barge_in" | "barge_in_during_processing" | "media_closed", details?: Record<string, unknown>) {
  try {
    const response = await fetch(`${crmOrigin}/api/telephony/vobiz/media-event`, {
      method: "POST", headers: { "content-type": "application/json", "x-vobiz-edge-secret": edgeSecret },
      body: JSON.stringify({ callId: session.callId, conversationId: session.conversationId, eventType, details }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) console.error(`Vobiz ${eventType} event returned HTTP ${response.status}.`);
  } catch (error) { console.error(`Vobiz ${eventType} event failed:`, error instanceof Error ? error.name : "unknown"); }
}

async function playWav(session: Session, wav: Buffer, generation: number) {
  if (generation !== session.generation || session.closed) return;
  const converted = wavToMuLaw(wav);
  session.speaking = true;
  const chunkSize = 320;
  for (let offset = 0; offset < converted.muLaw.length; offset += chunkSize) {
    if (generation !== session.generation || session.closed) break;
    send(session, { event: "playAudio", streamId: session.streamId, media: { contentType: "audio/x-mulaw", sampleRate: 8000, payload: converted.muLaw.subarray(offset, offset + chunkSize).toString("base64") } });
    recordAudio(session, "outbound", converted.pcm.subarray(offset * 2, Math.min(converted.pcm.length, (offset + chunkSize) * 2)));
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  if (generation === session.generation && !session.closed) send(session, { event: "checkpoint", streamId: session.streamId, name: `turn-${Date.now()}` });
}

async function playMuLawStream(session: Session, body: ReadableStream<Uint8Array>, generation: number, requestStarted: number) {
  const reader = body.getReader();
  let pending = Buffer.alloc(0);
  let firstByte = true;
  const sendFrame = async (frame: Buffer) => {
    if (generation !== session.generation || session.closed) return false;
    session.speaking = true;
    if (!session.currentTrace.firstOutboundFrame) {
      session.currentTrace.firstOutboundFrame = voiceNowMs();
      observeSessionTrace(session);
      maybeReportDiagnostics(session);
    }
    send(session, { event: "playAudio", streamId: session.streamId, media: { contentType: "audio/x-mulaw", sampleRate: 8000, payload: frame.toString("base64") } });
    recordAudio(session, "outbound", muLawToPcm(frame));
    await new Promise((resolve) => setTimeout(resolve, 20));
    return generation === session.generation && !session.closed;
  };
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (firstByte) { session.diagnostics.firstAudioByteMs = Date.now() - requestStarted; firstByte = false; maybeReportDiagnostics(session); }
      if (generation !== session.generation || session.closed) { await reader.cancel(); return; }
      pending = Buffer.concat([pending, Buffer.from(next.value)]);
      while (pending.length >= 160) {
        const frame = pending.subarray(0, 160);
        pending = pending.subarray(160);
        if (!await sendFrame(frame)) { await reader.cancel(); return; }
      }
    }
    if (pending.length && generation === session.generation && !session.closed) await sendFrame(pending);
    if (generation === session.generation && !session.closed) send(session, { event: "checkpoint", streamId: session.streamId, name: `turn-${Date.now()}` });
  } finally { reader.releaseLock(); }
}

function updateStageLatency(session: Session, response: Response) {
  const encoded = response.headers.get("x-vobiz-latency");
  if (!encoded) return;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Record<string, number | null | VoiceTrace>;
    if (parsed.trace && typeof parsed.trace === "object") session.currentTrace = { ...session.currentTrace, ...parsed.trace };
    delete parsed.trace;
    session.diagnostics.lastStageLatency = parsed as Record<string, number | null>;
  }
  catch { session.diagnostics.lastTurnStatus = "invalid_latency_header"; }
}

function observeSessionTrace(session: Session) {
  const durations = voiceTraceDurations(session.currentTrace);
  for (const [name, value] of Object.entries(durations)) observeVoiceMetric(session.currentTurnId, name, value);
}

type MediaFailure = { stage: string; provider: string; code: string };
async function mediaTurnFailure(response: Response): Promise<MediaFailure> {
  const fallback = { stage: "media", provider: "crm", code: `http_${response.status}` };
  try {
    const body = await response.json() as Partial<MediaFailure>;
    const safe = (value: unknown) => typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value);
    return { stage: safe(body.stage) ? body.stage! : fallback.stage,
      provider: safe(body.provider) ? body.provider! : fallback.provider,
      code: safe(body.code) ? body.code! : fallback.code };
  } catch { return fallback; }
}

async function processGreeting(session: Session) {
  if (session.processing || session.closed) return;
  session.processing = true;
  const aborter = new AbortController();
  session.turnAborter = aborter;
  session.currentTurnId = randomUUID();
  session.currentTrace = {};
  const generation = session.generation;
  const requestStarted = Date.now();
  let failure: MediaFailure | null = null;
  try {
    const response = await aiTurnRequest(session, { greeting: true }, session.currentTurnId);
    if (!response.ok) {
      const detail = await mediaTurnFailure(response);
      failure = detail;
      session.diagnostics.lastTurnStatus = `greeting_http_${response.status}`;
      void mediaEvent(session, "media_diagnostics", { reason: "greeting_failed", status: response.status, detail });
      throw new Error(`Greeting returned HTTP ${response.status}: ${detail.stage}/${detail.provider}/${detail.code}`);
    }
    if (response.headers.get("x-vobiz-audio-codec") === "mulaw" && response.body) {
      updateStageLatency(session, response);
      session.allowInterruptions = response.headers.get("x-vobiz-allow-interruptions") !== "false";
      session.diagnostics.lastTurnStatus = "greeting_streaming";
      const playedBefore = session.diagnostics.playAudioChunks;
      await playMuLawStream(session, response.body, generation, requestStarted);
      if (generation === session.generation && !session.closed && session.diagnostics.playAudioChunks === playedBefore) throw new Error("Empty greeting audio stream.");
      if (session.diagnostics.playAudioChunks > playedBefore) session.diagnostics.successfulTurns++;
      session.diagnostics.lastTurnStatus = "greeting_complete";
      return;
    }
    const result = await response.json() as { audio?: string; contentType?: string; error?: string; allowInterruptions?: boolean };
    if (!result.audio) throw new Error(result.error || "Greeting returned no audio.");
    session.allowInterruptions = result.allowInterruptions !== false;
    session.diagnostics.lastTurnStatus = "greeting_complete";
    await playWav(session, getWav(Buffer.from(result.audio, "base64"), result.contentType ?? "audio/wav"), generation);
    session.diagnostics.successfulTurns++;
  } catch (error) {
    if (!session.closed && !(aborter.signal.aborted && generation !== session.generation)) {
      failedGreetings++;
      const detail = failure ?? { stage: "playback", provider: "edge", code: error instanceof Error && error.message === "Empty greeting audio stream." ? "empty_audio_stream" : "playback_failed" };
      session.diagnostics.lastTurnStatus = `greeting_${detail.code}`;
      console.error(JSON.stringify({ level: "error", event: "vobiz_greeting_failed", turnId: session.currentTurnId, ...detail }));
      void mediaEvent(session, "media_diagnostics", { reason: "greeting_failed", detail });
    }
  }
  finally {
    if (session.turnAborter === aborter) session.turnAborter = null;
    session.processing = false;
    if (session.utterance.length && (session.lastEndpointMs > session.lastSpeechFrameMs || session.silenceMs >= endpointSilenceMs(session))) void processTurn(session);
  }
}

function getWav(bytes: Buffer, contentType: string) {
  if (contentType.includes("wav") || bytes.toString("ascii", 0, 4) === "RIFF") return bytes;
  throw new Error("The AI media endpoint must return WAV audio.");
}

async function processTurn(session: Session) {
  if (!session.utterance.length || session.processing || session.closed) return;
  session.processing = true;
  const aborter = new AbortController();
  session.turnAborter = aborter;
  session.currentTurnId = randomUUID();
  session.currentTrace = { lastSpeechFrame: session.lastSpeechFrameMs, endOfTurn: session.lastEndpointMs || voiceNowMs() };
  const generation = session.generation;
  const requestStarted = Date.now();
  session.diagnostics.dispatchedTurns++;
  session.diagnostics.lastTurnStatus = "stt_dispatched";
  let failure: MediaFailure | null = null;
  reportDiagnostics(session, "stt_dispatched");
  try {
    const audio = wavPcm16(Buffer.concat(session.utterance), 8000);
    session.utterance = [];
    session.utteranceBytes = 0;
    const response = await aiTurnRequest(session, { audio }, session.currentTurnId);
    updateStageLatency(session, response);
    if (!response.ok) {
      const detail = await mediaTurnFailure(response);
      failure = detail;
      if (response.status === 422) { session.diagnostics.noSpeechTurns++; session.diagnostics.lastTurnStatus = "stt_no_speech"; }
      else session.diagnostics.lastTurnStatus = `turn_http_${response.status}`;
      void mediaEvent(session, "media_diagnostics", { reason: session.diagnostics.lastTurnStatus, status: response.status, detail, dispatchedTurns: session.diagnostics.dispatchedTurns, noSpeechTurns: session.diagnostics.noSpeechTurns });
      throw new Error(`AI turn returned HTTP ${response.status}: ${detail.stage}/${detail.provider}/${detail.code}`);
    }
    if (response.headers.get("x-vobiz-audio-codec") === "mulaw" && response.body) {
      session.allowInterruptions = response.headers.get("x-vobiz-allow-interruptions") !== "false";
      session.diagnostics.lastTurnStatus = "turn_streaming";
      const playedBefore = session.diagnostics.playAudioChunks;
      await playMuLawStream(session, response.body, generation, requestStarted);
      if (generation === session.generation && !session.closed && session.diagnostics.playAudioChunks === playedBefore) throw new Error("Empty turn audio stream.");
      if (session.diagnostics.playAudioChunks > playedBefore) session.diagnostics.successfulTurns++;
      session.diagnostics.lastTurnStatus = "turn_complete";
      return;
    }
    const result = await response.json() as { audio?: string; contentType?: string; transcript?: string; response?: string; error?: string; allowInterruptions?: boolean };
    if (!result.audio) throw new Error(result.error || "AI turn returned no audio.");
    session.allowInterruptions = result.allowInterruptions !== false;
    session.diagnostics.lastTurnStatus = "turn_complete";
    if (generation !== session.generation || session.closed) return;
    await playWav(session, getWav(Buffer.from(result.audio, "base64"), result.contentType ?? "audio/wav"), generation);
    session.diagnostics.successfulTurns++;
  } catch (error) {
    if (!session.closed && !(aborter.signal.aborted && generation !== session.generation)) {
      failedMediaTurns++;
      const detail = failure ?? { stage: "playback", provider: "edge", code: error instanceof Error && error.message === "Empty turn audio stream." ? "empty_audio_stream" : "playback_failed" };
      session.diagnostics.lastTurnStatus = `turn_${detail.code}`;
      console.error(JSON.stringify({ level: "error", event: "vobiz_ai_turn_failed", turnId: session.currentTurnId, ...detail }));
      void mediaEvent(session, "media_diagnostics", { reason: "turn_failed", detail, playAudioChunks: session.diagnostics.playAudioChunks });
    }
  } finally {
    if (session.turnAborter === aborter) session.turnAborter = null;
    session.processing = false;
    if (!session.closed && session.utterance.length && (session.lastEndpointMs > session.lastSpeechFrameMs || session.silenceMs >= endpointSilenceMs(session))) void processTurn(session);
  }
}

async function saveRecording(session: Session) {
  if (!session.recordingConsent || session.closed === false) return;
  await session.recordingWriteTail;
  if (session.recordingFailed) return;
  if (!session.recordingWriter) return;
  try {
    await session.recordingWriter.finalize();
    await deliverRecordings();
  } catch { console.error("Vobiz recording could not be written to the durable spool."); }
}
function queueRecordingSave(session: Session) {
  const pending = saveRecording(session);
  pendingRecordingSaves.add(pending);
  void pending.finally(() => pendingRecordingSaves.delete(pending));
}

let deliveringRecordings = false;
async function deliverRecordings() {
  if (deliveringRecordings) return;
  deliveringRecordings = true;
  try {
    const result = await deliverPendingRecordingFiles(recordingSpoolDir, async (recording) => {
      const response = await fetch(`${crmOrigin}/api/telephony/vobiz/recording`, {
        method: "POST", headers: { "content-type": "audio/wav", "x-vobiz-edge-secret": edgeSecret,
          "x-vobiz-call-id": recording.callId, "x-vobiz-conversation-id": recording.conversationId,
          "x-vobiz-direction": recording.direction, "x-vobiz-channels": String(recording.channels),
          "x-vobiz-checksum-sha256": recording.checksumSha256, "content-length": String(recording.audioBytes) },
        body: Readable.toWeb(createReadStream(recording.path, { start: recording.audioOffset, end: recording.audioOffset + recording.audioBytes - 1 })) as unknown as BodyInit,
        duplex: "half", signal: AbortSignal.timeout(600_000),
      } as RequestInit & { duplex: "half" });
      if (!response.ok) {
        const detail = await mediaTurnFailure(response);
        console.error(JSON.stringify({ level: "warn", event: "vobiz_recording_delivery_pending", status: response.status, ...detail }));
        return false;
      }
      const result = await response.json().catch(() => null) as { stored?: boolean; checksumSha256?: string } | null;
      return result?.stored === true && result.checksumSha256 === recording.checksumSha256;
    });
    if (result.pending) console.error(`Vobiz recording spool has ${result.pending} pending delivery file(s).`);
  } catch { console.error("Vobiz recording spool scan failed."); }
  finally { deliveringRecordings = false; }
}

function endpointSilenceMs(session: Session) {
  return adaptiveEndpointSilenceMs({ speechMs: session.speechMs, noiseFloor: session.noiseFloor,
    baseMs: VAD_END_BASE_MS, minMs: VAD_END_MIN_MS, maxMs: VAD_END_MAX_MS });
}

function handleMedia(session: Session, payload: Buffer, providerTimestampMs?: number) {
  if (session.encoding.toLowerCase().includes("mulaw") || session.encoding.toLowerCase().includes("pcmu")) {
    session.diagnostics.pcmuPayloadBytes += payload.length;
    let silenceBytes = 0;
    for (const byte of payload) if (byte === 0xff || byte === 0x7f) silenceBytes++;
    session.diagnostics.pcmuSilenceBytes += silenceBytes;
    if (payload.length && silenceBytes === payload.length) session.diagnostics.pcmuAllSilenceFrames++;
  }
  let pcm: Buffer;
  try { pcm = decodeInbound(payload, session.encoding, session.sampleRate); }
  catch { session.diagnostics.malformedFrames++; console.error(JSON.stringify({ level: "error", event: "vobiz_media_decode_failed", code: "invalid_audio_frame", encoding: session.encoding, sampleRate: session.sampleRate })); return; }
  session.diagnostics.decodedPcmBytes += pcm.length;
  if (session.sampleRate === 16000) session.diagnostics.resampledFrames++;
  recordAudio(session, "inbound", pcm, providerTimestampMs);
  const level = rms(pcm);
  const duration = Math.max(10, Math.round(pcm.length / 16));
  const threshold = Math.max(160, Math.min(VAD_BASE_RMS, session.noiseFloor * 3 + 160));
  session.diagnostics.lastThresholdRms = Math.round(threshold);
  session.diagnostics.rmsFrames++;
  session.diagnostics.rmsSumSquares += level * level;
  session.diagnostics.maxRms = Math.max(session.diagnostics.maxRms, Math.round(level));
  if (level >= threshold) session.diagnostics.framesAboveThreshold++;
  const speech = level >= threshold;
  const newUtterance = session.speechMs === 0 && session.utterance.length === 0;
  if (speech) {
    session.lastSpeechAt = Date.now();
    session.lastSpeechFrameMs = voiceNowMs();
    armSilenceTimer(session);
    session.diagnostics.speechFrames++;
    if (session.speaking) session.diagnostics.speechDuringPlaybackFrames++;
    if (session.processing) session.diagnostics.speechDuringProcessingFrames++;
    if (newUtterance) session.diagnostics.speechOnsets++;
  } else {
    session.noiseFloor = session.noiseFloor === 0 ? level : session.noiseFloor * 0.96 + level * 0.04;
  }
  if (speech) {
    session.speechCandidateMs += duration;
    if (!session.allowInterruptions && session.speaking) return;
    const confirmedBargeIn = session.speechCandidateMs >= VAD_INTERRUPT_MIN_MS && !session.bargeInTriggered;
    if (confirmedBargeIn && session.speaking && session.allowInterruptions) {
      session.currentTrace.interruptionDetected = voiceNowMs();
      session.bargeInTriggered = true;
      session.generation++;
      session.turnAborter?.abort();
      void mediaEvent(session, "barge_in", { inputLevel: Math.round(level), thresholdRms: Math.round(threshold), confirmedSpeechMs: session.speechCandidateMs });
    } else if (confirmedBargeIn && session.processing && !session.speaking) {
      session.currentTrace.interruptionDetected = voiceNowMs();
      session.bargeInTriggered = true;
      session.generation++;
      session.turnAborter?.abort();
      void mediaEvent(session, "barge_in_during_processing", { inputLevel: Math.round(level), thresholdRms: Math.round(threshold), confirmedSpeechMs: session.speechCandidateMs });
    }
    if (session.speaking && session.allowInterruptions && confirmedBargeIn) {
      session.speaking = false;
      send(session, { event: "clearAudio", streamId: session.streamId });
      session.currentTrace.playbackCancellation = voiceNowMs();
      observeVoiceMetric(session.currentTurnId, "bargeInClearMs", voiceTraceDurations(session.currentTrace).bargeInClearMs);
    }
    if (!session.utterance.length) { session.utterance.push(...session.preRoll); session.utteranceBytes += session.preRoll.reduce((sum, frame) => sum + frame.length, 0); }
    session.utterance.push(pcm);
    session.utteranceBytes += pcm.length;
    if (session.utteranceBytes > MAX_UTTERANCE_BYTES) { session.socket.terminate(); return; }
    session.speechMs += duration;
    session.silenceMs = 0;
  } else {
    session.speechCandidateMs = 0;
    session.bargeInTriggered = false;
    session.preRoll.push(pcm);
    while (session.preRoll.length > 10) session.preRoll.shift();
    if (session.utterance.length && !session.processing) { session.utterance.push(pcm); session.utteranceBytes += pcm.length; }
    if (session.utteranceBytes > MAX_UTTERANCE_BYTES) { session.socket.terminate(); return; }
    session.silenceMs += duration;
    const endpointThresholdMs = endpointSilenceMs(session);
    if (session.silenceMs >= endpointThresholdMs && session.speechMs >= VAD_MIN_SPEECH_MS) {
      session.diagnostics.lastEndpointThresholdMs = endpointThresholdMs;
      session.lastEndpointMs = voiceNowMs();
      session.speechMs = 0;
      void processTurn(session);
    }
  }
  maybeReportDiagnostics(session);
}

const httpServer = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (url.pathname === "/healthz" && request.method === "GET") {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    response.end('{"ok":true}'); return;
  }
  if (url.pathname !== "/api/telephony/vobiz/answer" && url.pathname !== "/api/telephony/vobiz/events") {
    response.writeHead(404, { "content-type": "application/json" }); response.end('{"error":"Not found."}'); return;
  }
  if (!validVobizWebhook(request)) { response.writeHead(401); response.end("Unauthorized"); return; }
  const proxy = http.request(`${crmOrigin}${url.pathname}${url.search}`, {
    method: request.method,
    headers: { ...request.headers, host: request.headers.host, "x-forwarded-host": request.headers.host, "x-forwarded-proto": "https", "x-vobiz-edge-secret": edgeSecret },
  }, (proxied) => { response.writeHead(proxied.statusCode ?? 502, proxied.headers); proxied.pipe(response); });
  proxy.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end("Webhook unavailable"); });
  request.pipe(proxy);
});

const webSockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
httpServer.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (url.pathname !== "/ws") { socket.write("HTTP/1.1 404 Not Found\r\n\r\n"); socket.destroy(); return; }
  const auth = authorizedMedia(url);
  if (!auth) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
  if (sessions.size >= MAX_SESSIONS) { socket.write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\n\r\n"); socket.destroy(); return; }
  webSockets.handleUpgrade(request, socket, head, (ws) => webSockets.emit("connection", ws, request, auth));
});

webSockets.on("connection", (socket: WebSocket, _request: http.IncomingMessage, auth: ReturnType<typeof authorizedMedia>) => {
  if (!auth) return socket.close(1008, "Unauthorized");
  const now = Date.now();
  const session: Session = {
    ...auth, callId: auth.callId, streamId: "", socket, generation: 0, speaking: false, silenceMs: 0, speechMs: 0, speechCandidateMs: 0, bargeInTriggered: false,
    utterance: [], utteranceBytes: 0, preRoll: [], processing: false, turnAborter: null, currentTurnId: "", currentTrace: {}, lastSpeechFrameMs: 0, lastEndpointMs: 0, recordingWriter: null, recordingWriteTail: Promise.resolve(), recordingPendingBytes: 0, recordingFailed: false, recordedBytes: 0, closed: false, allowInterruptions: true,
    tracks: [], encoding: "audio/x-mulaw", sampleRate: 8000, startedAt: now, lastMediaAt: now, lastPongAt: now, lifetimeTimer: null, idleTimer: null, heartbeatTimer: null, recordingClockOffsetMs: null, lastDiagnosticAt: now, lastSpeechAt: now, silenceTimeoutMs: auth.silenceTimeoutSeconds * 1000, silenceTimer: null, hangupRequested: false, noiseFloor: 0, lastSequenceNumber: null,
    diagnostics: { mediaFrames: 0, inboundFrames: 0, ignoredTrackFrames: 0, missingTrackFrames: 0, malformedFrames: 0, decodedBytes: 0, decodedPcmBytes: 0, resampledFrames: 0, pcmuPayloadBytes: 0, pcmuSilenceBytes: 0, pcmuAllSilenceFrames: 0, sequenceGaps: 0, chunkGaps: 0, timestampGaps: 0, timestampBackwards: 0, firstMediaTimestampMs: null, lastMediaTimestampMs: null, lastChunk: null, rmsSumSquares: 0, rmsFrames: 0, maxRms: 0, lastThresholdRms: VAD_BASE_RMS, lastEndpointThresholdMs: null, framesAboveThreshold: 0, speechFrames: 0, speechDuringPlaybackFrames: 0, speechDuringProcessingFrames: 0, speechOnsets: 0, dispatchedTurns: 0, noSpeechTurns: 0, successfulTurns: 0, playAudioChunks: 0, clearAudioCount: 0, checkpointCount: 0, stopCommands: 0, firstAudioByteMs: null, lastStageLatency: {}, lastTurnStatus: "connected" },
  };
  sessions.add(session);
  sessionsAccepted++;
  peakSessionCount = Math.max(peakSessionCount, sessions.size);
  session.lifetimeTimer = setTimeout(() => socket.terminate(), maxSessionDurationMs(session));
  session.idleTimer = setInterval(() => { if (Date.now() - session.lastMediaAt > IDLE_SESSION_MS) socket.terminate(); }, 5000);
  session.heartbeatTimer = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (Date.now() - session.lastPongAt > 45_000 && Date.now() - session.lastMediaAt > 20_000) { socket.terminate(); return; }
    socket.ping();
  }, 20_000);
  session.lifetimeTimer.unref?.(); session.idleTimer.unref?.(); session.heartbeatTimer.unref?.();
  socket.on("pong", () => { session.lastPongAt = Date.now(); });
  socket.on("message", (raw) => {
    session.lastMediaAt = Date.now();
    let message: Record<string, unknown>;
    try { message = JSON.parse(raw.toString()) as Record<string, unknown>; } catch { return; }
    const sequence = Number(message.sequenceNumber);
    if (Number.isInteger(sequence)) {
      if (session.lastSequenceNumber !== null && sequence > session.lastSequenceNumber + 1) session.diagnostics.sequenceGaps += sequence - session.lastSequenceNumber - 1;
      session.lastSequenceNumber = sequence;
    }
    const event = String(message.event ?? "");
    if (event === "start") {
      const start = message.start as { callId?: string; streamId?: string; tracks?: string[]; mediaFormat?: { encoding?: string; sampleRate?: number } } | undefined;
      if (start?.callId && start.callId !== session.callId) { socket.close(1008, "Call mismatch"); return; }
      session.streamId = String(start?.streamId ?? message.streamId ?? "");
      session.encoding = String(start?.mediaFormat?.encoding ?? "audio/x-mulaw");
      session.sampleRate = Number(start?.mediaFormat?.sampleRate ?? 8000);
      if (!((/(mulaw|pcmu)/i.test(session.encoding) && session.sampleRate === 8000)
        || (/l16/i.test(session.encoding) && (session.sampleRate === 8000 || session.sampleRate === 16000)))) { socket.close(1003, "Unsupported inbound audio format"); return; }
      session.tracks = Array.isArray(start?.tracks) ? start.tracks.map(String) : [];
      session.lastSpeechAt = Date.now();
      armSilenceTimer(session);
      void mediaEvent(session, "media_started", { streamId: session.streamId, tracks: session.tracks, encoding: session.encoding, sampleRate: session.sampleRate, sequenceNumber: Number.isInteger(sequence) ? sequence : null });
      void preloadSession(session);
      void processGreeting(session);
      return;
    }
    if (event === "playedStream" || event === "clearedAudio") { session.speaking = false; session.lastSpeechAt = Date.now(); armSilenceTimer(session); maybeReportDiagnostics(session); return; }
    if (event === "media") {
      const media = message.media as { payload?: string; track?: string; timestamp?: string | number; chunk?: number } | undefined;
      session.diagnostics.mediaFrames++;
      if (!session.streamId || !media?.payload || (message.streamId && message.streamId !== session.streamId)) { session.diagnostics.malformedFrames++; return; }
      const track = String(media.track ?? "inbound").toLowerCase();
      if (!media.track) session.diagnostics.missingTrackFrames++;
      if (track !== "inbound") { session.diagnostics.ignoredTrackFrames++; maybeReportDiagnostics(session); return; }
      session.diagnostics.inboundFrames++;
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(media.payload)) { session.diagnostics.malformedFrames++; return; }
      session.diagnostics.decodedBytes += Buffer.byteLength(media.payload, "base64");
      const timestamp = Number(media.timestamp);
      if (Number.isFinite(timestamp)) {
        if (session.diagnostics.firstMediaTimestampMs === null) session.diagnostics.firstMediaTimestampMs = timestamp;
        if (session.diagnostics.lastMediaTimestampMs !== null) {
          const gap = timestamp - session.diagnostics.lastMediaTimestampMs;
          if (gap < 0) session.diagnostics.timestampBackwards++;
          else if (gap > 30) session.diagnostics.timestampGaps++;
        }
        session.diagnostics.lastMediaTimestampMs = timestamp;
      }
      const chunk = Number(media.chunk);
      if (Number.isInteger(chunk)) {
        if (session.diagnostics.lastChunk !== null && chunk > session.diagnostics.lastChunk + 1) session.diagnostics.chunkGaps += chunk - session.diagnostics.lastChunk - 1;
        session.diagnostics.lastChunk = chunk;
      }
      const providerTimestamp = Number(media.timestamp);
      handleMedia(session, Buffer.from(media.payload, "base64"), Number.isFinite(providerTimestamp) ? providerTimestamp : undefined);
    }
  });
  socket.on("close", (code, reason) => {
    if (session.closed) return;
    session.closed = true; session.generation++; sessions.delete(session);
    sessionsClosed++;
    if (code !== 1000) abnormalSessionCloses++;
    session.turnAborter?.abort();
    if (session.lifetimeTimer) clearTimeout(session.lifetimeTimer);
    if (session.idleTimer) clearInterval(session.idleTimer);
    if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
    clearSilenceTimer(session);
    reportDiagnostics(session, "websocket_closed");
    void mediaEvent(session, "media_closed", { closeCode: code, closeReason: reason.toString(), stopCommands: session.diagnostics.stopCommands, lastTurnStatus: session.diagnostics.lastTurnStatus });
    releaseCallContext(session);
    queueRecordingSave(session);
  });
  socket.on("error", (error) => {
    if (session.closed) return;
    session.closed = true; session.generation++; sessions.delete(session);
    sessionsErrored++;
    session.turnAborter?.abort();
    if (session.lifetimeTimer) clearTimeout(session.lifetimeTimer);
    if (session.idleTimer) clearInterval(session.idleTimer);
    if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
    clearSilenceTimer(session);
    reportDiagnostics(session, "websocket_error");
    void mediaEvent(session, "media_closed", { error: true, errorCode: error instanceof Error ? error.name : "unknown", stopCommands: session.diagnostics.stopCommands });
    releaseCallContext(session);
    queueRecordingSave(session);
  });
});

httpServer.listen(port, "127.0.0.1", () => console.log(`Vobiz edge listening on 127.0.0.1:${port}; webhook paths and signed /ws only.`));
void deliverRecordings();
const deliveryTimer = setInterval(() => { void deliverRecordings(); }, 30_000);
deliveryTimer.unref?.();
const resourceTimer = setInterval(() => {
  const now = performance.now();
  const elapsedUs = Math.max(1, (now - lastResourceSample) * 1000);
  const cpu = process.cpuUsage(lastCpuSample);
  const active = [...sessions];
  const outboundBufferedBytes = active.reduce((sum, session) => sum + session.socket.bufferedAmount, 0);
  const pendingUtteranceBytes = active.reduce((sum, session) => sum + session.utteranceBytes, 0);
  const recordingCapturedBytes = active.reduce((sum, session) => sum + session.recordedBytes, 0);
  const recordingPendingBytes = active.reduce((sum, session) => sum + session.recordingPendingBytes, 0);
  peakOutboundBufferedBytes = Math.max(peakOutboundBufferedBytes, outboundBufferedBytes);
  peakUtteranceBytes = Math.max(peakUtteranceBytes, pendingUtteranceBytes);
  console.log(JSON.stringify({ event: "voice_runtime_metrics", activeSessions: active.length, peakSessionCount,
    sessionsAccepted, sessionsClosed, abnormalSessionCloses, sessionsErrored, failedMediaTurns, failedGreetings,
    outboundBufferedBytes, peakOutboundBufferedBytes, pendingUtteranceBytes, peakUtteranceBytes, recordingCapturedBytes, recordingPendingBytes,
    rssBytes: process.memoryUsage().rss, heapUsedBytes: process.memoryUsage().heapUsed,
    cpuPercent: Number(((cpu.user + cpu.system) / elapsedUs * 100).toFixed(2)),
    eventLoopDelayP95Ms: Number((loopDelay.percentile(95) / 1e6).toFixed(2)), voiceStages: voiceMetricSnapshot() }));
  lastResourceSample = now;
  lastCpuSample = process.cpuUsage();
  loopDelay.reset();
}, Math.max(1000, Number(process.env.VOBIZ_METRICS_INTERVAL_MS ?? 60_000) || 60_000));
resourceTimer.unref?.();
process.on("SIGTERM", () => {
  clearInterval(deliveryTimer);
  clearInterval(resourceTimer);
  loopDelay.disable();
  for (const session of sessions) session.socket.terminate();
  httpServer.close();
  void (async () => {
    await new Promise(resolve => setTimeout(resolve, 100));
    await Promise.race([Promise.allSettled([...pendingRecordingSaves]), new Promise(resolve => setTimeout(resolve, 25_000))]);
    process.exit(0);
  })();
});
