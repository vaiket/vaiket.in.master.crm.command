import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { SarvamLiveTtsSession } from "../lib/ai/sarvam-live-tts";
import { ProviderError } from "../lib/ai/provider-error";
import { acquireSarvamCall, closeSarvamCall } from "../lib/ai/sarvam-call-pool";

process.env.SARVAM_API_KEY = "offline-protocol-test-key";
async function main() {
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const observed: Array<Record<string, unknown>> = [];
let connections = 0;
let disconnectNextFlush = false;
let rejectNextConfig = false;
server.on("connection", (socket) => {
  connections++;
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString()) as Record<string, unknown>;
    observed.push(message);
    if (message.type === "config" && rejectNextConfig) {
      rejectNextConfig = false;
      socket.send(JSON.stringify({ type: "error", data: { code: 422, message: "synthetic invalid speaker" } }));
    }
    if (message.type === "flush") {
      if (disconnectNextFlush) { disconnectNextFlush = false; socket.close(1011, "synthetic provider disconnect"); return; }
      socket.send(JSON.stringify({ type: "audio", data: { audio: Buffer.from([0xff, 0x7f, 0x00]).toString("base64"), content_type: "audio/mulaw" } }));
      socket.send(JSON.stringify({ type: "event", data: { event_type: "final" } }));
      setTimeout(() => {
        if (socket.readyState === 1) socket.send(JSON.stringify({ type: "audio", data: { audio: Buffer.from([0xaa]).toString("base64"), content_type: "audio/mulaw" } }));
      }, 20);
    }
  });
});

const audio: Buffer[] = [];
const session = await SarvamLiveTtsSession.open({
  languageCode: "hi-IN",
  speaker: "shubh_enhi_ads",
  model: "bulbul:v4-flash",
  url: "ws://127.0.0.1:" + address.port + "/text-to-speech/ws",
  onAudio: (chunk) => audio.push(chunk),
});
session.sendText("नमस्ते, seller profile में मदद चाहिए?");
await session.flush();
assert.equal(observed[0]?.type, "config");
const config = observed[0]?.data as Record<string, unknown>;
assert.equal(config.output_audio_codec, "mulaw");
assert.equal(config.speech_sample_rate, 8000);
assert.equal(observed[1]?.type, "text");
assert.equal(observed[2]?.type, "flush");
assert.equal(audio.length, 1);
assert.deepEqual([...audio[0]], [0xff, 0x7f, 0x00]);
await new Promise((resolve) => setTimeout(resolve, 40));
assert.equal(audio.length, 1, "audio after final was accepted into the completed turn");
session.close();
const pooledConfig = { callId: "synthetic-call-pool", languageCode: "hi-IN", speaker: "shubh_enhi_ads", model: "bulbul:v4-flash" as const,
  url: "ws://127.0.0.1:" + address.port + "/text-to-speech/ws" };
const firstTurnAudio: Buffer[] = [];
const firstPooled = await acquireSarvamCall(pooledConfig, chunk => firstTurnAudio.push(chunk), new AbortController().signal);
firstPooled.sendText("पहला वाक्य।"); await firstPooled.flush(); firstPooled.close();
const connectedAfterFirst = connections;
const nextTurnAudio: Buffer[] = [];
const secondPooled = await acquireSarvamCall(pooledConfig, chunk => nextTurnAudio.push(chunk), new AbortController().signal);
secondPooled.sendText("दूसरा वाक्य।"); await secondPooled.flush(); secondPooled.close();
assert.equal(connections, connectedAfterFirst + 1, "Sarvam turn did not receive an isolated provider socket");
await new Promise((resolve) => setTimeout(resolve, 40));
assert.equal(firstTurnAudio.length, 1, "late audio changed a completed turn");
assert.equal(nextTurnAudio.length, 1, "late audio from the completed turn reached the next turn");
assert.deepEqual([...nextTurnAudio[0]], [0xff, 0x7f, 0x00]);
closeSarvamCall(pooledConfig.callId);
const disconnectedConfig = { ...pooledConfig, callId: "synthetic-call-disconnect" };
const disconnectedTurn = await acquireSarvamCall(disconnectedConfig, () => undefined, new AbortController().signal);
disconnectNextFlush = true;
disconnectedTurn.sendText("Synthetic provider outage.");
await assert.rejects(disconnectedTurn.flush(), (error: unknown) => error instanceof ProviderError && error.code.startsWith("ws_closed_"));
disconnectedTurn.close();
rejectNextConfig = true;
const rejectedConfig = await SarvamLiveTtsSession.open({
  languageCode: "hi-IN", speaker: "synthetic-invalid-speaker", model: "bulbul:v4-flash",
  url: "ws://127.0.0.1:" + address.port + "/text-to-speech/ws", onAudio: () => undefined,
});
await new Promise(resolve => setTimeout(resolve, 10));
assert.throws(() => rejectedConfig.sendText("Synthetic greeting."),
  (error: unknown) => error instanceof ProviderError && error.code === "ws_provider_422");
rejectedConfig.close();
await new Promise((resolve) => server.close(resolve));
console.log(JSON.stringify({ result: "passed", network: "local fake Sarvam WebSocket", audioCodec: "mulaw", sampleRate: 8000, textChunks: 1, audioChunks: audio.length, isolatedTurns: 2, lateAudioCrossTurn: false, disconnectRecovery: "active turn rejected and socket discarded" }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
