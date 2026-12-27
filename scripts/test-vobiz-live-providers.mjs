import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";
import { transcribeWithGroq, respondWithGroq } from "../lib/ai/providers.ts";
import { getTtsProvider } from "../lib/ai/tts.ts";

config({ path: ".env.local" });
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const { data: agent, error: agentError } = await db.from("ai_agents")
  .select("id,name,greeting,language,voice,voice_name").eq("name", "Vaiket Seller Success AI").single();
if (agentError || !agent) throw new Error("The live call agent is unavailable for simulation.");
const fixture = await readFile("test-audio/female-hinglish-16khz.wav");
assert.equal(fixture.readUInt32LE(24), 16000);
assert.equal(fixture.readUInt16LE(22), 1);

const mediaSecret = "isolated-live-provider-media-secret";
const edgeSecret = "isolated-live-provider-edge-secret";
const stats = { greetingTtsBytes: 0, turnTtsBytes: 0, sttText: "", sttMs: 0, llmMs: 0, ttsGreetingMs: 0, ttsTurnMs: 0 };
const mediaEvents = [];
const pcmToMuLaw = (sample) => {
  const sign = sample < 0 ? 0x80 : 0;
  let value = Math.min(32635, Math.abs(sample)) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; exponent > 0 && !(value & mask); exponent--, mask >>= 1) { /* segment */ }
  return (~(sign | (exponent << 4) | ((value >> (exponent + 3)) & 15))) & 255;
};
const waitUntil = async (condition, timeoutMs = 30000) => {
  const until = Date.now() + timeoutMs;
  while (!condition() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(condition(), "Timed out waiting for the simulated media milestone.");
};

const crm = createServer(async (request, response) => {
  try {
    if (request.headers["x-vobiz-edge-secret"] !== edgeSecret) { response.writeHead(401).end(); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (request.url === "/api/telephony/vobiz/media-event") {
      mediaEvents.push(body);
      response.writeHead(200, { "content-type": "application/json" }).end('{"stored":true}');
      return;
    }
    if (request.url === "/api/telephony/vobiz/media-turn" && body.preload) {
      response.writeHead(200, { "content-type": "application/json" }).end('{"preloaded":true}');
      return;
    }
    if (request.url !== "/api/telephony/vobiz/media-turn") { response.writeHead(404).end(); return; }
    let reply = agent.greeting || "नमस्ते, मैं वैकेट से बोल रहा हूँ।";
    if (!body.greeting) {
      const audio = Buffer.from(body.audio, "base64");
      const transcribed = await transcribeWithGroq(new File([audio], "caller.wav", { type: "audio/wav" }), "Hindi", { deferUsage: true, model: "whisper-large-v3" });
      stats.sttText = transcribed.text.trim();
      stats.sttMs = transcribed.latencyMs;
      assert.ok(stats.sttText, "Groq did not transcribe the simulated customer audio.");
      const answer = await respondWithGroq([
        { role: "system", content: "You are Vaiket Seller Success AI. Reply briefly in Hindi or Hinglish." },
        { role: "user", content: stats.sttText },
      ], "openai/gpt-oss-20b", { deferUsage: true, maxAttempts: 1 });
      stats.llmMs = answer.latencyMs;
      reply = answer.text.trim();
      assert.ok(reply, "Groq returned no AI response.");
    }
    const tts = await getTtsProvider().stream({
      text: reply, languageCode: "hi-IN", speaker: agent.voice_name || agent.voice || undefined,
      model: process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" : "bulbul:v4-flash",
      sampleRate: 8000, codec: "mulaw", deferUsage: true,
    });
    assert.equal(tts.contentType, "audio/mulaw");
    if (body.greeting) stats.ttsGreetingMs = tts.latencyMs;
    else stats.ttsTurnMs = tts.latencyMs;
    response.writeHead(200, { "content-type": "application/octet-stream", "x-vobiz-audio-codec": "mulaw", "x-vobiz-sample-rate": "8000" });
    for await (const chunk of Readable.fromWeb(tts.body)) {
      if (body.greeting) stats.greetingTtsBytes += chunk.length;
      else stats.turnTtsBytes += chunk.length;
      response.write(chunk);
    }
    response.end();
  } catch (error) {
    if (!response.headersSent) response.writeHead(502, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
});
crm.listen(0, "127.0.0.1");
await once(crm, "listening");
const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const edgePort = probe.address().port;
probe.close();
await once(probe, "close");
const child = spawn(process.execPath, ["--import", "tsx", "backend/vobiz-edge/server.ts"], {
  env: { ...process.env, VOBIZ_EDGE_PORT: String(edgePort), VOBIZ_CRM_INTERNAL_ORIGIN: `http://127.0.0.1:${crm.address().port}`, VOBIZ_MEDIA_SECRET: mediaSecret, VOBIZ_EDGE_SECRET: edgeSecret },
  stdio: ["ignore", "pipe", "pipe"],
});
let edgeLog = "";
child.stdout.on("data", (chunk) => { edgeLog += chunk.toString(); });
child.stderr.on("data", (chunk) => { edgeLog += chunk.toString(); });
let socket;
try {
  await waitUntil(() => edgeLog.includes("Vobiz edge listening"), 10000);
  const callId = "isolated-provider-simulation";
  const conversationId = "isolated-provider-conversation";
  const expires = String(Date.now() + 120000);
  const claims = `${callId}.${agent.id}.${conversationId}.outgoing.false.0.1.${expires}`;
  const signature = createHmac("sha256", mediaSecret).update(claims).digest("hex");
  const url = `ws://127.0.0.1:${edgePort}/ws?callId=${callId}&agentId=${agent.id}&conversationId=${conversationId}&direction=outgoing&recordingConsent=false&silenceTimeoutSeconds=0&aiRetryAttempts=1&expires=${expires}&signature=${signature}`;
  socket = new WebSocket(url);
  await once(socket, "open");
  const observed = [];
  socket.on("message", (raw) => { observed.push({ ...JSON.parse(raw.toString()), receivedAt: Date.now() }); });
  let sequence = 0;
  socket.send(JSON.stringify({ sequenceNumber: sequence++, event: "start", start: { callId, streamId: "isolated-stream", tracks: ["inbound"], mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000 } } }));
  await waitUntil(() => observed.some((message) => message.event === "checkpoint"));
  const greetingFrames = observed.filter((message) => message.event === "playAudio");
  assert.ok(greetingFrames.length > 0 && stats.greetingTtsBytes > 0, "Real Sarvam greeting produced no Vobiz playback.");
  assert.equal(observed.filter((message) => message.event === "clearAudio").length, 0, "Silence cleared the greeting.");
  socket.send(JSON.stringify({ event: "playedStream", streamId: "isolated-stream" }));

  let timestamp = 0;
  let chunkNumber = 0;
  const sendMedia = (payload) => {
    socket.send(JSON.stringify({ sequenceNumber: sequence++, streamId: "isolated-stream", event: "media", media: { track: "inbound", timestamp: String(timestamp), chunk: chunkNumber++, payload: payload.toString("base64") } }));
    timestamp += 20;
  };
  const samples = Math.floor((fixture.length - 44) / 4);
  for (let start = 0; start < samples; start += 160) {
    const frame = Buffer.alloc(160, 0xff);
    for (let index = 0; index < 160 && start + index < samples; index++) {
      frame[index] = pcmToMuLaw(fixture.readInt16LE(44 + (start + index) * 4));
    }
    sendMedia(frame);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  for (let index = 0; index < 45; index++) {
    sendMedia(Buffer.alloc(160, 0xff));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await waitUntil(() => stats.turnTtsBytes > 0 && observed.filter((message) => message.event === "checkpoint").length >= 2, 45000);
  const turnFrames = observed.filter((message) => message.event === "playAudio").slice(greetingFrames.length);
  assert.ok(turnFrames.length > 10, "The AI reply did not play to completion.");
  assert.ok(turnFrames.every((message) => message.media.contentType === "audio/x-mulaw" && message.media.sampleRate === 8000));
  assert.ok(turnFrames.some((message) => Buffer.from(message.media.payload, "base64").length === 160));
  assert.ok(turnFrames.some((message) => Buffer.from(message.media.payload, "base64").some((byte) => byte !== 0xff)), "The AI reply is silent.");
  const meanFrameSpacingMs = Math.round((turnFrames.at(-1).receivedAt - turnFrames[0].receivedAt) / (turnFrames.length - 1));
  assert.ok(meanFrameSpacingMs >= 15 && meanFrameSpacingMs <= 80, "Vobiz playback frame pacing is outside the expected range.");
  console.log(JSON.stringify({ result: "passed", actualProviders: ["Groq STT", "GPT-OSS 20B", "Sarvam HTTP TTS"],
    greetingTtsBytes: stats.greetingTtsBytes, greetingPlaybackFrames: greetingFrames.length,
    sttText: stats.sttText, sttMs: stats.sttMs, llmMs: stats.llmMs, ttsGreetingMs: stats.ttsGreetingMs,
    turnTtsBytes: stats.turnTtsBytes, turnPlaybackFrames: turnFrames.length, turnTtsMs: stats.ttsTurnMs,
    meanFrameSpacingMs, clearAudioCount: observed.filter((message) => message.event === "clearAudio").length, mediaEvents: mediaEvents.length }));
} finally {
  socket?.close();
  child.kill();
  crm.close();
}
