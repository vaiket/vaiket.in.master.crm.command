import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { headRecording, putRecordingFile, verifyRecording } from "../../../../../lib/tigris/server";
import { recordingCandidateId, verifiedRecordingHistoryId } from "../../../../../lib/telephony/recording-link";

export const runtime = "nodejs";
export const maxDuration = 600;
const MAX_RECORDING_BYTES = 14_400 * 32_000 + 44;
let activeUploads = 0;

function authorized(request: Request) {
  const expected = process.env.VOBIZ_EDGE_SECRET ?? "";
  const supplied = request.headers.get("x-vobiz-edge-secret") ?? "";
  return Boolean(expected && expected.length === supplied.length && timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)));
}

function validId(value: string | null): value is string { return Boolean(value && /^[a-zA-Z0-9_-]{8,160}$/.test(value)); }

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (activeUploads >= 1) return NextResponse.json({ error: "Recording storage is busy; retry safely." }, { status: 503, headers: { "Retry-After": "10" } });
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "audio/wav")
    return NextResponse.json({ error: "Recording must be uploaded as a WAV stream." }, { status: 400 });
  const callId = request.headers.get("x-vobiz-call-id");
  const conversationId = request.headers.get("x-vobiz-conversation-id");
  const direction = request.headers.get("x-vobiz-direction");
  const channels = Number(request.headers.get("x-vobiz-channels"));
  const expectedChecksum = request.headers.get("x-vobiz-checksum-sha256") ?? "";
  if (!validId(callId) || !validId(conversationId) || !["incoming", "outgoing"].includes(direction ?? "")
    || channels !== 2 || !/^[0-9a-f]{64}$/.test(expectedChecksum))
    return NextResponse.json({ error: "Invalid recording metadata." }, { status: 400 });
  const declaredLength = request.headers.get("content-length");
  const expectedLength = declaredLength === null ? null : Number(declaredLength);
  if (expectedLength !== null && (!Number.isSafeInteger(expectedLength) || expectedLength < 44 || expectedLength > MAX_RECORDING_BYTES))
    return NextResponse.json({ error: "Recording exceeds the supported call duration." }, { status: 413 });
  if (!request.body) return NextResponse.json({ error: "Recording stream is empty." }, { status: 400 });
  if (!(process.env.TIGRIS_BUCKET || process.env.TIGRIS_BUCKET_NAME) || !process.env.TIGRIS_ACCESS_KEY_ID || !process.env.TIGRIS_SECRET_ACCESS_KEY) {
    console.error(JSON.stringify({ level: "error", event: "vobiz_recording_delivery_pending", stage: "storage_config", code: "recording_storage_unconfigured" }));
    return NextResponse.json({ error: "Tigris recording storage is not configured.", stage: "storage_config", code: "recording_storage_unconfigured" }, { status: 503 });
  }
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "CRM database is unavailable." }, { status: 503 });
  activeUploads++;
  let temporaryDirectory: string | null = null;
  try {
    temporaryDirectory = await mkdtemp(join(tmpdir(), "vaiket-vobiz-recording-"));
    const temporaryFile = join(temporaryDirectory, "recording.wav");
    const hash = createHash("sha256");
    let receivedBytes = 0;
    const hashingStream = new Transform({ transform(chunk: Buffer | Uint8Array, _encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      receivedBytes += bytes.length;
      if (receivedBytes > MAX_RECORDING_BYTES) { callback(new Error("recording_too_large")); return; }
      hash.update(bytes);
      callback(null, bytes);
    } });
    try {
      await pipeline(Readable.fromWeb(request.body as import("node:stream/web").ReadableStream), hashingStream,
        createWriteStream(temporaryFile, { flags: "wx", mode: 0o600 }), { signal: request.signal });
    } catch {
      return NextResponse.json({ error: receivedBytes > MAX_RECORDING_BYTES ? "Recording exceeds the supported call duration." : "Recording stream could not be received." },
        { status: receivedBytes > MAX_RECORDING_BYTES ? 413 : 400 });
    }
    const checksumSha256 = hash.digest("hex");
    const fileStat = await stat(temporaryFile);
    const wav = Buffer.alloc(44);
    const file = await open(temporaryFile, "r");
    try { const result = await file.read(wav, 0, wav.length, 0); if (result.bytesRead !== wav.length) throw new Error("WAV header is incomplete."); }
    finally { await file.close(); }
    if ((expectedLength !== null && receivedBytes !== expectedLength) || fileStat.size !== receivedBytes
      || checksumSha256 !== expectedChecksum || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE"
      || wav.readUInt32LE(24) !== 8000 || wav.readUInt16LE(22) !== channels || wav.readUInt16LE(34) !== 16
      || wav.readUInt32LE(4) + 8 !== receivedBytes || wav.readUInt32LE(40) + 44 !== receivedBytes) {
      return NextResponse.json({ error: "Recording must be an intact 8 kHz stereo PCM16 WAV." }, { status: 400 });
    }
    const [conversationResult, attemptResult, eventResult, historyResult, inboundResult] = await Promise.all([
      admin.from("conversations").select("lead_id").eq("id", conversationId).maybeSingle(),
      admin.from("call_attempts").select("call_history_id,provider_call_id").eq("conversation_id", conversationId).maybeSingle(),
      admin.from("call_events").select("call_history_id,payload").eq("event_type", "vobiz.call_started").filter("payload->>CallUUID", "eq", callId).maybeSingle(),
      admin.from("call_history").select("id,lead_id,provider_call_id").eq("provider_call_id", callId).maybeSingle(),
      admin.from("provider_inbound_sessions").select("conversation_id").eq("provider", "vobiz").eq("provider_call_id", callId).maybeSingle(),
    ]);
    const conversation = conversationResult.data;
    const attempt = attemptResult.data;
    const event = eventResult.data;
    const directHistory = historyResult.data;
    const startedEvent = event ? { ...event, payload: event.payload as Record<string, unknown> | null } : null;
    const candidateId = recordingCandidateId(callId, conversationId, attempt, startedEvent,
      directHistory, inboundResult.data?.conversation_id ?? null);
    const historyResultById = candidateId && candidateId !== directHistory?.id
      ? await admin.from("call_history").select("id,lead_id,provider_call_id").eq("id", candidateId).maybeSingle()
      : null;
    const history = historyResultById?.data ?? directHistory;
    const callHistoryId = conversation ? verifiedRecordingHistoryId(callId, conversationId,
      conversation.lead_id, candidateId, history, attempt, startedEvent) : null;
    if (conversationResult.error || attemptResult.error || eventResult.error || historyResult.error || inboundResult.error || historyResultById?.error || !callHistoryId)
      return NextResponse.json({ error: "Call records are not ready; recording delivery will retry.", stage: "call_link", code: "call_association_unverified" }, { status: 503, headers: { "Retry-After": "10" } });
    const key = `vobiz/${createHash("sha256").update(`${callId}:${conversationId}`).digest("hex")}.wav`;
    const seconds = Math.round(Math.max(0, receivedBytes - 44) / (8000 * 2 * channels));
    let stage = "recording_metadata";
    try {
      const prior = await admin.from("recordings").select("id,status,checksum_sha256,size_bytes,upload_attempts").eq("object_key", key).maybeSingle();
      if (prior.error) throw prior.error;
      if (prior.data && (prior.data.checksum_sha256 !== checksumSha256 || prior.data.size_bytes !== receivedBytes))
        return NextResponse.json({ error: "Recording content conflicts with the existing call." }, { status: 409 });
      let recordingId = prior.data?.id;
      if (!recordingId) {
        const created = await admin.from("recordings").insert({
          call_history_id: callHistoryId, lead_id: conversation!.lead_id ?? null,
          direction: direction === "incoming" ? "incoming" : "outgoing", status: "uploading",
          object_key: key, checksum_sha256: checksumSha256, original_filename: `${callId}.wav`,
          content_type: "audio/wav", format: "wav", bitrate_kbps: 256,
          sample_rate_hz: 8000, channels, size_bytes: receivedBytes, duration_seconds: seconds, upload_attempts: 0,
        }).select("id").single();
        if (created.error || !created.data) throw created.error ?? new Error("Recording row unavailable.");
        recordingId = created.data.id;
      }
      stage = "object_lookup";
      const storedObject = await headRecording(key);
      if (storedObject && (storedObject.sizeBytes !== receivedBytes || storedObject.checksumSha256 !== checksumSha256))
        return NextResponse.json({ error: "Stored recording integrity check failed." }, { status: 409 });
      if (!storedObject) { stage = "object_upload"; await putRecordingFile(key, temporaryFile, receivedBytes, "audio/wav", checksumSha256); }
      stage = "object_verify";
      const verified = await headRecording(key);
      if (verified?.sizeBytes !== receivedBytes || verified.checksumSha256 !== checksumSha256) throw new Error("Recording object verification failed.");
      if (!await verifyRecording(key, receivedBytes, checksumSha256)) throw new Error("Recording object checksum verification failed.");
      if (prior.data?.status !== "ready") {
        stage = "database_finalize";
        const updated = await admin.from("recordings").update({ status: "ready", upload_attempts: (prior.data?.upload_attempts ?? 0) + 1,
          last_error: null, updated_at: new Date().toISOString() }).eq("id", recordingId);
        if (updated.error) throw updated.error;
        const event = await admin.from("call_events").insert({ call_history_id: callHistoryId,
          event_type: "vobiz.recording_stored", payload: { CallUUID: callId, conversationId,
            recordingId, objectKey: key, bytes: receivedBytes, durationSeconds: seconds, checksumSha256 } });
        if (event.error) console.error("Recording stored event could not be persisted.");
      }
      const linked = await admin.from("call_history").update({ recording_path: key }).eq("id", callHistoryId);
      if (linked.error) throw linked.error;
      return NextResponse.json({ stored: true, recordingId, checksumSha256 });
    } catch {
      console.error(JSON.stringify({ level: "error", event: "vobiz_recording_failed", stage }));
      return NextResponse.json({ error: "Could not store the Vobiz recording.", stage, code: "recording_delivery_failed" }, { status: 503, headers: { "Retry-After": "10" } });
    }
  } finally {
    activeUploads--;
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}
