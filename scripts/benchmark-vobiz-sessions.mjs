import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import WebSocket from "ws";

const mediaSecret = "synthetic-benchmark-media-secret";
const edgeSecret = "synthetic-benchmark-edge-secret";
const wav = await readFile("test-audio/sarvam-stream-8khz.wav");
const crm = createServer(async (request, response) => {
  if (request.headers["x-vobiz-edge-secret"] !== edgeSecret) { response.writeHead(401); response.end(); return; }
  const chunks = []; for await (const chunk of request) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  if (request.url === "/api/telephony/vobiz/media-event") { response.writeHead(200); response.end('{"stored":true}'); return; }
  if (request.url === "/api/telephony/vobiz/media-turn" && body.preload) { response.writeHead(200); response.end('{"preloaded":true}'); return; }
  if (request.url === "/api/telephony/vobiz/media-turn" && body.greeting) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ audio: wav.toString("base64"), contentType: "audio/wav", allowInterruptions: true })); return;
  }
  response.writeHead(404); response.end();
});
crm.listen(0, "127.0.0.1"); await once(crm, "listening");
const crmPort = crm.address().port;
const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
const edgePort = probe.address().port; probe.close(); await once(probe, "close");
const spool = await mkdtemp(join(tmpdir(), "vaiket-voice-bench-"));
const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "backend/vobiz-edge/server.ts"], {
  env: { ...process.env, NODE_ENV: "test", VOBIZ_EDGE_PORT: String(edgePort), VOBIZ_CRM_INTERNAL_ORIGIN: `http://127.0.0.1:${crmPort}`,
    VOBIZ_RECORDING_SPOOL_DIR: spool, VOBIZ_MEDIA_SECRET: mediaSecret, VOBIZ_EDGE_SECRET: edgeSecret,
    VOBIZ_AUTH_TOKEN: "unused-synthetic-token", VOBIZ_MAX_CONCURRENT_SESSIONS: "50", VOBIZ_METRICS_INTERVAL_MS: "1000" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = ""; const metrics = [];
function capture(chunk) {
  logs += chunk.toString();
  for (const line of chunk.toString().split(/\r?\n/u)) {
    try { const value = JSON.parse(line); if (value.event === "voice_runtime_metrics") metrics.push(value); } catch { /* startup logs */ }
  }
}
child.stdout.on("data", capture); child.stderr.on("data", capture);
const delay = monitorEventLoopDelay({ resolution: 10 }); delay.enable();
const pct = (numbers, rank) => {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * rank) - 1]);
};
function processStats(pid) {
  try {
    if (process.platform === "win32") {
      const output = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${Number(pid)} | Select-Object WorkingSet64,CPU | ConvertTo-Json -Compress)`], { encoding: "utf8", timeout: 3000 });
      const value = JSON.parse(output); return { rssBytes: value.WorkingSet64, cpuSeconds: value.CPU };
    }
    const output = execFileSync("ps", ["-o", "rss=,pcpu=,time=", "-p", String(pid)], { encoding: "utf8", timeout: 3000 }).trim().split(/\s+/u);
    return { rssBytes: Number(output[0]) * 1024, cpuPercent: Number(output[1]), cpuTime: output[2] };
  } catch { return {}; }
}

try {
  for (let i = 0; i < 80 && !logs.includes("Vobiz edge listening"); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.match(logs, /Vobiz edge listening/u, logs);
  const reports = [];
  let nextCall = 1;
  for (const count of [1, 5, 10, 25, 50]) {
    const before = processStats(child.pid);
    const started = performance.now();
    const sockets = await Promise.all(Array.from({ length: count }, async () => {
      const callId = `bench-call-${String(nextCall++).padStart(8, "0")}`;
      const agentId = "synthetic-agent-0001"; const conversationId = "synthetic-conversation-0001";
      const direction = "outgoing"; const consent = false; const silence = 0; const retries = 1;
      const expires = String(Date.now() + 120_000);
      const signature = createHmac("sha256", mediaSecret).update(`${callId}.${agentId}.${conversationId}.${direction}.${consent}.${silence}.${retries}.${expires}`).digest("hex");
      const socket = new WebSocket(`ws://127.0.0.1:${edgePort}/ws?callId=${callId}&agentId=${agentId}&conversationId=${conversationId}&direction=${direction}&recordingConsent=false&silenceTimeoutSeconds=0&aiRetryAttempts=1&expires=${expires}&signature=${signature}`);
      const opened = once(socket, "open");
      const firstAudio = new Promise(resolve => socket.on("message", raw => {
        const message = JSON.parse(raw.toString()); if (message.event === "playAudio") resolve(performance.now() - started);
      }));
      await opened;
      socket.send(JSON.stringify({ sequenceNumber: 1, event: "start", start: { callId, streamId: `stream-${callId}`, tracks: ["inbound"], mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000 } } }));
      return { socket, firstAudio };
    }));
    const dispatch = await Promise.all(sockets.map(item => Promise.race([item.firstAudio, new Promise(resolve => setTimeout(() => resolve(null), 8000))])));
    assert.equal(dispatch.filter(Number.isFinite).length, count, `Expected first outbound dispatch for all ${count} synthetic sessions.`);
    const after = processStats(child.pid);
    reports.push({ activeSyntheticSessions: count, firstOutboundDispatchMs: {
      count: dispatch.filter(value => value !== null).length,
      p50: pct(dispatch.filter(Number.isFinite), .50), p95: pct(dispatch.filter(Number.isFinite), .95), p99: pct(dispatch.filter(Number.isFinite), .99),
    }, process: { before, after }, eventLoopDelayP95Ms: Number((delay.percentile(95) / 1e6).toFixed(2)) });
    for (const item of sockets) item.socket.close();
    await new Promise(resolve => setTimeout(resolve, 100));
    delay.reset();
  }
  await new Promise(resolve => setTimeout(resolve, 1100));
  console.log(JSON.stringify({ result: "passed", benchmark: "local synthetic media sessions; mocked CRM; no providers or calls", reports, edgeMetrics: metrics }));
} finally {
  delay.disable(); child.kill(); crm.close();
  if (!spool.startsWith(tmpdir())) throw new Error("Unexpected temporary benchmark directory.");
  await rm(spool, { recursive: true, force: true });
}
