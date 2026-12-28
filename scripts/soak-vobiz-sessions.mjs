import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import WebSocket from "ws";

const readArg = (name, fallback) => {
  const match = process.argv.slice(2).find(value => value.startsWith(`${name}=`));
  return match ? match.slice(name.length + 1) : fallback;
};
const sessionsTarget = Number(readArg("--sessions", "50"));
const durationMinutes = Number(readArg("--minutes", "30"));
assert.ok([10, 25, 50].includes(sessionsTarget), "Use --sessions=10, 25, or 50.");
assert.ok(Number.isFinite(durationMinutes) && durationMinutes >= 1 && durationMinutes <= 60, "Use --minutes=1 through 60.");
const durationMs = durationMinutes * 60_000;
const mediaSecret = "m07-synthetic-media-signing-secret";
const edgeSecret = "m07-synthetic-internal-secret";
const fixture = await readFile("test-audio/sarvam-stream-8khz.wav");
const crm = createServer(async (request, response) => {
  if (request.headers["x-vobiz-edge-secret"] !== edgeSecret) { response.writeHead(401); response.end(); return; }
  const chunks = []; for await (const chunk of request) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  if (request.url === "/api/telephony/vobiz/media-event") { response.writeHead(200); response.end('{"stored":true}'); return; }
  if (request.url === "/api/telephony/vobiz/media-turn" && body.preload) { response.writeHead(200); response.end('{"preloaded":true}'); return; }
  if (request.url === "/api/telephony/vobiz/media-turn" && body.greeting) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ audio: fixture.toString("base64"), contentType: "audio/wav", allowInterruptions: true })); return;
  }
  response.writeHead(404); response.end();
});
crm.listen(0, "127.0.0.1"); await once(crm, "listening");
const crmPort = crm.address().port;
const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
const edgePort = probe.address().port; probe.close(); await once(probe, "close");
const spool = await mkdtemp(join(tmpdir(), "vaiket-voice-soak-"));
const child = spawn(process.execPath, ["--expose-gc", "--inspect=127.0.0.1:0", "node_modules/tsx/dist/cli.mjs", "backend/vobiz-edge/server.ts"], {
  env: { ...process.env, NODE_ENV: "test", VOBIZ_EDGE_PORT: String(edgePort), VOBIZ_CRM_INTERNAL_ORIGIN: `http://127.0.0.1:${crmPort}`,
    VOBIZ_RECORDING_SPOOL_DIR: spool, VOBIZ_MEDIA_SECRET: mediaSecret, VOBIZ_EDGE_SECRET: edgeSecret,
    VOBIZ_AUTH_TOKEN: "unused-synthetic-token", VOBIZ_MAX_CONCURRENT_SESSIONS: "50", VOBIZ_METRICS_INTERVAL_MS: "5000" },
  stdio: ["ignore", "pipe", "pipe"],
});
let textBuffer = "";
let debuggerUrl = "";
const metrics = [];
const lineLog = [];
const clients = new Map();
const reconnectTimers = new Set();
let stopping = false;
let connectionCount = 0;
let reconnectCount = 0;
let closeCount = 0;
let errorCount = 0;
let mediaFramesSent = 0;
let firstAudioCount = 0;
let failedInitialAudio = 0;
const startedAt = Date.now();
function percentile(values, rank) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * rank) - 1]);
}
function capture(chunk) {
  textBuffer += chunk.toString();
  const lines = textBuffer.split(/\r?\n/u);
  textBuffer = lines.pop() ?? "";
  for (const line of lines) {
    if (!line) continue;
    if (!debuggerUrl) debuggerUrl = line.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:[^\s]+)/u)?.[1] ?? "";
    try {
      const value = JSON.parse(line);
      if (value.event === "voice_runtime_metrics") metrics.push(value);
    } catch { /* startup and diagnostic lines are not stored in report output */ }
    if (lineLog.length < 30) lineLog.push(line.slice(0, 240));
  }
}
child.stdout.on("data", capture);
child.stderr.on("data", capture);

