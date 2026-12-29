import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import WebSocket from "ws";

const mediaSecret = "local-simulation-media-secret";
const edgeSecret = "local-simulation-edge-secret";
const fixtureIn = await readFile("test-audio/female-hinglish-16khz.wav");
const fixtureHindi = await readFile("test-audio/male-hindi-16khz.wav");
const fixtureEnglish = await readFile("test-audio/male-english-16khz.wav");
const fixtureEnglishSlow = await readFile("test-audio/male-english-slow-incomplete-16khz.wav");
const fixtureEnglishFast = await readFile("test-audio/male-english-fast-16khz.wav");
const fixtureOut = await readFile("test-audio/sarvam-stream-8khz.wav");
const turnCalls = [];
const mediaEvents = [];
let recordedAudio = null;
function pcmFromWav(wav, expectedRate) {
  let offset = 12; let rate = 0; let channels = 1; let data;
  while (offset + 8 <= wav.length) {
    const name = wav.toString("ascii", offset, offset + 4); const size = wav.readUInt32LE(offset + 4); const start = offset + 8;
    if (name === "fmt ") { channels = wav.readUInt16LE(start + 2); rate = wav.readUInt32LE(start + 4); }
    if (name === "data") { data = wav.subarray(start, start + size); break; }
    offset = start + size + (size & 1);
  }
  assert.equal(rate, expectedRate); assert.equal(channels, 1); return data;
}
const outPcm = pcmFromWav(fixtureOut, 8000);
const outMuLaw = Buffer.from(Array.from({ length: Math.floor(outPcm.length / 2) }, (_, index) => pcmToMuLaw(outPcm.readInt16LE(index * 2))));
const crm = createServer(async (request, response) => {
  if (request.headers["x-vobiz-edge-secret"] !== edgeSecret) { response.writeHead(401); response.end(); return; }
  const chunks = []; for await (const chunk of request) chunks.push(chunk);
  if (request.url === "/api/telephony/vobiz/recording") {
    recordedAudio = Buffer.concat(chunks);
    const checksumSha256 = String(request.headers["x-vobiz-checksum-sha256"] ?? "");
    assert.equal(createHash("sha256").update(recordedAudio).digest("hex"), checksumSha256);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ stored: true, checksumSha256 })); return;
  }
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (request.url === "/api/telephony/vobiz/media-event") { mediaEvents.push(body); response.writeHead(200, { "content-type": "application/json" }); response.end('{"stored":true}'); return; }
  if (request.url !== "/api/telephony/vobiz/media-turn") { response.writeHead(404); response.end(); return; }
  turnCalls.push(body);
  if (body.preload) { response.writeHead(200, { "content-type": "application/json" }); response.end('{"preloaded":true}'); return; }
  response.writeHead(200, { "content-type": "application/octet-stream", "x-vobiz-audio-codec": "mulaw", "x-vobiz-sample-rate": "8000", "x-vobiz-allow-interruptions": "true" });
  response.end(outMuLaw.subarray(0, 8000));
});
crm.listen(0, "127.0.0.1");
await once(crm, "listening");
const crmPort = crm.address().port;
const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const edgePort = probe.address().port;
probe.close(); await once(probe, "close");
const spoolDir = await mkdtemp(join(tmpdir(), "vaiket-recording-test-"));

