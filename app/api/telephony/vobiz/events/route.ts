import { NextResponse } from "next/server";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { validVobizSignature } from "../../../../../lib/telephony/vobiz-webhook";

export async function POST(request: Request) {
  if (!validVobizSignature(request)) return NextResponse.json({ error: "Invalid Vobiz signature." }, { status: 401 });
  const form = await request.formData().catch(() => null);
  const body: Record<string, string> = {};
  if (form) form.forEach((value, key) => { body[key] = String(value); });
  else Object.assign(body, await request.json().catch(() => ({})) as Record<string, string>);
  const admin = createAdminClient();
  if (admin) {
    const callId = String(body.CallUUID ?? body.call_uuid ?? "");
    const conversationId = new URL(request.url).searchParams.get("conversationId");
    const { error } = await admin.from("call_events").insert({
      event_type: `vobiz.${String(body.Event ?? body.event ?? body.CallStatus ?? "status").toLowerCase()}`,
      payload: { ...body, conversationId },
    });
    if (error) return NextResponse.json({ error: "Could not persist Vobiz call event." }, { status: 500 });
    const status = String(body.CallStatus ?? body.Event ?? body.event ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-");
    const terminalStatuses = new Set(["completed", "hangup", "failed", "busy", "no-answer", "noanswer", "canceled", "cancelled", "rejected"]);
    const isTerminal = terminalStatuses.has(status);
    if (conversationId && isTerminal) {
      await admin.from("conversations").update({ status: "closed", last_message_at: new Date().toISOString() }).eq("id", conversationId);
    }
    if (callId && isTerminal) {
      const { data: started } = await admin.from("call_events").select("call_history_id").eq("event_type", "vobiz.call_started").filter("payload->>CallUUID", "eq", callId).maybeSingle();
      if (started?.call_history_id) {
        const start = body.StartTime ? Date.parse(String(body.StartTime)) : NaN;
        const end = body.EndTime ? Date.parse(String(body.EndTime)) : Date.now();
        const providerDuration = Number(body.Duration ?? body.duration);
        const update: Record<string, unknown> = { outcome: status === "hangup" ? "completed" : status, ended_at: Number.isFinite(end) ? new Date(end).toISOString() : new Date().toISOString(), duration_seconds: Number.isFinite(providerDuration) ? Math.max(0, Math.round(providerDuration)) : Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, Math.round((end - start) / 1000)) : 0 };
        if (conversationId) {
          const { data: messages } = await admin.from("conversation_messages").select("sender,content").eq("conversation_id", conversationId).order("created_at", { ascending: true });
          update.transcript = (messages ?? []).map((message) => `${message.sender === "customer" ? "Customer" : "Agent"}: ${message.content}`).join("\n");
        }
        await admin.from("call_history").update(update).eq("id", started.call_history_id);
      }
    }
  }
  return NextResponse.json({ received: true });
}
