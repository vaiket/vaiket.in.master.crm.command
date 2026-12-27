import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliverVoiceTurns, enqueueVoiceTurn, stableVoiceTurnId } from "../../lib/telephony/voice-turn-spool";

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
    const ids: string[] = [];
    const second = await deliverVoiceTurns(async item => { ids.push(item.id); });
    assert.equal(second.delivered, 1);
    assert.deepEqual(ids, [job.id]);
    assert.equal((await readdir(directory)).filter(name => name.endsWith(".turn")).length, 0);
    assert.equal(stableVoiceTurnId(job.id, "message"), stableVoiceTurnId(job.id, "message"));
  } finally {
    if (previous === undefined) delete process.env.VOBIZ_TURN_SPOOL_DIR;
    else process.env.VOBIZ_TURN_SPOOL_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