const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "backend/vobiz-edge/server.ts"], {
  env: { ...process.env, VOBIZ_EDGE_PORT: String(edgePort), VOBIZ_CRM_INTERNAL_ORIGIN: `http://127.0.0.1:${crmPort}`, VOBIZ_RECORDING_SPOOL_DIR: spoolDir, VOBIZ_MEDIA_SECRET: mediaSecret, VOBIZ_EDGE_SECRET: edgeSecret, VOBIZ_AUTH_TOKEN: "unused-test-token", VOBIZ_VAD_END_SILENCE_MS: "600", VOBIZ_VAD_END_MIN_MS: "550", VOBIZ_VAD_END_BASE_MS: "600", VOBIZ_VAD_END_MAX_MS: "850" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
child.stdout.on("data", (chunk) => { logs += chunk.toString(); });
child.stderr.on("data", (chunk) => { logs += chunk.toString(); });
for (let i = 0; i < 50 && !logs.includes("Vobiz edge listening"); i++) await new Promise((resolve) => setTimeout(resolve, 100));
assert.match(logs, /Vobiz edge listening/, logs);

function pcmToMuLaw(sample) {
  const sign = sample < 0 ? 0x80 : 0;
  let value = Math.min(32635, Math.abs(sample)) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; exponent > 0 && !(value & mask); exponent--, mask >>= 1) {}
  return (~(sign | (exponent << 4) | ((value >> (exponent + 3)) & 15))) & 255;
}
const pcm = pcmFromWav(fixtureIn, 16000);
const muLaw = [];
for (let i = 0; i + 3 < pcm.length; i += 4) muLaw.push(pcmToMuLaw(Math.round(pcm.readInt16LE(i) * 0.08)));
const hindiPcm = pcmFromWav(fixtureHindi, 16000);
const hindiMuLaw = [];
for (let i = 0; i + 3 < hindiPcm.length; i += 4) hindiMuLaw.push(pcmToMuLaw(hindiPcm.readInt16LE(i)));
const englishPcm = pcmFromWav(fixtureEnglish, 16000);
const englishMuLaw = [];
for (let i = 0; i + 3 < englishPcm.length; i += 4) englishMuLaw.push(pcmToMuLaw(englishPcm.readInt16LE(i)));
const englishSlowPcm = pcmFromWav(fixtureEnglishSlow, 16000);
const englishSlowNoisyMuLaw = [];
for (let i = 0; i + 3 < englishSlowPcm.length; i += 4) englishSlowNoisyMuLaw.push(pcmToMuLaw(Math.max(-32768, Math.min(32767, englishSlowPcm.readInt16LE(i) + ((i * 73) % 181) - 90))));
const englishFastPcm = pcmFromWav(fixtureEnglishFast, 16000);
const englishFastMuLaw = [];
for (let i = 0; i + 3 < englishFastPcm.length; i += 4) englishFastMuLaw.push(pcmToMuLaw(englishFastPcm.readInt16LE(i)));
const callId = "sim-call-12345678";
const agentId = "sim-agent-12345678";
const conversationId = "sim-conversation-12345678";
const direction = "outgoing";
const recordingConsent = true;
const silenceTimeoutSeconds = 45;
const aiRetryAttempts = 1;
const expires = String(Date.now() + 60_000);
const signature = createHmac("sha256", mediaSecret).update(`${callId}.${agentId}.${conversationId}.${direction}.${recordingConsent}.${silenceTimeoutSeconds}.${aiRetryAttempts}.${expires}`).digest("hex");
const url = `ws://127.0.0.1:${edgePort}/ws?callId=${callId}&agentId=${agentId}&conversationId=${conversationId}&direction=${direction}&recordingConsent=true&silenceTimeoutSeconds=${silenceTimeoutSeconds}&aiRetryAttempts=${aiRetryAttempts}&expires=${expires}&signature=${signature}`;
const socket = new WebSocket(url);
await once(socket, "open");
const observed = [];
socket.on("message", (raw) => { observed.push(JSON.parse(raw.toString())); });
let sequenceNumber = 0; let timestamp = 0; let mediaChunk = 0;
socket.send(JSON.stringify({ sequenceNumber: sequenceNumber++, event: "start", start: { callId, streamId: "sim-stream-1", tracks: ["inbound"], mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000 } } }));
for (let i = 0; i < 100 && !turnCalls.some((turn) => turn.greeting === true); i++) await new Promise((resolve) => setTimeout(resolve, 10));
assert.ok(turnCalls.some((turn) => turn.greeting === true), `agent greeting turn was not requested after WebSocket start; calls: ${JSON.stringify(turnCalls.map(({ greeting, preload }) => ({ greeting, preload }))) }; logs: ${logs}`);
function sendMedia(payload) { socket.send(JSON.stringify({ sequenceNumber: sequenceNumber++, streamId: "sim-stream-1", event: "media", media: { track: "inbound", timestamp: String(timestamp), chunk: mediaChunk++, payload } })); timestamp += 20; }

