import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";
import { normalizeE164, probeVobizAnswerEndpoint, VobizHttpError, VobizTransportError, vobizCredentials } from "../../../../../lib/telephony/vobiz";
import { signCallbackContext } from "../../../../../lib/telephony/callback-context";
import { vobizProvider } from "../../../../../lib/telephony/vobiz-provider";
import { reconcileActiveVobizCalls } from "../../../../../lib/telephony/vobiz-reconciliation";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { voiceAiReadiness } from "../../../../../lib/ai/voice-readiness";
import { rateLimit } from "../../../../../lib/server/rate-limit";

type CallBody = {
  requestId?: string; to?: string; agentId?: string; consentConfirmed?: boolean;
  recordingConsent?: boolean; durationSeconds?: number; silenceTimeoutSeconds?: number; aiRetryAttempts?: number;
};
type Admission = {
  existing: boolean; state: string; callHistoryId: string; conversationId: string;
  providerCallId?: string | null;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function configuredInteger(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  return Math.max(min, Math.min(max, Number.isFinite(value) ? Math.floor(value) : fallback));
}

export async function POST(request: Request) {
  const auth = await requireStaff();
  if (isAuthError(auth)) return auth;
  if (process.env.TELEPHONY_DIALING_ENABLED !== "true") {
    return NextResponse.json({ error: "Manual Vobiz dialing is disabled by server configuration." }, { status: 403 });
  }
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as CallBody | null;
  if (!body?.consentConfirmed) return NextResponse.json({ error: "Confirm recorded recipient consent before calling." }, { status: 400 });
  if (!body.requestId || !UUID.test(body.requestId)) return NextResponse.json({ error: "A stable request ID is required." }, { status: 400 });
  if (!body.agentId || !UUID.test(body.agentId)) return NextResponse.json({ error: "Select an active AI agent." }, { status: 400 });
  const destination = normalizeE164(body.to ?? "");
  if (!/^\+[1-9]\d{7,14}$/.test(destination)) return NextResponse.json({ error: "Enter a valid E.164 phone number." }, { status: 400 });
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Call admission service unavailable." }, { status: 503 });
  let testNumberTrackOnly = false;
  if (destination === "+917992458570") {
    const { data, error } = await admin.rpc("crm_ai_is_track_only_number", { p_phone: destination });
    if (error || typeof data !== "boolean") return NextResponse.json({ error: "Test-number policy could not be verified." }, { status: 503 });
    testNumberTrackOnly = data;
  }
  if (!testNumberTrackOnly) {
    const limited = rateLimit(`dial:${auth.userId}`, 10);
    if (limited) return limited;
  }
  const { data: agent, error: agentError } = await auth.client.from("ai_agents")
    .select("id,active,max_call_duration_seconds,greeting").eq("id", body.agentId).single();
  if (agentError || !agent?.active) return NextResponse.json({ error: "The selected AI agent is unavailable." }, { status: 400 });
  if (!vobizCredentials() || !process.env.VOBIZ_FROM_NUMBER?.trim() || !process.env.VOBIZ_ANSWER_URL?.trim()
    || !process.env.VOBIZ_STATUS_CALLBACK_URL?.trim() || !process.env.VOBIZ_MEDIA_WS_URL?.trim()) {
    return NextResponse.json({ error: "Vobiz caller ID and callback endpoints must be configured." }, { status: 503 });
  }
  if (!/^\+[1-9]\d{7,14}$/.test(normalizeE164(process.env.VOBIZ_FROM_NUMBER.trim()))) {
    return NextResponse.json({ error: "Vobiz caller ID must be an E.164 number." }, { status: 503 });
  }
  let answerUrl: URL;
  let statusUrl: URL;
  try {
    answerUrl = new URL(process.env.VOBIZ_ANSWER_URL.trim());
    statusUrl = new URL(process.env.VOBIZ_STATUS_CALLBACK_URL.trim());
    const mediaUrl = new URL(process.env.VOBIZ_MEDIA_WS_URL.trim());
    if (answerUrl.protocol !== "https:" || statusUrl.protocol !== "https:"
      || (process.env.NODE_ENV === "production" && (mediaUrl.protocol !== "wss:"
        || answerUrl.hostname !== "voice.vaiket.in" || statusUrl.hostname !== "voice.vaiket.in"
        || mediaUrl.hostname !== "voice.vaiket.in" || answerUrl.pathname !== "/api/telephony/vobiz/answer"
        || statusUrl.pathname !== "/api/telephony/vobiz/events" || mediaUrl.pathname !== "/ws"))) {
      throw new Error("Invalid Vobiz callback transport.");
    }
  } catch { return NextResponse.json({ error: "Vobiz callbacks require valid HTTPS endpoints and secure media transport." }, { status: 503 }); }
  const webhook = await probeVobizAnswerEndpoint(process.env.VOBIZ_ANSWER_URL.trim());
  if (!webhook.ready) return NextResponse.json({ error: webhook.reason }, { status: 503 });
  const configuredMaxDuration = configuredInteger("VOBIZ_MAX_CALL_DURATION_SECONDS", 14_400, 30, 14_400);
  const agentMaxDuration = Math.max(30, Math.min(14_400, Number(agent.max_call_duration_seconds ?? 14_400)));
  const maxDuration = Math.min(configuredMaxDuration, Number.isFinite(agentMaxDuration) ? agentMaxDuration : 14_400);
  const requestedDuration = Math.floor(Number(body.durationSeconds ?? configuredInteger("VOBIZ_DEFAULT_CALL_DURATION_SECONDS", 14_400, 30, 14_400)) || 14_400);
  const durationSeconds = Math.max(30, Math.min(maxDuration, requestedDuration));
  const silenceTimeoutSeconds = Math.max(0, Math.min(900, Math.floor(Number(body.silenceTimeoutSeconds ?? configuredInteger("VOBIZ_DEFAULT_SILENCE_TIMEOUT_SECONDS", 0, 0, 900)) || 0)));
  const aiRetryAttempts = Math.max(1, Math.min(2, Math.floor(Number(body.aiRetryAttempts ?? configuredInteger("VOBIZ_AI_RETRY_ATTEMPTS", 1, 1, 2)) || 1)));
  const ai = await voiceAiReadiness(admin, auth.userId, { greetingCharacters: agent.greeting?.length ?? 250, retryAttempts: aiRetryAttempts, trackOnly: testNumberTrackOnly });
  if (!ai.ready) return NextResponse.json({ error: ai.reason, code: ai.code }, { status: 503 });

  // A missing hangup callback must not block the next manual call once Vobiz has a completed CDR.
  try { await reconcileActiveVobizCalls(admin); }
  catch { return NextResponse.json({ error: "Call-state reconciliation is unavailable. Review the current call before retrying." }, { status: 503 }); }

  // Admission, eligibility, call history and conversation creation are one database transaction.
  const { data: admitted, error: admissionError } = await admin.rpc("crm_admit_vobiz_call", {
    p_actor_id: auth.userId, p_request_id: body.requestId, p_phone: destination, p_agent_id: body.agentId,
  });
  if (admissionError || !admitted) {
    const status = admissionError?.code === "23505" ? 409 : 503;
    return NextResponse.json({ error: "Call admission is unavailable. Review CRM eligibility and call history." }, { status });
  }
  const admission = admitted as Admission;
  if (admission.existing) {
    return NextResponse.json({
      duplicate: true, state: admission.state, callHistoryId: admission.callHistoryId,
      conversationId: admission.conversationId, providerCallId: admission.providerCallId ?? null,
      message: "This request was already admitted. No second provider request was sent.",
    }, { status: 202 });
  }
  const finish = async (state: "accepted" | "unconfirmed" | "failed", providerCallId?: string, payload?: Record<string, unknown>) =>
    admin.rpc("crm_finish_vobiz_start", {
      p_actor_id: auth.userId, p_request_id: body.requestId, p_state: state,
      p_provider_call_id: providerCallId ?? null, p_payload: payload ?? {},
    });

  answerUrl.searchParams.set("agentId", agent.id);
  answerUrl.searchParams.set("conversationId", admission.conversationId);
  answerUrl.searchParams.set("direction", "outgoing");
  answerUrl.searchParams.set("recordingConsent", String(body.recordingConsent === true));
  answerUrl.searchParams.set("silenceTimeoutSeconds", String(silenceTimeoutSeconds));
  answerUrl.searchParams.set("aiRetryAttempts", String(aiRetryAttempts));
  signCallbackContext(answerUrl);
  statusUrl.searchParams.set("conversationId", admission.conversationId);

  let providerAccepted = false;
  try {
    try {
      const crmOrigin = process.env.VOBIZ_CRM_INTERNAL_ORIGIN?.trim() || (process.env.NODE_ENV === "production" ? "http://127.0.0.1:5000" : "http://127.0.0.1:3000");
      const warmed = await fetch(`${crmOrigin}/api/telephony/vobiz/media-turn`, {
        method: "POST", headers: { "content-type": "application/json", "x-vobiz-edge-secret": process.env.VOBIZ_EDGE_SECRET ?? "" },
        body: JSON.stringify({ callId: admission.providerCallId ?? admission.callHistoryId, agentId: agent.id, conversationId: admission.conversationId, preload: true }),
        signal: AbortSignal.timeout(1500),
      });
      if (!warmed.ok) console.error(JSON.stringify({ level: "warn", event: "vobiz_context_preload_failed", status: warmed.status }));
      await warmed.arrayBuffer();
    } catch { console.error(JSON.stringify({ level: "warn", event: "vobiz_context_preload_failed", reason: "unavailable" })); }
    const timeout = Number(process.env.VOBIZ_CALL_CREATE_TIMEOUT_MS ?? 20000);
    const { providerCallId: callId } = await vobizProvider.startOutbound({
      from: process.env.VOBIZ_FROM_NUMBER!.trim(), to: destination,
      answerUrl: answerUrl.toString(), statusUrl: statusUrl.toString(), timeLimitSeconds: durationSeconds,
      timeoutMs: Math.max(5000, Math.min(30000, Number.isFinite(timeout) ? timeout : 20000)),
    });
    providerAccepted = true;
    if (!callId) throw new Error("Vobiz accepted the call without a call ID.");
    const { error } = await finish("accepted", callId, {
      agentId: agent.id, direction: "outgoing", recordingConsent: body.recordingConsent === true,
      consentConfirmed: true, durationSeconds, silenceTimeoutSeconds, aiRetryAttempts,
    });
    if (error) return NextResponse.json({
      call: { request_uuid: callId }, conversationId: admission.conversationId, callHistoryId: admission.callHistoryId,
      trackingWarning: "Vobiz accepted the call, but CRM tracking needs reconciliation. Do not redial.",
    }, { status: 202 });
    const { error: reconciliationError } = await admin.rpc("crm_reconcile_vobiz_state");
    if (reconciliationError) return NextResponse.json({
      call: { request_uuid: callId }, conversationId: admission.conversationId, callHistoryId: admission.callHistoryId,
      trackingWarning: "Vobiz accepted the call, but pending callbacks need reconciliation. Do not redial.",
    }, { status: 202 });
    return NextResponse.json({
      call: { request_uuid: callId }, conversationId: admission.conversationId, callHistoryId: admission.callHistoryId,
      durationSeconds, silenceTimeoutSeconds, aiRetryAttempts,
    });
  } catch (error) {
    const unconfirmed = providerAccepted || error instanceof VobizTransportError
      || (error instanceof VobizHttpError && (error.status >= 500 || error.status === 408 || error.status === 429));
    const { error: finishError } = await finish(unconfirmed ? "unconfirmed" : "failed");
    if (finishError) return NextResponse.json({
      error: "The call result and CRM state require manual reconciliation. Do not redial.",
      uncertain: true, callHistoryId: admission.callHistoryId,
    }, { status: 503 });
    if (unconfirmed) return NextResponse.json({
      error: "Vobiz did not confirm whether the call started. Check provider and CRM history before another attempt.",
      uncertain: true, callHistoryId: admission.callHistoryId, conversationId: admission.conversationId,
    }, { status: 504 });
    return NextResponse.json({ error: "Vobiz could not start the call." }, { status: 502 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requireStaff();
  if (isAuthError(auth)) return auth;
  const callId = new URL(request.url).searchParams.get("callId");
  if (!callId || !/^[\w-]{8,100}$/.test(callId)) return NextResponse.json({ error: "A valid Vobiz call ID is required." }, { status: 400 });
  const { data: call } = await auth.client.from("call_history").select("id,lead_id")
    .eq("provider_call_id", callId).maybeSingle();
  if (!call) return NextResponse.json({ error: "Call not found in CRM." }, { status: 404 });
  if (auth.role === "agent") {
    const { data: lead } = await auth.client.from("leads").select("owner_id").eq("id", call.lead_id).maybeSingle();
    if (lead?.owner_id !== auth.userId) return NextResponse.json({ error: "Insufficient permissions." }, { status: 403 });
  }
  try {
    await vobizProvider.endCall(callId);
    return NextResponse.json({ ended: true });
  } catch (error) {
    return NextResponse.json({ error: "Vobiz could not end the call." }, { status: 502 });
  }
}
