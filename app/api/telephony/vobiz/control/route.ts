import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { vobizCredentials, vobizRequest } from "../../../../../lib/telephony/vobiz";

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
  const body = parsedBody.data as { callId?: string; action?: string; reason?: string } | null;
  if (!body?.callId || !/^[\w-]{8,100}$/.test(body.callId) || body.action !== "hangup") return NextResponse.json({ error: "Invalid call control request." }, { status: 400 });
  const admin = createAdminClient();
  if (!admin || !vobizCredentials()) return NextResponse.json({ error: "Vobiz call control is unavailable." }, { status: 503 });
  const { data: started } = await admin.from("call_events").select("call_history_id,payload").eq("event_type", "vobiz.call_started").filter("payload->>CallUUID", "eq", body.callId).maybeSingle();
  if (!started?.call_history_id) return NextResponse.json({ error: "The Vobiz call is not registered in CRM." }, { status: 404 });
  const id = encodeURIComponent(process.env.VOBIZ_AUTH_ID!.trim());
  try {
    await vobizRequest(`/Account/${id}/Call/${encodeURIComponent(body.callId)}/`, { method: "DELETE" });
    await admin.from("call_events").insert({ call_history_id: started.call_history_id, event_type: "vobiz.call_control", payload: { CallUUID: body.callId, action: "hangup", reason: body.reason || "requested", source: "edge_silence_watchdog" } });
    return NextResponse.json({ ended: true });
  } catch (error) {
    return NextResponse.json({ error: "Vobiz could not end the call." }, { status: 502 });
  }
}
