import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, stat, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

export type SpoolRecording = { callId: string; conversationId: string; direction: "incoming" | "outgoing"; channels: 2; audio: Buffer; checksumSha256: string };
export type SpoolRecordingFile = Omit<SpoolRecording, "audio"> & { path: string; audioOffset: number; audioBytes: number };
export type RecordingTrack = "inbound" | "outbound";
const magic = Buffer.from("VREC1");
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const nameFor = (callId: string, conversationId: string) => `${createHash("sha256").update(`${callId}:${conversationId}`).digest("hex")}.rec`;
let enqueueTail: Promise<void> = Promise.resolve();

function spoolLimitBytes() {
  const value = Number(process.env.VOBIZ_RECORDING_SPOOL_MAX_BYTES ?? 1_073_741_824);
  if (!Number.isSafeInteger(value) || value < 1_048_576) throw new Error("VOBIZ_RECORDING_SPOOL_MAX_BYTES must be at least 1 MiB.");
  return value;
}

async function spoolBytes(directory: string) {
  let bytes = 0;
  for (const name of await readdir(directory)) {
    if (!name.endsWith(".rec") && !name.endsWith(".partial") && !name.endsWith(".tmp")) continue;
    try { bytes += (await stat(join(directory, name))).size; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return bytes;
}

function wavHeader(dataBytes: number) {
  if (!Number.isSafeInteger(dataBytes) || dataBytes < 0 || dataBytes > 0xffff_ffff - 36) throw new Error("Recording is too large for PCM WAV.");
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(dataBytes + 36, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22); header.writeUInt32LE(8000, 24); header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(dataBytes, 40);
  return header;
}

async function writeAt(file: FileHandle, data: Buffer, position: number) {
  let offset = 0;
  while (offset < data.length) {
    const result = await file.write(data, offset, data.length - offset, position + offset);
    if (!result.bytesWritten) throw new Error("Recording spool write made no progress.");
    offset += result.bytesWritten;
  }
}

async function hashRange(path: string, start: number, length: number) {
  const hash = createHash("sha256");
  if (length > 0) for await (const chunk of createReadStream(path, { start, end: start + length - 1, highWaterMark: 256 * 1024 })) hash.update(chunk);
  return hash.digest("hex");
}

export type IncrementalRecordingWriter = {
  write(track: RecordingTrack, offsetMs: number, pcm: Buffer): Promise<void>;
  finalize(): Promise<string>;
};

/** Creates a quota-reserved sparse stereo WAV spool and writes each media frame directly to disk. */
export async function createIncrementalRecording(directory: string,
  input: Omit<SpoolRecording, "audio" | "checksumSha256">, maxDurationSeconds: number): Promise<IncrementalRecordingWriter> {
  if (!Number.isSafeInteger(maxDurationSeconds) || maxDurationSeconds < 1 || maxDurationSeconds > 14_400)
    throw new Error("Recording duration limit must be between one second and Vobiz's four-hour outbound limit.");
  await mkdir(directory, { recursive: true, mode: 0o750 });
  const path = join(directory, nameFor(input.callId, input.conversationId));
  const temporary = `${path}.${randomUUID()}.partial`;
  const placeholder = { ...input, checksumSha256: "0".repeat(64) };
  const metadata = Buffer.from(JSON.stringify(placeholder), "utf8");
  const prefix = Buffer.alloc(9);
  magic.copy(prefix, 0); prefix.writeUInt32BE(metadata.length, 5);
  const audioOffset = prefix.length + metadata.length;
  const prefixBytes = Buffer.concat([prefix, metadata]);
  const usedBytes = await spoolBytes(directory);
  if (usedBytes + audioOffset + 44 > spoolLimitBytes()) throw new Error("Recording spool disk limit reached.");
  const file = await open(temporary, "wx", 0o600);
  await file.writeFile(Buffer.concat([prefixBytes, wavHeader(0)]));
  let dataBytes = 0;
  let finalized = false;
  let closed = false;
  const maximumDataBytes = maxDurationSeconds * 32_000;
  return {
    async write(track, offsetMs, pcm) {
      if (finalized || closed) throw new Error("Recording spool is already closed.");
      if (!Number.isFinite(offsetMs) || offsetMs < 0 || !pcm.length || pcm.length % 2 !== 0)
        throw new Error("Recording frame is invalid.");
      const startSample = Math.round(offsetMs * 8);
      const frameSamples = pcm.length / 2;
      const endByte = (startSample + frameSamples) * 4;
      if (endByte > maximumDataBytes) throw new Error("Recording exceeded its per-call duration limit.");
      const projectedSize = audioOffset + 44 + Math.max(dataBytes, endByte);
      if (usedBytes + projectedSize > spoolLimitBytes()) throw new Error("Recording spool disk limit reached.");
      const channelOffset = track === "outbound" ? 2 : 0;
      await writeAt(file, pcm, audioOffset + 44 + startSample * 4 + channelOffset);
      dataBytes = Math.max(dataBytes, endByte);
    },
    async finalize() {
      if (finalized) return path;
      if (closed) throw new Error("Recording spool was closed before finalization.");
      finalized = true;
      const audioBytes = 44 + dataBytes;
      try {
        await writeAt(file, wavHeader(dataBytes), audioOffset);
        await file.truncate(audioOffset + audioBytes);
        await file.sync();
        const checksumSha256 = await hashRange(temporary, audioOffset, audioBytes);
        const finalMetadata = Buffer.from(JSON.stringify({ ...input, checksumSha256 }), "utf8");
        if (finalMetadata.length !== metadata.length) throw new Error("Recording spool metadata size changed during finalization.");
        await writeAt(file, finalMetadata, prefix.length);
        await file.sync();
        await file.close();
        closed = true;
        await rename(temporary, path);
        return path;
      } catch (error) {
        if (!closed) { await file.close().catch(() => undefined); closed = true; }
        throw error;
      }
    },
  };
}

export function enqueueRecording(directory: string, input: Omit<SpoolRecording, "checksumSha256">) {
  const task = enqueueTail.then(() => writeRecording(directory, input));
  enqueueTail = task.then(() => undefined, () => undefined);
  return task;
}

async function writeRecording(directory: string, input: Omit<SpoolRecording, "checksumSha256">) {
  await mkdir(directory, { recursive: true, mode: 0o750 });
  const path = join(directory, nameFor(input.callId, input.conversationId));
  const checksumSha256 = digest(input.audio);
  try {
    const existing = await readSpool(path);
    if (existing.checksumSha256 !== checksumSha256) throw new Error("Recording spool collision for one call.");
    return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const metadata = Buffer.from(JSON.stringify({ callId: input.callId, conversationId: input.conversationId,
    direction: input.direction, channels: input.channels, checksumSha256 }), "utf8");
  if (metadata.length > 4096) throw new Error("Recording spool metadata is too large.");
  const prefix = Buffer.alloc(9);
  magic.copy(prefix, 0); prefix.writeUInt32BE(metadata.length, 5);
  if (await spoolBytes(directory) + prefix.length + metadata.length + input.audio.length > spoolLimitBytes()) throw new Error("Recording spool disk limit reached.");
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(Buffer.concat([prefix, metadata, input.audio]));
    await file.sync();
  } finally { await file.close(); }
  await rename(temporary, path);
  return path;
}

async function inspectRecording(path: string): Promise<SpoolRecordingFile> {
  const file = await open(path, "r");
  try {
    const prefix = Buffer.alloc(9);
    const read = await file.read(prefix, 0, prefix.length, 0);
    if (read.bytesRead !== prefix.length || !prefix.subarray(0, 5).equals(magic)) throw new Error("Invalid recording spool file.");
    const metadataLength = prefix.readUInt32BE(5);
    if (metadataLength < 2 || metadataLength > 4096) throw new Error("Invalid recording spool metadata.");
    const metadataBytes = Buffer.alloc(metadataLength);
    const metadataRead = await file.read(metadataBytes, 0, metadataLength, 9);
    if (metadataRead.bytesRead !== metadataLength) throw new Error("Invalid recording spool metadata.");
    const metadata = JSON.parse(metadataBytes.toString("utf8")) as Omit<SpoolRecording, "audio">;
    const fileStat = await file.stat();
    const audioOffset = 9 + metadataLength;
    const audioBytes = fileStat.size - audioOffset;
    if (audioBytes < 44 || metadata.channels !== 2 || !metadata.callId || !metadata.conversationId
      || !["incoming", "outgoing"].includes(metadata.direction) || !/^[0-9a-f]{64}$/.test(metadata.checksumSha256))
      throw new Error("Invalid recording spool fields.");
    return { ...metadata, path, audioOffset, audioBytes };
  } finally { await file.close(); }
}

export async function verifyRecordingFile(recording: SpoolRecordingFile) {
  return await hashRange(recording.path, recording.audioOffset, recording.audioBytes) === recording.checksumSha256;
}

export async function readSpool(path: string): Promise<SpoolRecording> {
  const recording = await inspectRecording(path);
  const contents = await readFile(path);
  const audio = contents.subarray(recording.audioOffset);
  if (digest(audio) !== recording.checksumSha256) throw new Error("Recording spool checksum mismatch.");
  return { callId: recording.callId, conversationId: recording.conversationId, direction: recording.direction,
    channels: recording.channels, checksumSha256: recording.checksumSha256, audio };
}

export async function deliverPendingRecordingFiles(directory: string, deliver: (recording: SpoolRecordingFile) => Promise<boolean>) {
  let names: string[];
  try { names = (await readdir(directory)).filter(name => name.endsWith(".rec")).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { delivered: 0, pending: 0 }; throw error; }
  let delivered = 0;
  for (const name of names) {
    const path = join(directory, name);
    try {
      const recording = await inspectRecording(path);
      if (!await verifyRecordingFile(recording)) throw new Error("Recording spool checksum mismatch.");
      if (await deliver(recording)) { await unlink(path); delivered++; }
    } catch { console.error("Recording spool delivery failed; file retained for retry."); }
  }
  return { delivered, pending: names.length - delivered };
}

export async function deliverPendingRecordings(directory: string, deliver: (recording: SpoolRecording) => Promise<boolean>) {
  return deliverPendingRecordingFiles(directory, async recording => {
    const audio = await readFile(recording.path).then(contents => contents.subarray(recording.audioOffset));
    return deliver({ callId: recording.callId, conversationId: recording.conversationId,
      direction: recording.direction, channels: recording.channels, checksumSha256: recording.checksumSha256, audio });
  });
}
