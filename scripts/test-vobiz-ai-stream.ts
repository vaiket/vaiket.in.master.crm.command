import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { SarvamLiveTtsSession } from "../lib/ai/sarvam-live-tts";
import { acquireSarvamCall, closeSarvamCall } from "../lib/ai/sarvam-call-pool";

process.env.SARVAM_API_KEY = "offline-protocol-test-key";
async function main() {
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const observed: Array<Record<string, unknown>> = [];
let connections = 0;
server.on("connection", (socket) => {
  connections++;
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString()) as Record<string, unknown>;
    observed.push(message);
    if (message.type === "flush") {
      socket.send(JSON.stringify({ type: "audio", data: { audio: Buffer.from([0xff, 0x7f, 0x00]).toString("base64"), content_type: "audio/mulaw" } }));
      socket.send(JSON.stringify({ type: "event", data: { event_type: "final" } }));
      socket.send(JSON.stringify({ type: "audio", data: { audio: Buffer.from([0xaa]).toString("base64"), content_type: "audio/mulaw" } }));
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
session.close();
const pooledConfig = { callId: "synthetic-call-pool", languageCode: "hi-IN", speaker: "shubh_enhi_ads", model: "bulbul:v4-flash" as const,
  url: "ws://127.0.0.1:" + address.port + "/text-to-speech/ws" };
const firstPooled = await acquireSarvamCall(pooledConfig, () => undefined, new AbortController().signal);
firstPooled.sendText("पहला वाक्य।"); await firstPooled.flush(); firstPooled.close();
const connectedAfterFirst = connections;
const secondPooled = await acquireSarvamCall(pooledConfig, () => undefined, new AbortController().signal);
secondPooled.sendText("दूसरा वाक्य।"); await secondPooled.flush(); secondPooled.close();
assert.equal(connections, connectedAfterFirst, "Sarvam session was not reused across turns");
closeSarvamCall(pooledConfig.callId);
await new Promise((resolve) => server.close(resolve));
console.log(JSON.stringify({ result: "passed", network: "local fake Sarvam WebSocket", audioCodec: "mulaw", sampleRate: 8000, textChunks: 1, audioChunks: audio.length, pooledTurns: 2, pooledConnections: 1 }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
