import { NextResponse } from "next/server";
import { createHmac } from "node:crypto";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { validVobizSignature } from "../../../../../lib/telephony/vobiz-webhook";

function escapeXmlAttribute(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!);
}

export async function POST(request: Request) {
  if (!validVobizSignature(request)) return new NextResponse("Unauthorized", { status: 401 });
  const form = await request.formData().catch(() => null);
  const callId = String(form?.get("CallUUID") ?? form?.get("call_uuid") ?? "");
  if (!callId) return new NextResponse("Missing call ID", { status: 400 });
  const query = new URL(request.url).searchParams;
  const agentId = query.get("agentId") || process.env.VOBIZ_DEFAULT_AGENT_ID || "";
  const admin = createAdminClient();
  if (!admin || !agentId) return new NextResponse("No active voice agent is assigned", { status: 503 });
  let conversationId = query.get("conversationId") || "";
  if (!conversationId) {
    const { data: conversation, error } = await admin.from("conversations").insert({ lead_id: null, channel: "call", status: "open", last_message_at: new Date().toISOString() }).select("id").single();
    if (error || !conversation) return new NextResponse("Could not create call session", { status: 503 });
    conversationId = conversation.id;
  }
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const base = process.env.VOBIZ_MEDIA_WS_URL?.trim();
  let mediaUrl: URL;
  try {
    if (base) mediaUrl = new URL(base);
    else if (host) mediaUrl = new URL(`wss://${host}/ws`);
    else throw new Error("No public host");
  } catch { return new NextResponse("Media stream endpoint is not configured", { status: 503 }); }
  if (mediaUrl.protocol !== "wss:" && process.env.NODE_ENV === "production") return new NextResponse("Media stream must use WSS", { status: 503 });
  const direction = query.get("direction") || "incoming";
  const recordingConsent = query.get("recordingConsent") === "true";
  const silenceTimeoutSeconds = Number(query.get("silenceTimeoutSeconds") ?? process.env.VOBIZ_DEFAULT_SILENCE_TIMEOUT_SECONDS ?? 45);
  if (!Number.isInteger(silenceTimeoutSeconds) || silenceTimeoutSeconds < 0 || silenceTimeoutSeconds > 900) return new NextResponse("Silence timeout is invalid", { status: 400 });
  const aiRetryAttempts = Number(query.get("aiRetryAttempts") ?? process.env.VOBIZ_AI_RETRY_ATTEMPTS ?? 1);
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
      callback.searchParams.set("conversationId", conversationId);
      streamStatus = ` statusCallbackUrl="${escapeXmlAttribute(callback.toString())}" statusCallbackMethod="POST"`;
    }
  } catch { return new NextResponse("Stream status callback URL is invalid", { status: 503 }); }
  const mediaText = mediaUrl.toString().replace(/[<&>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Response><Stream bidirectional="true" audioTrack="inbound" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000"${streamStatus}>${mediaText}</Stream></Response>`;
  return new NextResponse(xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" } });
}
