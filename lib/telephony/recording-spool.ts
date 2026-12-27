import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

export type SpoolRecording = { callId: string; conversationId: string; direction: "incoming" | "outgoing"; channels: 2; audio: Buffer; checksumSha256: string };
const magic = Buffer.from("VREC1");
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const nameFor = (callId: string, conversationId: string) => `${createHash("sha256").update(`${callId}:${conversationId}`).digest("hex")}.rec`;

export async function enqueueRecording(directory: string, input: Omit<SpoolRecording, "checksumSha256">) {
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
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(Buffer.concat([prefix, metadata, input.audio]));
    await file.sync();
  } finally { await file.close(); }
  await rename(temporary, path);
  return path;
}

export async function readSpool(path: string): Promise<SpoolRecording> {
  const contents = await readFile(path);
  if (contents.length < 53 || !contents.subarray(0, 5).equals(magic)) throw new Error("Invalid recording spool file.");
  const metadataLength = contents.readUInt32BE(5);
  if (metadataLength > 4096 || 9 + metadataLength >= contents.length) throw new Error("Invalid recording spool metadata.");
  const metadata = JSON.parse(contents.subarray(9, 9 + metadataLength).toString("utf8")) as Omit<SpoolRecording, "audio">;
  const audio = contents.subarray(9 + metadataLength);
  if (digest(audio) !== metadata.checksumSha256) throw new Error("Recording spool checksum mismatch.");
  if (metadata.channels !== 2 || !metadata.callId || !metadata.conversationId || !["incoming", "outgoing"].includes(metadata.direction)) throw new Error("Invalid recording spool fields.");
  return { ...metadata, audio };
}

export async function deliverPendingRecordings(directory: string, deliver: (recording: SpoolRecording) => Promise<boolean>) {
  let names: string[];
  try { names = (await readdir(directory)).filter(name => name.endsWith(".rec")).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { delivered: 0, pending: 0 }; throw error; }
  let delivered = 0;
  for (const name of names) {
    const path = join(directory, name);
    try {
      if (await deliver(await readSpool(path))) { await unlink(path); delivered++; }
    } catch { console.error("Recording spool delivery failed; file retained for retry."); }
  }
  return { delivered, pending: names.length - delivered };
}
