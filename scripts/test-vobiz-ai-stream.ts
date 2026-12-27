import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { SarvamLiveTtsSession } from "../lib/ai/sarvam-live-tts";

process.env.SARVAM_API_KEY = "offline-protocol-test-key";
async function main() {
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const observed: Array<Record<string, unknown>> = [];
server.on("connection", (socket) => {
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString()) as Record<string, unknown>;
    observed.push(message);
    if (message.type === "flush") {
      socket.send(JSON.stringify({ type: "audio", data: { audio: Buffer.from([0xff, 0x7f, 0x00]).toString("base64"), content_type: "audio/mulaw" } }));
      socket.send(JSON.stringify({ type: "event", data: { event_type: "final" } }));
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
await new Promise((resolve) => server.close(resolve));
console.log(JSON.stringify({ result: "passed", network: "local fake Sarvam WebSocket", audioCodec: "mulaw", sampleRate: 8000, textChunks: 1, audioChunks: audio.length }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