function makeClient(index, initial = false) {
  const callId = `m07-soak-call-${String(index).padStart(3, "0")}`;
  const agentId = "synthetic-agent-m07";
  const conversationId = `m07-soak-conversation-${String(index).padStart(3, "0")}`;
  const expires = String(Date.now() + 120_000);
  const signature = createHmac("sha256", mediaSecret).update(`${callId}.${agentId}.${conversationId}.outgoing.false.0.1.${expires}`).digest("hex");
  const socket = new WebSocket(`ws://127.0.0.1:${edgePort}/ws?callId=${callId}&agentId=${agentId}&conversationId=${conversationId}&direction=outgoing&recordingConsent=false&silenceTimeoutSeconds=0&aiRetryAttempts=1&expires=${expires}&signature=${signature}`);
  const state = { socket, sequence: 1, chunk: 1, timestamp: 20, firstAudio: false };
  clients.set(index, state);
  connectionCount++;
  let firstAudioResolve;
  let firstAudioReject;
  const firstAudio = new Promise((resolve, reject) => { firstAudioResolve = resolve; firstAudioReject = reject; });
  socket.on("open", () => {
    socket.send(JSON.stringify({ sequenceNumber: 0, event: "start", start: { callId, streamId: `stream-${callId}`, tracks: ["inbound"], mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000 } } }));
  });
  socket.on("message", raw => {
    try {
      const message = JSON.parse(raw.toString());
      if (message.event === "playAudio" && !state.firstAudio) {
        state.firstAudio = true;
        firstAudioCount++;
        firstAudioResolve();
      }
    } catch { /* synthetic test ignores malformed response frames */ }
  });
  socket.on("error", () => { errorCount++; if (!state.firstAudio) firstAudioReject(new Error("Synthetic WebSocket failed before first audio.")); });
  socket.on("close", () => {
    closeCount++;
    if (clients.get(index) === state) clients.delete(index);
    if (initial && !state.firstAudio) failedInitialAudio++;
    if (!stopping) {
      reconnectCount++;
      const timer = setTimeout(() => { reconnectTimers.delete(timer); if (!stopping && !clients.has(index)) makeClient(index); }, 250);
      reconnectTimers.add(timer);
    }
  });
  return { state, firstAudio };
}

async function forceGcAndReadMemory() {
  if (!debuggerUrl) throw new Error("Node inspector did not publish its loopback URL.");
  const socket = new WebSocket(debuggerUrl, { handshakeTimeout: 5000, perMessageDeflate: false });
  await once(socket, "open");
  const result = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Node inspector GC request timed out.")), 5000);
    socket.on("message", raw => {
      try {
        const value = JSON.parse(raw.toString());
        if (value.id !== 1) return;
        clearTimeout(timeout);
        resolve(value.result?.result?.value);
      } catch (error) { clearTimeout(timeout); reject(error); }
    });
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "global.gc(); JSON.stringify(process.memoryUsage())", returnByValue: true } }));
  });
  socket.close();
  return JSON.parse(String(result));
}

