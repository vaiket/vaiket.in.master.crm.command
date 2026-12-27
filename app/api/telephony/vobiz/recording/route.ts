import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { putRecording } from "../../../../../lib/tigris/server";

export const runtime = "nodejs";
export const maxDuration = 60;

function authorized(request: Request) {
  const expected = process.env.VOBIZ_EDGE_SECRET ?? "";
  const supplied = request.headers.get("x-vobiz-edge-secret") ?? "";
  return Boolean(expected && expected.length === supplied.length && timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)));
}

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const body = await request.json().catch(() => null) as { callId?: string; conversationId?: string; direction?: string; channels?: number; audio?: string } | null;
  if (!body?.callId || !body.conversationId || !body.audio || body.audio.length > 45_000_000) return NextResponse.json({ error: "Invalid recording payload." }, { status: 400 });
  if (!process.env.TIGRIS_BUCKET_NAME || !process.env.TIGRIS_ACCESS_KEY_ID || !process.env.TIGRIS_SECRET_ACCESS_KEY) return NextResponse.json({ error: "Tigris recording storage is not configured." }, { status: 503 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "CRM database is unavailable." }, { status: 503 });
  const channels = body.channels === 2 ? 2 : 1;
  const bytes = Buffer.from(body.audio, "base64");
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE" || bytes.readUInt32LE(24) !== 8000 || bytes.readUInt16LE(22) !== channels || bytes.readUInt16LE(34) !== 16) {
    return NextResponse.json({ error: "Recording must be 8 kHz PCM16 WAV with the declared channel count." }, { status: 400 });
  }
  const { data: conversation } = await admin.from("conversations").select("lead_id").eq("id", body.conversationId).maybeSingle();
  const { data: callEvent } = await admin.from("call_events").select("call_history_id").eq("event_type", "vobiz.call_started").filter("payload->>CallUUID", "eq", body.callId).maybeSingle();
  const key = `vobiz/${new Date().toISOString().slice(0, 10)}/${body.callId}.wav`;
  try {
    await putRecording(key, bytes, "audio/wav");
    const seconds = Math.round(Math.max(0, bytes.length - 44) / (8000 * 2 * channels));
    const { data, error } = await admin.from("recordings").insert({
      call_history_id: callEvent?.call_history_id ?? null,
      lead_id: conversation?.lead_id ?? null,
      direction: body.direction === "incoming" ? "incoming" : "outgoing",
      status: "ready", object_key: key, original_filename: `${body.callId}.wav`, content_type: "audio/wav", format: "wav",
      bitrate_kbps: 128 * channels, sample_rate_hz: 8000, channels, size_bytes: bytes.length, duration_seconds: seconds, upload_attempts: 1,
    }).select("id").single();
    if (error) throw error;
    if (callEvent?.call_history_id) await admin.from("call_history").update({ recording_path: key }).eq("id", callEvent.call_history_id);
    await admin.from("call_events").insert({ call_history_id: callEvent?.call_history_id ?? null, event_type: "vobiz.recording_stored", payload: { CallUUID: body.callId, conversationId: body.conversationId, recordingId: data.id, objectKey: key, bytes: bytes.length, durationSeconds: seconds } });
    return NextResponse.json({ stored: true, recordingId: data.id });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not store the Vobiz recording." }, { status: 500 });
  }
}
