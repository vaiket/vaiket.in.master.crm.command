import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createAdminClient } from "../../../../../lib/supabase/admin";

export const runtime = "nodejs";

function authorized(request: Request) {
  const expected = process.env.VOBIZ_EDGE_SECRET ?? "";
  const supplied = request.headers.get("x-vobiz-edge-secret") ?? "";
  return Boolean(expected && expected.length === supplied.length && timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)));
}

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as { callId?: string; conversationId?: string; eventType?: string; details?: Record<string, unknown> } | null;
  const allowed = new Set(["media_started", "media_diagnostics", "barge_in", "barge_in_during_processing", "media_closed"]);
  if (!body?.callId || !body.conversationId || !body.eventType || !allowed.has(body.eventType)) return NextResponse.json({ error: "Invalid media event." }, { status: 400 });
  if (JSON.stringify(body.details ?? {}).length > 6000) return NextResponse.json({ error: "Media diagnostics are too large." }, { status: 413 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "CRM database is unavailable." }, { status: 503 });
  const { data: started } = await admin.from("call_events").select("call_history_id").eq("event_type", "vobiz.call_started").filter("payload->>CallUUID", "eq", body.callId).maybeSingle();
  const { error } = await admin.from("call_events").insert({
    call_history_id: started?.call_history_id ?? null,
    event_type: `vobiz.${body.eventType}`,
    payload: { CallUUID: body.callId, conversationId: body.conversationId, ...(body.details ?? {}) },
  });
  if (error) return NextResponse.json({ error: "Could not persist media event." }, { status: 500 });
  return NextResponse.json({ stored: true });
}
