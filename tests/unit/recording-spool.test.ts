import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, open, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { createIncrementalRecording, deliverPendingRecordingFiles, deliverPendingRecordings, enqueueRecording, readSpool, verifyRecordingFile } from "../../lib/telephony/recording-spool";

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

test("incremental recording remains disk-backed beyond fifteen minutes and within the four-hour provider cap", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vaiket-recording-extended-test-"));
  try {
    const writer = await createIncrementalRecording(directory, { callId: "synthetic-extended-call-01",
      conversationId: "synthetic-extended-conversation-01", direction: "outgoing", channels: 2 }, 14_400);
    const offsetMs = 16 * 60 * 1000;
    const pcm = Buffer.from([0x34, 0x12, 0x78, 0x56]);
    await writer.write("inbound", offsetMs, pcm.subarray(0, 2));
    await writer.write("outbound", offsetMs, pcm.subarray(2));
    const path = await writer.finalize();
    const delivered = await deliverPendingRecordingFiles(directory, async recording => {
      assert.equal(await verifyRecordingFile(recording), true);
      assert.equal(recording.audioBytes, 44 + (offsetMs * 8 + 1) * 4);
      const file = await open(recording.path, "r");
      const channels = Buffer.alloc(4);
      try { await file.read(channels, 0, channels.length, recording.audioOffset + 44 + offsetMs * 32); }
      finally { await file.close(); }
      assert.deepEqual(channels, Buffer.from([0x34, 0x12, 0x78, 0x56]));
      await assert.rejects(async () => {
        const future = await createIncrementalRecording(directory, { callId: "synthetic-over-cap-call-01",
          conversationId: "synthetic-over-cap-conversation-01", direction: "outgoing", channels: 2 }, 14_400);
        try { await future.write("inbound", 14_400_000, Buffer.from([0, 0])); }
        finally { await future.finalize().catch(() => undefined); }
      }, /duration limit/u);
      return false;
    });
    assert.equal(delivered.pending, 1);
    assert.ok((await stat(path)).size > 15 * 60 * 32_000);
  } finally {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith("vaiket-recording-extended-test-")) throw new Error("Unexpected test directory.");
    await rm(directory, { recursive: true, force: true });
  }
});