const silence = Buffer.alloc(160, 0xff).toString("base64");
const naturalPauseFrame = Math.floor((muLaw.length / 2) / 160) * 160;
let checkedNaturalPause = false;
for (let i = 0; i < muLaw.length; i += 160) {
  sendMedia(Buffer.from(muLaw.slice(i, i + 160)).toString("base64"));
  if (i === naturalPauseFrame) {
    const callerTurnsBeforePause = turnCalls.filter((turn) => typeof turn.audio === "string").length;
    for (let pause = 0; pause < 22; pause++) sendMedia(silence);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(turnCalls.filter((turn) => typeof turn.audio === "string").length, callerTurnsBeforePause, "440 ms speech pause prematurely split a caller turn");
    checkedNaturalPause = true;
  }
  await new Promise((resolve) => setTimeout(resolve, 1));
}
assert.ok(checkedNaturalPause, "natural pause check was not exercised");
for (let i = 0; i < 45; i++) {
  sendMedia(silence);
  await new Promise((resolve) => setTimeout(resolve, 1));
}
for (let i = 0; i < 150 && (!turnCalls.some((turn) => turn.greeting === true) || !observed.some((message) => message.event === "playAudio")); i++) await new Promise((resolve) => setTimeout(resolve, 100));
assert.ok(turnCalls.some((turn) => turn.greeting === true), "agent greeting turn was not requested");
assert.ok(turnCalls.some((turn) => typeof turn.audio === "string"), `expected one simulated caller turn; logs: ${logs}`);
assert.ok(turnCalls.some((turn) => turn.preload === true), "agent context and TTS were not preloaded at stream start");
assert.ok(turnCalls.every((turn) => turn.callId === callId && turn.agentId === agentId));
const playback = observed.find((message) => message.event === "playAudio");
assert.ok(playback, "Vobiz playback command was not produced");
assert.equal(playback.media.contentType, "audio/x-mulaw");
assert.equal(playback.media.sampleRate, 8000);
assert.ok(Buffer.from(playback.media.payload, "base64").length > 0);
for (let i = 0; i < 100 && !observed.some((message) => message.event === "checkpoint"); i++) await new Promise((resolve) => setTimeout(resolve, 100));
assert.ok(observed.some((message) => message.event === "checkpoint"), "turn checkpoint missing");
socket.send(JSON.stringify({ event: "playedStream", streamId: "sim-stream-1", name: observed.find((message) => message.event === "checkpoint")?.name }));

