// Run against a clean local Next build. Supabase calls are mocked; only synthetic provider traffic leaves the machine.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
assert.ok(process.env.GROQ_API_KEY?.trim() && process.env.SARVAM_API_KEY?.trim(), "Local provider credentials are required.");
const builtRoute = process.argv[2];
assert.ok(builtRoute, "Pass the path to the built media-turn route.js.");
const forceWsFailure = process.argv.includes("--force-ws-failure");
const interruptedTurn = Number(process.argv.find(value => value.startsWith("--interrupt-turn="))?.split("=")[1] ?? -1);
const totalTurns = Math.max(1, Math.min(5, Number(process.argv.find(value => value.startsWith("--turns="))?.split("=")[1] ?? 5)));
const spool = await mkdtemp(join(tmpdir(), "vaiket-built-turn-"));
process.env.NODE_ENV = "production";
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://synthetic-voice-db.supabase.invalid";
process.env.SUPABASE_SECRET_KEY = "synthetic-service-key";
process.env.AI_SPENDING_ENABLED = "true";
process.env.AI_SPENDING_KILL_SWITCH = "false";
process.env.VOBIZ_EDGE_SECRET = "synthetic-edge-secret";
process.env.VOBIZ_TURN_SPOOL_DIR = spool;
const originalFetch = globalThis.fetch;
const reservations = [];
const settlements = [];
const agentId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const callId = "synthetic-built-media-call";
const agent = { id: agentId, name: "Synthetic Vaiket Agent", active: true, system_prompt: "Give a short helpful answer.",
  master_instructions: null, language: "Hinglish", voice: null, voice_name: process.env.SARVAM_TTS_SPEAKER || null,
  greeting: "नमस्ते, मैं वैकेट से बोल रहा हूँ।", conversation_goal: null, conversation_rules: [], capture_transcript: true, allow_interruptions: true };
globalThis.fetch = (async (input, init) => {
  const url = String(input);
  if (!url.includes("/rest/v1/")) return originalFetch(input, init);
  if (url.includes("/rpc/crm_reserve_ai_budget")) {
    reservations.push(JSON.parse(init.body).p_operation);
    return new Response(JSON.stringify(randomUUID()), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.includes("/rpc/crm_settle_ai_budget")) { settlements.push(JSON.parse(init.body).p_succeeded); return new Response(null, { status: 204 }); }
  if (url.includes("/rpc/retrieve_agent_knowledge")) return Response.json([]);
  if (url.includes("/rest/v1/ai_agents")) return Response.json(agent);
  if (url.includes("/rest/v1/call_attempts")) return Response.json(null);
  if (url.includes("/rest/v1/conversation_messages") && init?.method === "GET") return Response.json([]);
  if (url.includes("/rest/v1/call_events") && init?.method === "GET") return Response.json(null);
  if (init?.method === "POST") return new Response(null, { status: 201 });
  if (init?.method === "PATCH") return new Response(null, { status: 204 });
  throw new Error("Unexpected synthetic database request.");
});
const require = createRequire(import.meta.url);
let restoreWebSocketSend = () => undefined;
if (forceWsFailure) {
  const wsPath = require.resolve("ws", { paths: [resolve(builtRoute)] });
  const RealWebSocket = require(wsPath);
  const realSend = RealWebSocket.prototype.send;
  RealWebSocket.prototype.send = function () { throw new Error("synthetic_ws_send_failure"); };
  restoreWebSocketSend = () => { RealWebSocket.prototype.send = realSend; };
}
const route = (await require(resolve(builtRoute))).routeModule.userland;
const fixture = await readFile("test-audio/female-hinglish-16khz.wav");
const results = [];
try {
  for (let turn = 0; turn <= totalTurns; turn++) {
    const aborter = new AbortController();
    const timeout = setTimeout(() => aborter.abort(), 20_000);
    const request = new Request("http://127.0.0.1:5000/api/telephony/vobiz/media-turn", {
      method: "POST", headers: { "content-type": "application/json", "x-vobiz-edge-secret": "synthetic-edge-secret" },
      body: JSON.stringify({ callId, agentId, conversationId, turnId: randomUUID(), streamAudio: true,
        greeting: turn === 0, audio: turn ? fixture.toString("base64") : undefined }), signal: aborter.signal,
    });
    try {
      const response = await route.POST(request);
      if (!response.ok) { const failure = await response.json(); throw new Error(`http_${response.status}:${failure.stage}/${failure.provider}/${failure.code}:${String(failure.error ?? "unknown").slice(0, 80)}`); }
      assert.equal(response.headers.get("x-vobiz-audio-codec"), "mulaw");
      const reader = response.body.getReader();
      let bytes = 0; let audible = false;
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.length;
        audible ||= next.value.some(byte => byte !== 0xff);
        if (bytes > 256_000) throw new Error("audio_limit");
        if (turn === interruptedTurn && bytes > 160) { await reader.cancel(); break; }
      }
      reader.releaseLock();
      assert.ok(bytes > 160 && audible);
      results.push({ turn, audioBytes: bytes, interrupted: turn === interruptedTurn });
    } catch (error) {
      results.push({ turn, failed: true, error: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
      process.exitCode = 1;
      break;
    } finally { clearTimeout(timeout); }
  }
  for (let retry = 0; retry < 40 && settlements.length < reservations.length; retry++)
    await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(reservations.length > 0 && settlements.length === reservations.length, "Budget reservation settlement was incomplete.");
  if (forceWsFailure && !process.exitCode) assert.equal(reservations.filter(value => value === "text_to_speech_stream").length, totalTurns * 2 + 1,
    "The fallback did not make exactly one additional budgeted TTS request per conversational turn.");
  console.log(JSON.stringify({ result: process.exitCode ? "failed" : "passed", forceWsFailure, results,
    budgetReservations: reservations.length, budgetSettlements: settlements.length }));
} finally {
  restoreWebSocketSend();
  globalThis.fetch = originalFetch;
  if (resolve(spool).startsWith(resolve(tmpdir()) + "\\") && spool.includes("vaiket-built-turn-")) await rm(spool, { recursive: true, force: true });
}