try {
  for (let i = 0; i < 100 && (!debuggerUrl || !lineLog.some(line => line.includes("Vobiz edge listening"))); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(debuggerUrl && lineLog.some(line => line.includes("Vobiz edge listening")), "Voice edge failed to start.");
  const initial = Array.from({ length: sessionsTarget }, (_, index) => makeClient(index + 1, true));
  await Promise.all(initial.map(item => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Initial WebSocket handshake timed out.")), 10000);
    item.state.socket.once("open", () => { clearTimeout(timer); resolve(); });
    item.state.socket.once("error", error => { clearTimeout(timer); reject(error); });
  })));
  await Promise.all(initial.map(item => Promise.race([item.firstAudio, new Promise((_, reject) => setTimeout(() => reject(new Error("Initial greeting dispatch timed out.")), 10000))])));
  assert.equal(firstAudioCount, sessionsTarget, "Not all sessions received a greeting dispatch.");

  const heartbeat = setInterval(() => {
    for (const state of clients.values()) {
      if (state.socket.readyState !== WebSocket.OPEN) continue;
      state.socket.send(JSON.stringify({ sequenceNumber: state.sequence++, streamId: undefined,
        event: "media", media: { track: "inbound", timestamp: String(state.timestamp), chunk: state.chunk++, payload: Buffer.alloc(160, 0xff).toString("base64") } }));
      state.timestamp += 20;
      mediaFramesSent++;
    }
  }, 15_000);
  const progress = setInterval(() => {
    const current = metrics.at(-1);
    console.log(JSON.stringify({ event: "voice_soak_progress", targetSessions: sessionsTarget, elapsedSeconds: Math.round((Date.now() - startedAt) / 1000), connectedClients: clients.size,
      connectionCount, reconnectCount, closeCount, errorCount, mediaFramesSent,
      edgeActiveSessions: current?.activeSessions ?? null, rssBytes: current?.rssBytes ?? null, heapUsedBytes: current?.heapUsedBytes ?? null,
      cpuPercent: current?.cpuPercent ?? null, eventLoopDelayP95Ms: current?.eventLoopDelayP95Ms ?? null,
      outboundBufferedBytes: current?.outboundBufferedBytes ?? null, pendingUtteranceBytes: current?.pendingUtteranceBytes ?? null }));
  }, 30_000);
  heartbeat.unref(); progress.unref();
  await new Promise(resolve => setTimeout(resolve, durationMs));
  clearInterval(heartbeat); clearInterval(progress);
  const connectedAtEnd = clients.size;
  stopping = true;
  for (const timer of reconnectTimers) clearTimeout(timer);
  reconnectTimers.clear();
  for (const state of clients.values()) state.socket.close(1000, "Synthetic soak complete");
  await new Promise(resolve => setTimeout(resolve, 12_000));
  const lastZeroSession = [...metrics].reverse().find(value => value.activeSessions === 0);
  assert.equal(clients.size, 0, "Client map did not clean up after closing sessions.");
  assert.equal(lastZeroSession?.activeSessions, 0, "Edge did not report full session cleanup.");
  const afterGc = await forceGcAndReadMemory();
  const edgeResource = key => metrics.map(item => item[key]).filter(Number.isFinite);
  const summary = {
    result: "passed", environment: "local synthetic sessions; mocked CRM; no providers or calls", sessionsTarget, durationMinutes,
    connectionCount, reconnectCount, closeCount, errorCount, mediaFramesSent, connectedAtEnd, firstAudioCount, failedInitialAudio,
    edgeMetricSamples: metrics.length,
    resources: Object.fromEntries(["rssBytes", "heapUsedBytes", "cpuPercent", "eventLoopDelayP95Ms", "outboundBufferedBytes", "peakOutboundBufferedBytes", "pendingUtteranceBytes", "peakUtteranceBytes", "recordingBufferedBytes"]
      .map(key => [key, { p50: percentile(edgeResource(key), .5), p95: percentile(edgeResource(key), .95), p99: percentile(edgeResource(key), .99), max: edgeResource(key).length ? Math.max(...edgeResource(key)) : null }])),
    cleanup: { edgeActiveSessions: lastZeroSession.activeSessions, sessionsAccepted: lastZeroSession.sessionsAccepted, sessionsClosed: lastZeroSession.sessionsClosed,
      abnormalSessionCloses: lastZeroSession.abnormalSessionCloses, sessionsErrored: lastZeroSession.sessionsErrored,
      forcedGcMemory: afterGc, postGcMetric: metrics.at(-1) ?? null },
  };
  console.log(JSON.stringify(summary));
} finally {
  stopping = true;
  for (const timer of reconnectTimers) clearTimeout(timer);
  for (const state of clients.values()) if (state.socket.readyState === WebSocket.OPEN || state.socket.readyState === WebSocket.CONNECTING) state.socket.terminate();
  child.kill();
  crm.close();
  if (!spool.startsWith(tmpdir())) throw new Error("Unexpected temporary soak spool directory.");
  await rm(spool, { recursive: true, force: true });
}
