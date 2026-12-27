import { NextResponse } from "next/server";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { validVobizSignature } from "../../../../../lib/telephony/vobiz-webhook";
import { normalizeVobizStatus, vobizEventKey, vobizEventTime } from "../../../../../lib/telephony/vobiz-callback";
import { readTextBody } from "@/lib/server/request-body";
import { checkWebhookReplay } from "../../../../../lib/telephony/webhook-replay";
import { rateLimit } from "../../../../../lib/server/rate-limit";

export async function POST(request: Request) {
  if (!validVobizSignature(request)) return NextResponse.json({ error: "Invalid Vobiz signature." }, { status: 401 });
  const limited = rateLimit("provider:events", 1200);
  if (limited) return limited;
  const parsedBody = await readTextBody(request, 32_000);
  if (parsedBody.error) return parsedBody.error;
  const raw = parsedBody.data;
  const replay = await checkWebhookReplay(request, "events", raw);
  if (replay === "replay") return NextResponse.json({ error: "Conflicting callback replay." }, { status: 409 });
  if (replay === "unavailable") return NextResponse.json({ error: "Callback verification unavailable." }, { status: 503 });
  let body: Record<string, string>;
  try {
    if (request.headers.get("content-type")?.includes("json")) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      body = Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value ?? "")]));
    } else body = Object.fromEntries(new URLSearchParams(raw));
  } catch { return NextResponse.json({ error: "Invalid callback payload." }, { status: 400 }); }
  const callId = body.CallUUID || body.call_uuid;
  if (!callId || !/^[\w-]{8,100}$/.test(callId)) return NextResponse.json({ error: "Invalid call ID." }, { status: 400 });
  const status = normalizeVobizStatus(body);
  const receivedAt = new Date();
  const occurredAt = vobizEventTime(body, receivedAt);
  // Retain only lifecycle fields. Provider callback payloads can contain customer PII.
  const payload = Object.fromEntries(["CallStatus", "Event", "StartTime", "EndTime", "Duration", "BillDuration", "HangupCauseName"]
    .filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
  const admin = createAdminClient();
  if (!admin) { console.error(JSON.stringify({ level: "error", event: "vobiz_callback_failed", stage: "database_client" })); return NextResponse.json({ error: "CRM database unavailable." }, { status: 503 }); }
  const { data, error } = await admin.rpc("crm_record_vobiz_callback", {
    p_event_key: vobizEventKey(body), p_call_id: callId, p_status: status,
    p_occurred_at: occurredAt.toISOString(), p_conversation_id: null, p_payload: payload,
  });
  if (error) { console.error(JSON.stringify({ level: "error", event: "vobiz_callback_failed", stage: "database_rpc" })); return NextResponse.json({ error: "Callback could not be recorded for reconciliation." }, { status: 503 }); }
  return NextResponse.json({ received: true, duplicate: Boolean((data as { duplicate?: boolean } | null)?.duplicate) });
}
