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
