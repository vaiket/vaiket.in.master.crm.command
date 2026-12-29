import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const secret = "synthetic-l16-media-secret";
const edgeSecret = "synthetic-l16-edge-secret";
const fixture = await readFile("test-audio/male-hindi-16khz.wav");
assert.equal(fixture.readUInt32LE(24), 16000);
const inbound = [];
const events = [];
const crm = createServer(async (request, response) => {
  assert.equal(request.headers["x-vobiz-edge-secret"], edgeSecret);
  const chunks = []; for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (request.url.endsWith("/media-event")) { events.push(body); response.writeHead(200).end("{}"); return; }
  if (body.audio) inbound.push(Buffer.from(body.audio, "base64"));
  if (body.preload) { response.writeHead(200).end("{}"); return; }
  response.writeHead(200, { "x-vobiz-audio-codec": "mulaw", "x-vobiz-sample-rate": "8000" });
  response.end(Buffer.alloc(1600, 0x55));
});
crm.listen(0, "127.0.0.1"); await once(crm, "listening");
const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
const port = probe.address().port; probe.close(); await once(probe, "close");
const spool = await mkdtemp(join(tmpdir(), "vaiket-l16-spool-"));
const child = spawn(process.execPath, ["--import", "tsx", "backend/vobiz-edge/server.ts"], {
  env: { ...process.env, VOBIZ_EDGE_PORT: String(port), VOBIZ_CRM_INTERNAL_ORIGIN: `http://127.0.0.1:${crm.address().port}`,
    VOBIZ_RECORDING_SPOOL_DIR: spool, VOBIZ_MEDIA_SECRET: secret, VOBIZ_EDGE_SECRET: edgeSecret, VOBIZ_AUTH_TOKEN: "synthetic-token" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
child.stdout.on("data", chunk => { logs += chunk.toString(); });
child.stderr.on("data", chunk => { logs += chunk.toString(); });
let socket;
try {
  for (let i = 0; i < 100 && !logs.includes("Vobiz edge listening"); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.match(logs, /Vobiz edge listening/u);
  const callId = "synthetic-l16-call";
  const agentId = "synthetic-l16-agent";
  const conversationId = "synthetic-l16-conversation";
  const expires = String(Date.now() + 120000);
  const claims = `${callId}.${agentId}.${conversationId}.outgoing.false.0.1.${expires}`;
  const signature = createHmac("sha256", secret).update(claims).digest("hex");
  socket = new WebSocket(`ws://127.0.0.1:${port}/ws?callId=${callId}&agentId=${agentId}&conversationId=${conversationId}&direction=outgoing&recordingConsent=false&silenceTimeoutSeconds=0&aiRetryAttempts=1&expires=${expires}&signature=${signature}`);
  await once(socket, "open");
  let sequence = 0; let timestamp = 0;
  socket.send(JSON.stringify({ event: "start", sequenceNumber: sequence++, start: { callId, streamId: "l16-stream", tracks: ["inbound"], mediaFormat: { encoding: "audio/x-l16", sampleRate: 16000 } } }));
  const send = pcm => {
    const wire = Buffer.from(pcm);
    for (let i = 0; i < wire.length; i += 2) { const first = wire[i]; wire[i] = wire[i + 1]; wire[i + 1] = first; }
    socket.send(JSON.stringify({ event: "media", sequenceNumber: sequence++, streamId: "l16-stream", media: { track: "inbound", timestamp, payload: wire.toString("base64") } }));
    timestamp += 20;
  };
  for (let offset = 44; offset + 640 <= fixture.length; offset += 640) { send(fixture.subarray(offset, offset + 640)); await new Promise(resolve => setTimeout(resolve, 1)); }
  for (let i = 0; i < 45; i++) send(Buffer.alloc(640));
  for (let i = 0; i < 100 && !inbound.length && socket.readyState === WebSocket.OPEN; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(inbound.length, `16 kHz L16 speech was not dispatched: ${logs}`);
  assert.equal(inbound[0].readUInt32LE(24), 8000);
  assert.equal(inbound[0].readUInt16LE(22), 1);
  assert.ok(inbound[0].length > 44 + 8000);
  assert.ok(events.some(event => event.eventType === "media_started" && event.details?.sampleRate === 16000));
  console.log(JSON.stringify({ result: "passed", inboundCodec: "L16", inboundRate: 16000, sttWavRate: 8000, sttWavBytes: inbound[0].length }));
} finally {
  socket?.close(); child.kill(); crm.close(); await rm(spool, { recursive: true, force: true });
}
