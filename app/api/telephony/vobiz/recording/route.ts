import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { headRecording, putRecording, verifyRecording } from "../../../../../lib/tigris/server";
import { recordingCandidateId, verifiedRecordingHistoryId } from "../../../../../lib/telephony/recording-link";

export const runtime = "nodejs";
export const maxDuration = 60;
let activeUploads = 0;

function authorized(request: Request) {
  const expected = process.env.VOBIZ_EDGE_SECRET ?? "";
  const supplied = request.headers.get("x-vobiz-edge-secret") ?? "";
  return Boolean(expected && expected.length === supplied.length && timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)));
}

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (activeUploads >= 2) return NextResponse.json({ error: "Recording storage is busy; retry safely." }, { status: 503, headers: { "Retry-After": "10" } });
  activeUploads++;
  try {
  const parsedBody = await readJsonBody(request, 45_000_000);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as { callId?: string; conversationId?: string; direction?: string; channels?: number; checksumSha256?: string; audio?: string } | null;
  if (!body?.callId || !body.conversationId || !body.audio || body.audio.length > 45_000_000 || !/^[a-zA-Z0-9_-]{8,160}$/.test(body.callId)
    || !/^[0-9a-f]{64}$/.test(body.checksumSha256 ?? "")) return NextResponse.json({ error: "Invalid recording payload." }, { status: 400 });
  if (!(process.env.TIGRIS_BUCKET || process.env.TIGRIS_BUCKET_NAME) || !process.env.TIGRIS_ACCESS_KEY_ID || !process.env.TIGRIS_SECRET_ACCESS_KEY) {
    console.error(JSON.stringify({ level: "error", event: "vobiz_recording_delivery_pending", stage: "storage_config", code: "recording_storage_unconfigured" }));
    return NextResponse.json({ error: "Tigris recording storage is not configured.", stage: "storage_config", code: "recording_storage_unconfigured" }, { status: 503 });
  }
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "CRM database is unavailable." }, { status: 503 });
  const channels = body.channels === 2 ? 2 : 1;
  const bytes = Buffer.from(body.audio, "base64");
  const checksumSha256 = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length < 44 || checksumSha256 !== body.checksumSha256 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE"
    || bytes.readUInt32LE(24) !== 8000 || bytes.readUInt16LE(22) !== channels || bytes.readUInt16LE(34) !== 16
    || bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.readUInt32LE(40) + 44 !== bytes.length) {
    return NextResponse.json({ error: "Recording must be 8 kHz PCM16 WAV with the declared channel count." }, { status: 400 });
  }
  const [conversationResult, attemptResult, eventResult, historyResult, inboundResult] = await Promise.all([
    admin.from("conversations").select("lead_id").eq("id", body.conversationId).maybeSingle(),
    admin.from("call_attempts").select("call_history_id,provider_call_id").eq("conversation_id", body.conversationId).maybeSingle(),
    admin.from("call_events").select("call_history_id,payload").eq("event_type", "vobiz.call_started").filter("payload->>CallUUID", "eq", body.callId).maybeSingle(),
    admin.from("call_history").select("id,lead_id,provider_call_id").eq("provider_call_id", body.callId).maybeSingle(),
    admin.from("provider_inbound_sessions").select("conversation_id").eq("provider", "vobiz").eq("provider_call_id", body.callId).maybeSingle(),
  ]);
  const conversation = conversationResult.data;
  const attempt = attemptResult.data;
  const event = eventResult.data;
  const directHistory = historyResult.data;
  const startedEvent = event ? { ...event, payload: event.payload as Record<string, unknown> | null } : null;
  const candidateId = recordingCandidateId(body.callId, body.conversationId, attempt, startedEvent,
    directHistory, inboundResult.data?.conversation_id ?? null);
  const historyResultById = candidateId && candidateId !== directHistory?.id
    ? await admin.from("call_history").select("id,lead_id,provider_call_id").eq("id", candidateId).maybeSingle()
    : null;
  const history = historyResultById?.data ?? directHistory;
  const callHistoryId = conversation ? verifiedRecordingHistoryId(body.callId, body.conversationId,
    conversation.lead_id, candidateId, history, attempt, startedEvent) : null;
  if (conversationResult.error || attemptResult.error || eventResult.error || historyResult.error || inboundResult.error || historyResultById?.error || !callHistoryId)
    return NextResponse.json({ error: "Call records are not ready; recording delivery will retry.", stage: "call_link", code: "call_association_unverified" }, { status: 503, headers: { "Retry-After": "10" } });
  const key = `vobiz/${createHash("sha256").update(`${body.callId}:${body.conversationId}`).digest("hex")}.wav`;
  const seconds = Math.round(Math.max(0, bytes.length - 44) / (8000 * 2 * channels));
  let stage = "recording_metadata";
  try {
    const prior = await admin.from("recordings").select("id,status,checksum_sha256,size_bytes,upload_attempts").eq("object_key", key).maybeSingle();
    if (prior.error) throw prior.error;
    if (prior.data && (prior.data.checksum_sha256 !== checksumSha256 || prior.data.size_bytes !== bytes.length))
      return NextResponse.json({ error: "Recording content conflicts with the existing call." }, { status: 409 });
    let recordingId = prior.data?.id;
    if (!recordingId) {
      const created = await admin.from("recordings").insert({
        call_history_id: callHistoryId, lead_id: conversation!.lead_id ?? null,
        direction: body.direction === "incoming" ? "incoming" : "outgoing", status: "uploading",
        object_key: key, checksum_sha256: checksumSha256, original_filename: `${body.callId}.wav`,
        content_type: "audio/wav", format: "wav", bitrate_kbps: 128 * channels,
        sample_rate_hz: 8000, channels, size_bytes: bytes.length, duration_seconds: seconds, upload_attempts: 0,
      }).select("id").single();
      if (created.error || !created.data) throw created.error ?? new Error("Recording row unavailable.");
      recordingId = created.data.id;
    }
    stage = "object_lookup";
    const storedObject = await headRecording(key);
    if (storedObject && (storedObject.sizeBytes !== bytes.length || storedObject.checksumSha256 !== checksumSha256))
      return NextResponse.json({ error: "Stored recording integrity check failed." }, { status: 409 });
    if (!storedObject) { stage = "object_upload"; await putRecording(key, bytes, "audio/wav", checksumSha256); }
    stage = "object_verify";
    const verified = await headRecording(key);
    if (verified?.sizeBytes !== bytes.length || verified.checksumSha256 !== checksumSha256) throw new Error("Recording object verification failed.");
    if (!await verifyRecording(key, bytes.length, checksumSha256)) throw new Error("Recording object checksum verification failed.");
    if (prior.data?.status !== "ready") {
      stage = "database_finalize";
      const updated = await admin.from("recordings").update({ status: "ready", upload_attempts: (prior.data?.upload_attempts ?? 0) + 1,
        last_error: null, updated_at: new Date().toISOString() }).eq("id", recordingId);
      if (updated.error) throw updated.error;
      const event = await admin.from("call_events").insert({ call_history_id: callHistoryId,
        event_type: "vobiz.recording_stored", payload: { CallUUID: body.callId, conversationId: body.conversationId,
          recordingId, objectKey: key, bytes: bytes.length, durationSeconds: seconds, checksumSha256 } });
      if (event.error) console.error("Recording stored event could not be persisted.");
    }
    const linked = await admin.from("call_history").update({ recording_path: key }).eq("id", callHistoryId);
    if (linked.error) throw linked.error;
    return NextResponse.json({ stored: true, recordingId, checksumSha256 });
  } catch {
    console.error(JSON.stringify({ level: "error", event: "vobiz_recording_failed", stage }));
    return NextResponse.json({ error: "Could not store the Vobiz recording.", stage, code: "recording_delivery_failed" }, { status: 503, headers: { "Retry-After": "10" } });
  }
  } finally { activeUploads--; }
}
