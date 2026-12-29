import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { deliverVoiceTurns, enqueueVoiceTurn, stableVoiceTurnId, voiceTurnSpoolStats } from "../../lib/telephony/voice-turn-spool";

test("voice transcript jobs survive delivery failure and retry with a stable identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vaiket-turn-spool-test-"));
  const previous = process.env.VOBIZ_TURN_SPOOL_DIR;
  process.env.VOBIZ_TURN_SPOOL_DIR = directory;
  try {
    const job = await enqueueVoiceTurn({ kind: "customer", callId: "sim-call-12345678", conversationId: "sim-conversation-12345678",
      text: "नमस्ते, seller profile?", captureTranscript: true, provider: "groq-whisper" });
    const first = await deliverVoiceTurns(async () => { throw new Error("synthetic database outage"); });
    assert.equal(first.pending, 1);
    assert.equal((await readdir(directory)).filter(name => name.endsWith(".turn")).length, 1);
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      "import { deliverVoiceTurns } from './lib/telephony/voice-turn-spool.ts'; const result = await deliverVoiceTurns(async item => process.stdout.write(item.id)); if (result.delivered !== 1) process.exit(2);"],
    { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, VOBIZ_TURN_SPOOL_DIR: directory } });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, job.id, "a new process could not recover the durable turn after restart");
    assert.equal((await readdir(directory)).filter(name => name.endsWith(".turn")).length, 0);
    assert.equal(stableVoiceTurnId(job.id, "message"), stableVoiceTurnId(job.id, "message"));
    assert.deepEqual(await voiceTurnSpoolStats(directory), { files: 0, bytes: 0, pendingJobs: 0 });
  } finally {
    if (previous === undefined) delete process.env.VOBIZ_TURN_SPOOL_DIR;
    else process.env.VOBIZ_TURN_SPOOL_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test("voice turn spool applies a disk cap without removing pending jobs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vaiket-turn-limit-test-"));
  const previousDirectory = process.env.VOBIZ_TURN_SPOOL_DIR;
  const previousLimit = process.env.VOBIZ_TURN_SPOOL_MAX_BYTES;
  process.env.VOBIZ_TURN_SPOOL_DIR = directory;
  process.env.VOBIZ_TURN_SPOOL_MAX_BYTES = "32000";
  try {
    const create = (content: string) => enqueueVoiceTurn({ kind: "customer", callId: "synthetic-call-12345678", conversationId: "synthetic-conversation-12345678",
      text: content, captureTranscript: true, provider: "groq-whisper" });
    await create("x".repeat(9000));
    await create("x".repeat(9000));
    await create("x".repeat(9000));
    await assert.rejects(create("x".repeat(9000)), /disk limit/u);
    assert.equal((await voiceTurnSpoolStats(directory)).pendingJobs, 3);
  } finally {
    if (previousDirectory === undefined) delete process.env.VOBIZ_TURN_SPOOL_DIR;
    else process.env.VOBIZ_TURN_SPOOL_DIR = previousDirectory;
    if (previousLimit === undefined) delete process.env.VOBIZ_TURN_SPOOL_MAX_BYTES;
    else process.env.VOBIZ_TURN_SPOOL_MAX_BYTES = previousLimit;
    await rm(directory, { recursive: true, force: true });
  }
});

test("transcript retry needs only the service role insert grant", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vaiket-turn-grant-test-"));
  const prior = new Map(["VOBIZ_TURN_SPOOL_DIR", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"]
    .map(name => [name, process.env[name]]));
  const savedFetch = globalThis.fetch;
  process.env.VOBIZ_TURN_SPOOL_DIR = directory;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://spool-grant-test.supabase.invalid";
  process.env.SUPABASE_SECRET_KEY = "synthetic-service-key";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/rest/v1/call_events") && url.includes("select=call_history_id"))
      return new Response("null", { status: 200, headers: { "content-type": "application/json" } });
    if (init?.method === "POST" && (url.includes("/rest/v1/conversation_messages") || url.includes("/rest/v1/call_events"))) {
      const preference = new Headers(init.headers).get("prefer") ?? "";
      if (preference.includes("merge-duplicates")) return new Response('{"code":"42501"}', { status: 403, headers: { "content-type": "application/json" } });
      assert.match(preference, /ignore-duplicates/u);
      return new Response(null, { status: 201 });
    }
    if (init?.method === "PATCH" && url.includes("/rest/v1/conversations")) return new Response(null, { status: 204 });
    throw new Error("Unexpected mocked database request.");
  }) as typeof fetch;
  try {
    await enqueueVoiceTurn({ kind: "customer", callId: "synthetic-call-12345678", conversationId: "12345678-1234-1234-1234-123456789abc",
      text: "synthetic transcript", captureTranscript: true, provider: "groq-whisper" });
    const result = await deliverVoiceTurns();
    assert.equal(result.delivered, 1, "a service role without UPDATE must still deliver the transcript");
    assert.equal(result.pending, 0);
  } finally {
    globalThis.fetch = savedFetch;
    for (const [name, value] of prior) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
