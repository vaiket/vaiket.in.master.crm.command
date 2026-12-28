import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import WebSocket from "ws";

const probe = createServer();
probe.listen(0, "127.0.0.1"); await once(probe, "listening");
const port = probe.address().port;
probe.close(); await once(probe, "close");
const spoolDir = await mkdtemp(join(tmpdir(), "vaiket-recording-test-"));
const secret = "synthetic-session-secret";
const edge = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "backend/vobiz-edge/server.ts"], {
  env: { ...process.env, VOBIZ_EDGE_PORT: String(port), VOBIZ_CRM_INTERNAL_ORIGIN: "http://127.0.0.1:1", VOBIZ_RECORDING_SPOOL_DIR: spoolDir,
    VOBIZ_MEDIA_SECRET: secret, VOBIZ_EDGE_SECRET: "synthetic-edge-secret",
    VOBIZ_AUTH_TOKEN: "synthetic-webhook-secret", VOBIZ_MAX_CONCURRENT_SESSIONS: "1", VOBIZ_METRICS_INTERVAL_MS: "1000" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
edge.stdout.on("data", chunk => { logs += chunk.toString(); });
edge.stderr.on("data", chunk => { logs += chunk.toString(); });
let first;
try {
  for (let i = 0; i < 80 && !logs.includes("Vobiz edge listening"); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.match(logs, /Vobiz edge listening/);
  const urlFor = callId => {
    const agentId = "synthetic-agent-0001"; const conversationId = "synthetic-conversation-0001";
    const direction = "outgoing"; const consent = false; const silence = 45; const retries = 1;
    const expires = String(Date.now() + 60_000);
    const signature = createHmac("sha256", secret).update(`${callId}.${agentId}.${conversationId}.${direction}.${consent}.${silence}.${retries}.${expires}`).digest("hex");
    return `ws://127.0.0.1:${port}/ws?callId=${callId}&agentId=${agentId}&conversationId=${conversationId}&direction=${direction}&recordingConsent=false&silenceTimeoutSeconds=${silence}&aiRetryAttempts=${retries}&expires=${expires}&signature=${signature}`;
  };
  first = new WebSocket(urlFor("synthetic-call-0001"));
  await once(first, "open");
  const rejected = new WebSocket(urlFor("synthetic-call-0002"));
  const status = await new Promise((resolve, reject) => {
    rejected.on("unexpected-response", (_request, response) => { resolve(response.statusCode); response.resume(); });
    rejected.on("open", () => reject(new Error("Second concurrent voice session was admitted.")));
    rejected.on("error", reject);
  });
  assert.equal(status, 503);
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
  first.terminate();
  let snapshot = null;
  for (let i = 0; i < 40 && !snapshot; i++) {
    for (const line of logs.split(/\r?\n/u)) {
      try { const parsed = JSON.parse(line); if (parsed.event === "voice_runtime_metrics" && parsed.activeSessions === 0 && parsed.sessionsClosed === 1) snapshot = parsed; } catch { /* startup logs */ }
    }
    if (!snapshot) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(snapshot, `Abnormal WebSocket close did not clean up the edge session: ${logs}`);
  assert.equal(snapshot.abnormalSessionCloses, 1);
  console.log(JSON.stringify({ result: "passed", concurrentLimit: 1, secondSessionStatus: status, abnormalWebSocketCleanup: "passed", activeSessionsAfterClose: snapshot.activeSessions }));
} finally {
  first?.close();
  edge.kill();
  if (dirname(resolve(spoolDir)) !== resolve(tmpdir()) || !basename(spoolDir).startsWith("vaiket-recording-test-")) throw new Error("Unexpected test directory.");
  await rm(spoolDir, { recursive: true, force: true });
}
