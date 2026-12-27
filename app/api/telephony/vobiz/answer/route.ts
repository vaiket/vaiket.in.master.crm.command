import { readFormBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { createHmac } from "node:crypto";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { validVobizSignature } from "../../../../../lib/telephony/vobiz-webhook";
import { validCallbackContext } from "../../../../../lib/telephony/callback-context";
import { checkWebhookReplay } from "../../../../../lib/telephony/webhook-replay";
import { rateLimit } from "../../../../../lib/server/rate-limit";

function escapeXmlAttribute(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!);
}

export async function POST(request: Request) {
  if (!validVobizSignature(request)) return new NextResponse("Unauthorized", { status: 401 });
  const limited = rateLimit("provider:answer", 600);
  if (limited) return limited;
  const parsedForm = await readFormBody(request, 32_000);
  if (parsedForm.error) return parsedForm.error;
  const form = parsedForm.data;
  const replay = await checkWebhookReplay(request, "answer", JSON.stringify([...form.entries()]));
  if (replay === "replay") return new NextResponse("Conflicting callback replay", { status: 409 });
  if (replay === "unavailable") return new NextResponse("Callback verification unavailable", { status: 503 });
  const callId = String(form?.get("CallUUID") ?? form?.get("call_uuid") ?? "");
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(callId)) return new NextResponse("Invalid call ID", { status: 400 });
  const query = new URL(request.url).searchParams;
  const outgoing = ["agentId","conversationId","direction","recordingConsent","silenceTimeoutSeconds","aiRetryAttempts","ctxSig"]
    .some((key) => query.has(key));
  if (outgoing && (!validCallbackContext(new URL(request.url)) || query.get("direction") !== "outgoing")) {
    return new NextResponse("Invalid callback context", { status: 401 });
  }
  const agentId = outgoing ? query.get("agentId") || "" : process.env.VOBIZ_DEFAULT_AGENT_ID || "";
  const admin = createAdminClient();
  if (!admin || !agentId) return new NextResponse("No active voice agent is assigned", { status: 503 });
  const { data: agent } = await admin.from("ai_agents").select("id").eq("id", agentId).eq("active", true).maybeSingle();
  if (!agent) return new NextResponse("No active voice agent is assigned", { status: 503 });
  let conversationId = outgoing ? query.get("conversationId") || "" : "";
  if (!conversationId) {
    const { data, error } = await admin.rpc("crm_get_or_create_inbound_conversation", { p_provider: "vobiz", p_call_id: callId });
    if (error || !data) return new NextResponse("Could not create call session", { status: 503 });
    conversationId = data as string;
  }
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const base = process.env.VOBIZ_MEDIA_WS_URL?.trim();
  let mediaUrl: URL;
  try {
    if (base) mediaUrl = new URL(base);
    else if (host) mediaUrl = new URL(`wss://${host}/ws`);
    else throw new Error("No public host");
  } catch { return new NextResponse("Media stream endpoint is not configured", { status: 503 }); }
  if (process.env.NODE_ENV === "production" && (mediaUrl.protocol !== "wss:" || mediaUrl.hostname !== "voice.vaiket.in" || mediaUrl.pathname !== "/ws")) return new NextResponse("Media stream endpoint is invalid", { status: 503 });
  const direction = outgoing ? "outgoing" : "incoming";
  const recordingConsent = outgoing && query.get("recordingConsent") === "true";
  const silenceTimeoutSeconds = Number((outgoing ? query.get("silenceTimeoutSeconds") : null) ?? process.env.VOBIZ_DEFAULT_SILENCE_TIMEOUT_SECONDS ?? 45);
  if (!Number.isInteger(silenceTimeoutSeconds) || silenceTimeoutSeconds < 0 || silenceTimeoutSeconds > 900) return new NextResponse("Silence timeout is invalid", { status: 400 });
  const aiRetryAttempts = Number((outgoing ? query.get("aiRetryAttempts") : null) ?? process.env.VOBIZ_AI_RETRY_ATTEMPTS ?? 1);
  if (!Number.isInteger(aiRetryAttempts) || aiRetryAttempts < 1 || aiRetryAttempts > 2) return new NextResponse("AI retry policy is invalid", { status: 400 });
  const expires = String(Date.now() + 10 * 60 * 1000);
  const mediaSecret = process.env.VOBIZ_MEDIA_SECRET || process.env.VOBIZ_AUTH_TOKEN || "";
  if (!mediaSecret) return new NextResponse("Media authentication is not configured", { status: 503 });
  const claims = `${callId}.${agentId}.${conversationId}.${direction}.${recordingConsent}.${silenceTimeoutSeconds}.${aiRetryAttempts}.${expires}`;
  const signature = createHmac("sha256", mediaSecret).update(claims).digest("hex");
  mediaUrl.searchParams.set("callId", callId);
  mediaUrl.searchParams.set("agentId", agentId);
  mediaUrl.searchParams.set("conversationId", conversationId);
  mediaUrl.searchParams.set("direction", direction);
  mediaUrl.searchParams.set("recordingConsent", String(recordingConsent));
  mediaUrl.searchParams.set("silenceTimeoutSeconds", String(silenceTimeoutSeconds));
  mediaUrl.searchParams.set("aiRetryAttempts", String(aiRetryAttempts));
  mediaUrl.searchParams.set("expires", expires);
  mediaUrl.searchParams.set("signature", signature);
  let streamStatus = "";
  try {
    if (process.env.VOBIZ_STATUS_CALLBACK_URL?.trim()) {
      const callback = new URL(process.env.VOBIZ_STATUS_CALLBACK_URL.trim());
      if (process.env.NODE_ENV === "production" && (callback.protocol !== "https:" || callback.hostname !== "voice.vaiket.in" || callback.pathname !== "/api/telephony/vobiz/events")) throw new Error("Invalid status callback");
      callback.searchParams.set("conversationId", conversationId);
      streamStatus = ` statusCallbackUrl="${escapeXmlAttribute(callback.toString())}" statusCallbackMethod="POST"`;
    }
  } catch { return new NextResponse("Stream status callback URL is invalid", { status: 503 }); }
  const mediaText = mediaUrl.toString().replace(/[<&>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Response><Stream bidirectional="true" audioTrack="inbound" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000"${streamStatus}>${mediaText}</Stream></Response>`;
  return new NextResponse(xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" } });
}
