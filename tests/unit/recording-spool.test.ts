import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { deliverPendingRecordings, enqueueRecording, readSpool } from "../../lib/telephony/recording-spool";

test("recording spool survives a failed delivery and verifies retry integrity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vaiket-recording-test-"));
  try {
    const audio = Buffer.alloc(256, 7);
    const file = await enqueueRecording(directory, { callId: "synthetic-call-0001", conversationId: "synthetic-conversation-0001",
      direction: "outgoing", channels: 2, audio });
    await enqueueRecording(directory, { callId: "synthetic-call-0001", conversationId: "synthetic-conversation-0001",
      direction: "outgoing", channels: 2, audio });
    assert.equal((await readdir(directory)).filter(name => name.endsWith(".rec")).length, 1);
    assert.equal((await deliverPendingRecordings(directory, async () => false)).pending, 1);
    const expected = createHash("sha256").update(audio).digest("hex");
    assert.equal((await readSpool(file)).checksumSha256, expected);
    assert.equal((await deliverPendingRecordings(directory, async recording => {
      assert.equal(recording.checksumSha256, expected);
      return true;
    })).delivered, 1);
    assert.equal((await readdir(directory)).filter(name => name.endsWith(".rec")).length, 0);
  } finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith("vaiket-recording-test-")) throw new Error("Unexpected test directory.");
    await rm(directory, { recursive: true, force: true });
  }
});

test("recording spool refuses writes past its configured disk limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vaiket-recording-limit-test-"));
  const previous = process.env.VOBIZ_RECORDING_SPOOL_MAX_BYTES;
  process.env.VOBIZ_RECORDING_SPOOL_MAX_BYTES = "1048576";
  try {
    const input = (callId: string) => ({ callId, conversationId: `conversation-${callId}`, direction: "outgoing" as const,
      channels: 2 as const, audio: Buffer.alloc(700_000, 0x55) });
    await enqueueRecording(directory, input("synthetic-limit-call-01"));
    await assert.rejects(enqueueRecording(directory, input("synthetic-limit-call-02")), /disk limit/u);
    assert.equal((await readdir(directory)).filter(name => name.endsWith(".rec")).length, 1);
  } finally {
    if (previous === undefined) delete process.env.VOBIZ_RECORDING_SPOOL_MAX_BYTES;
    else process.env.VOBIZ_RECORDING_SPOOL_MAX_BYTES = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