let loudestOffset = 0; let loudestRms = 0;
for (let offset = 0; offset + 160 < muLaw.length; offset += 160) {
  let energy = 0;
  for (let i = offset; i < offset + 160; i++) { const encoded = muLaw[i]; const sign = (encoded & 0x80) ? -1 : 1; const magnitude = (~encoded) & 0x7f; const sample = sign * ((magnitude & 15) * 8 + 132) * 2 ** ((magnitude >> 4) & 7); energy += sample * sample; }
  const level = Math.sqrt(energy / 160);
  if (level > loudestRms) { loudestRms = level; loudestOffset = offset; }
}
const speechFrame = Buffer.from(muLaw.slice(loudestOffset, loudestOffset + 160)).toString("base64");
const firstPlaybackFrames = observed.filter((message) => message.event === "playAudio").length;
for (let i = 0; i < hindiMuLaw.length; i += 160) {
  sendMedia(Buffer.from(hindiMuLaw.slice(i, i + 160)).toString("base64"));
  await new Promise((resolve) => setTimeout(resolve, 1));
}
for (let i = 0; i < 45; i++) sendMedia(silence);
for (let i = 0; i < 150 && observed.filter((message) => message.event === "playAudio").length <= firstPlaybackFrames; i++) await new Promise((resolve) => setTimeout(resolve, 100));
const secondPlaybackFrames = observed.filter((message) => message.event === "playAudio").length;
assert.ok(secondPlaybackFrames > firstPlaybackFrames, "Hindi response was not played");
for (let i = 0; i < 9; i++) sendMedia(speechFrame);
const shortTurnCountBeforePause = turnCalls.filter((turn) => typeof turn.audio === "string").length;
for (let i = 0; i < 35; i++) sendMedia(silence);
await new Promise((resolve) => setTimeout(resolve, 50));
assert.equal(turnCalls.filter((turn) => typeof turn.audio === "string").length, shortTurnCountBeforePause, "700 ms pause in a slow, incomplete utterance prematurely dispatched a turn");
for (let i = 0; i < 9; i++) sendMedia(speechFrame);
for (let i = 0; i < 45; i++) sendMedia(silence);
for (let i = 0; i < 150 && observed.filter((message) => message.event === "playAudio").length <= secondPlaybackFrames; i++) await new Promise((resolve) => setTimeout(resolve, 100));
const thirdPlaybackFrames = observed.filter((message) => message.event === "playAudio").length;
assert.ok(thirdPlaybackFrames > secondPlaybackFrames, "short acknowledgement response was not played");
for (let i = 0; i < 35; i++) sendMedia(speechFrame);
for (let i = 0; i < 45; i++) sendMedia(silence);
for (let i = 0; i < 150 && observed.filter((message) => message.event === "playAudio").length <= thirdPlaybackFrames; i++) await new Promise((resolve) => setTimeout(resolve, 100));
assert.ok(observed.filter((message) => message.event === "playAudio").length > thirdPlaybackFrames, "medium acknowledgement response was not played");
const beforeEnglishTurns = turnCalls.filter((turn) => typeof turn.audio === "string").length;
const beforeEnglishPlayback = observed.filter((message) => message.event === "playAudio").length;
const englishPauseFrame = Math.floor((englishMuLaw.length / 2) / 160) * 160;
let checkedEnglishPause = false;
for (let i = 0; i < englishMuLaw.length; i += 160) {
  sendMedia(Buffer.from(englishMuLaw.slice(i, i + 160)).toString("base64"));
  if (i === englishPauseFrame) {
    for (let pause = 0; pause < 22; pause++) sendMedia(silence);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(turnCalls.filter((turn) => typeof turn.audio === "string").length, beforeEnglishTurns, "English natural pause prematurely dispatched a caller turn");
    checkedEnglishPause = true;
  }
  await new Promise((resolve) => setTimeout(resolve, 1));
}
assert.ok(checkedEnglishPause, "English pause fixture was not exercised");
for (let i = 0; i < 45; i++) sendMedia(silence);
for (let i = 0; i < 150 && (turnCalls.filter((turn) => typeof turn.audio === "string").length <= beforeEnglishTurns || observed.filter((message) => message.event === "playAudio").length <= beforeEnglishPlayback); i++) await new Promise((resolve) => setTimeout(resolve, 100));
assert.ok(turnCalls.filter((turn) => typeof turn.audio === "string").length > beforeEnglishTurns, "English caller turn was not dispatched");
let englishPlaybackFrames = observed.filter((message) => message.event === "playAudio").length;
assert.ok(englishPlaybackFrames > beforeEnglishPlayback, "English caller response was not played");
for (const [label, frames] of [["slow incomplete English with low background noise", englishSlowNoisyMuLaw], ["fast English", englishFastMuLaw]]) {
  const turnsBefore = turnCalls.filter((turn) => typeof turn.audio === "string").length;
  const playbackBefore = observed.filter((message) => message.event === "playAudio").length;
  for (let i = 0; i < frames.length; i += 160) {
    sendMedia(Buffer.from(frames.slice(i, i + 160)).toString("base64"));
    if (label.startsWith("slow") && i === Math.floor((frames.length / 2) / 160) * 160) {
      for (let pause = 0; pause < 22; pause++) sendMedia(silence);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(turnCalls.filter((turn) => typeof turn.audio === "string").length, turnsBefore, "slow incomplete English was cut off at its natural pause");
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  for (let i = 0; i < 45; i++) sendMedia(silence);
  for (let i = 0; i < 150 && (turnCalls.filter((turn) => typeof turn.audio === "string").length <= turnsBefore || observed.filter((message) => message.event === "playAudio").length <= playbackBefore); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(turnCalls.filter((turn) => typeof turn.audio === "string").length > turnsBefore, `${label} turn was not dispatched`);
  englishPlaybackFrames = observed.filter((message) => message.event === "playAudio").length;
  assert.ok(englishPlaybackFrames > playbackBefore, `${label} response was not played`);
}
for (let i = 0; i < 8; i++) sendMedia(speechFrame);
for (let i = 0; i < 20 && !observed.some((message) => message.event === "clearAudio"); i++) await new Promise((resolve) => setTimeout(resolve, 20));
assert.ok(observed.some((message) => message.event === "clearAudio"), "barge-in did not clear queued playback");
const firstInterruptClearCount = observed.filter((message) => message.event === "clearAudio").length;
for (let i = 0; i < 45; i++) sendMedia(silence);
for (let i = 0; i < 150 && observed.filter((message) => message.event === "playAudio").length <= englishPlaybackFrames; i++) await new Promise((resolve) => setTimeout(resolve, 100));
assert.ok(observed.filter((message) => message.event === "playAudio").length > englishPlaybackFrames, "response after first interruption was not played");
for (let i = 0; i < 8; i++) sendMedia(speechFrame);
for (let i = 0; i < 20 && observed.filter((message) => message.event === "clearAudio").length <= firstInterruptClearCount; i++) await new Promise((resolve) => setTimeout(resolve, 20));
assert.ok(observed.filter((message) => message.event === "clearAudio").length > firstInterruptClearCount, "repeated interruption did not clear the new playback");
socket.close();
for (let i = 0; i < 30 && !mediaEvents.some((event) => event.eventType === "media_diagnostics" && event.details?.reason === "websocket_closed"); i++) await new Promise((resolve) => setTimeout(resolve, 50));
for (let i = 0; i < 60 && !recordedAudio; i++) await new Promise((resolve) => setTimeout(resolve, 50));
child.kill();
crm.close();
if (dirname(resolve(spoolDir)) !== resolve(tmpdir()) || !basename(spoolDir).startsWith("vaiket-recording-test-")) throw new Error("Unexpected recording test directory.");
await rm(spoolDir, { recursive: true, force: true });
const finalDiagnostics = mediaEvents.find((event) => event.eventType === "media_diagnostics" && event.details?.reason === "websocket_closed")?.details;
assert.ok(mediaEvents.some((event) => event.eventType === "media_started" && event.details?.tracks?.includes("inbound")), "inbound track diagnostic missing");
assert.ok(finalDiagnostics?.inboundFrames > 0, "inbound media frames were not counted");
assert.ok(finalDiagnostics?.pcmuPayloadBytes > 0, "raw PCMU bytes were not counted");
assert.ok(finalDiagnostics?.pcmuSilenceBytes >= 45 * 160, "raw PCMU silence bytes were not counted");
assert.ok(finalDiagnostics?.pcmuAllSilenceFrames >= 45, "raw PCMU silence frames were not counted");
assert.ok(finalDiagnostics?.speechFrames > 0, "VAD did not detect the attenuated caller audio");
assert.ok(finalDiagnostics?.speechDuringPlaybackFrames > 0, "caller audio was not processed during AI playback");
assert.ok(finalDiagnostics?.dispatchedTurns >= 2, "caller audio after playback did not dispatch a second turn");
const endpointThresholds = mediaEvents.filter((event) => event.eventType === "media_diagnostics" && event.details?.reason === "stt_dispatched").map((event) => event.details?.lastEndpointThresholdMs);
assert.ok(endpointThresholds.includes(550), `long clean speech did not use the safer adaptive endpoint threshold: ${endpointThresholds}`);
assert.ok(endpointThresholds.includes(850), `short speech did not use the conservative endpoint threshold: ${endpointThresholds}`);
assert.ok(endpointThresholds.includes(600), `medium-length speech did not use the base endpoint threshold: ${endpointThresholds}`);
assert.ok(finalDiagnostics?.sequenceGaps === 0 && finalDiagnostics?.chunkGaps === 0, "media sequence or chunk gaps were reported");
assert.ok(recordedAudio, "consented recording was not posted to the CRM storage endpoint");
const recording = recordedAudio;
assert.equal(recording.toString("ascii", 0, 4), "RIFF", "stored recording is not a WAV file");
assert.equal(recording.readUInt32LE(24), 8000, "stored recording is not 8 kHz");
assert.equal(recording.readUInt16LE(22), 2, "recording must contain separate inbound and outbound channels");
const audioData = recording.subarray(44);
let inboundPeak = 0; let outboundPeak = 0;
for (let offset = 0; offset + 4 <= audioData.length; offset += 4) {
  inboundPeak = Math.max(inboundPeak, Math.abs(audioData.readInt16LE(offset)));
  outboundPeak = Math.max(outboundPeak, Math.abs(audioData.readInt16LE(offset + 2)));
}
assert.ok(inboundPeak > 0, "recorded customer channel is silent");
assert.ok(outboundPeak > 0, "recorded agent channel is silent");
console.log(JSON.stringify({ result: "passed", syntheticSpeechFixtures: ["Hinglish female", "Hindi male", "English male local TTS", "English slow incomplete with low synthetic noise", "English fast", "short and medium acknowledgements from the Hinglish fixture"], englishPauseMs: 440, endpointThresholdsMs: endpointThresholds, inboundFrames: finalDiagnostics.inboundFrames, speechFrames: finalDiagnostics.speechFrames, speechDuringPlaybackFrames: finalDiagnostics.speechDuringPlaybackFrames, speechDuringProcessingFrames: finalDiagnostics.speechDuringProcessingFrames, speechOnsets: finalDiagnostics.speechOnsets, dispatchedTurns: finalDiagnostics.dispatchedTurns, ignoredTrackFrames: finalDiagnostics.ignoredTrackFrames, rmsPeak: finalDiagnostics.maxRms, vadThreshold: finalDiagnostics.lastThresholdRms, playAudioChunks: finalDiagnostics.playAudioChunks, clearAudioCount: finalDiagnostics.clearAudioCount, sequenceGaps: finalDiagnostics.sequenceGaps, chunkGaps: finalDiagnostics.chunkGaps, recordingBytes: recording.length, recordingSampleRate: recording.readUInt32LE(24), recordingChannels: recording.readUInt16LE(22), inboundPeak, outboundPeak }));
