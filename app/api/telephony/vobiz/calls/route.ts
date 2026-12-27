import { NextResponse } from "next/server";
import { createClient } from "../../../../../lib/supabase/server";
import { normalizeE164, probeVobizAnswerEndpoint, VobizHttpError, VobizTransportError, vobizCredentials, vobizRequest } from "../../../../../lib/telephony/vobiz";

type CallBody = { to?: string; agentId?: string; consentConfirmed?: boolean; recordingConsent?: boolean; durationSeconds?: number; silenceTimeoutSeconds?: number; aiRetryAttempts?: number };
const activeCallOutcomes = ["initiated", "ringing", "answered", "in-progress", "provider_unconfirmed"];
let localDialInProgress = false;

function configuredInteger(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  return Math.max(min, Math.min(max, Number.isFinite(value) ? Math.floor(value) : fallback));
}

export async function POST(request: Request) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  if (process.env.TELEPHONY_DIALING_ENABLED !== "true") return NextResponse.json({ error: "Manual Vobiz dialing is disabled by server configuration." }, { status: 403 });
  if (localDialInProgress) return NextResponse.json({ error: "A manual Vobiz call is already being started." }, { status: 409 });
  const body = await request.json().catch(() => null) as CallBody | null;
  if (!body?.consentConfirmed) return NextResponse.json({ error: "Confirm the recipient has consented to this test call." }, { status: 400 });
  if (!body.agentId) return NextResponse.json({ error: "Select an active AI agent." }, { status: 400 });
  const destination = normalizeE164(body.to ?? "");
  if (!/^\+[1-9]\d{7,14}$/.test(destination)) return NextResponse.json({ error: "Enter a valid E.164 phone number." }, { status: 400 });
  const { data: agent, error: agentError } = await client.from("ai_agents").select("id,active,max_call_duration_seconds").eq("id", body.agentId).single();
  if (agentError || !agent?.active) return NextResponse.json({ error: "The selected AI agent is unavailable." }, { status: 400 });
  if (!vobizCredentials() || !process.env.VOBIZ_FROM_NUMBER?.trim() || !process.env.VOBIZ_ANSWER_URL?.trim() || !process.env.VOBIZ_STATUS_CALLBACK_URL?.trim() || !process.env.VOBIZ_MEDIA_WS_URL?.trim()) {
    return NextResponse.json({ error: "Vobiz caller ID, answer, status, and media endpoints must be configured." }, { status: 503 });
  }

  // Recheck after the agent query: two requests can pass the first check while awaiting Supabase.
  if (localDialInProgress) return NextResponse.json({ error: "A manual Vobiz call is already being started." }, { status: 409 });
  localDialInProgress = true;
  let conversationId = "";
  let callHistoryId = "";
  let providerAccepted = false;
  try {
    const { data: activeCalls, error: activeCallError } = await client.from("call_history")
      .select("id").is("ended_at", null).in("outcome", activeCallOutcomes).limit(1);
    if (activeCallError) return NextResponse.json({ error: "Could not verify existing active calls." }, { status: 503 });
    if (activeCalls?.length) return NextResponse.json({ error: "End the active call before starting another manual call." }, { status: 409 });

    const digits = destination.replace(/\D/g, "");
    const { data: possibleLeads, error: leadLookupError } = await client.from("leads")
      .select("id,phone,consented_to_call,do_not_contact").ilike("phone", `%${digits.slice(-10)}`).limit(20);
    if (leadLookupError) return NextResponse.json({ error: "Could not verify call consent for the destination." }, { status: 503 });
    const matchingLead = (possibleLeads ?? []).find((lead) => normalizeE164(lead.phone ?? "").replace(/\D/g, "").slice(-10) === digits.slice(-10));
    if (matchingLead && (!matchingLead.consented_to_call || matchingLead.do_not_contact)) {
      return NextResponse.json({ error: "This lead has not consented to calls or is marked do not contact." }, { status: 403 });
    }
    const { data: businessPhone, error: businessPhoneError } = await client.from("business_phone_numbers")
      .select("business_id,consented_to_call,do_not_contact").eq("phone_normalized", destination).maybeSingle();
    if (businessPhoneError) return NextResponse.json({ error: "Could not verify business phone consent for the destination." }, { status: 503 });
    if (businessPhone) {
      const { data: business, error: businessError } = await client.from("business_profiles")
        .select("deleted_at").eq("id", businessPhone.business_id).maybeSingle();
      if (businessError || !business) return NextResponse.json({ error: "Could not verify the business profile for this destination." }, { status: 503 });
      if (business.deleted_at || !businessPhone.consented_to_call || businessPhone.do_not_contact) {
        return NextResponse.json({ error: "This business phone is archived, marked do not contact, or has no recorded call consent." }, { status: 403 });
      }
    }
    const webhook = await probeVobizAnswerEndpoint(process.env.VOBIZ_ANSWER_URL.trim());
    if (!webhook.ready) return NextResponse.json({ error: webhook.reason }, { status: 503 });
    let leadId = matchingLead?.id ?? null;
    if (!leadId) {
      // call_history requires a lead foreign key; create a consented direct-call contact so unlinked calls remain visible.
      const { data: directContact, error: directContactError } = await client.from("leads").insert({
        name: `Manual call ${destination}`, company: "Direct call", phone: destination, source: "Manual Vobiz call",
        status: "new", consented_to_call: true, consented_at: new Date().toISOString(),
        consent_source: "Consent confirmed on the CRM call form", do_not_contact: false,
        metadata: { created_for_manual_call: true, created_by: user.id },
      }).select("id").single();
      if (directContactError || !directContact) return NextResponse.json({ error: "Could not create the contact required to record this manual call." }, { status: 503 });
      leadId = directContact.id;
    }

    const { data: conversation, error: conversationError } = await client.from("conversations").insert({ lead_id: leadId, channel: "call", status: "open", last_message_at: new Date().toISOString() }).select("id").single();
    if (conversationError || !conversation) return NextResponse.json({ error: "Could not create CRM call session." }, { status: 503 });
    conversationId = conversation.id;
    const { data: history, error: historyError } = await client.from("call_history")
      .insert({ lead_id: leadId, phone: destination, outcome: "initiated", started_at: new Date().toISOString() }).select("id").single();
    if (historyError || !history) {
      await client.from("conversations").update({ status: "closed" }).eq("id", conversationId);
      return NextResponse.json({ error: "Could not create CRM call history." }, { status: 503 });
    }
    callHistoryId = history.id;

    const maxDuration = Math.min(configuredInteger("VOBIZ_MAX_CALL_DURATION_SECONDS", 900, 30, 7200), Number(agent.max_call_duration_seconds ?? 900));
    const durationSeconds = Math.max(30, Math.min(maxDuration, Math.floor(Number(body.durationSeconds ?? configuredInteger("VOBIZ_DEFAULT_CALL_DURATION_SECONDS", 180, 30, 7200)) || 180)));
    const silenceTimeoutSeconds = Math.max(0, Math.min(900, Math.floor(Number(body.silenceTimeoutSeconds ?? configuredInteger("VOBIZ_DEFAULT_SILENCE_TIMEOUT_SECONDS", 45, 0, 900)) || 0)));
    const aiRetryAttempts = Math.max(1, Math.min(2, Math.floor(Number(body.aiRetryAttempts ?? configuredInteger("VOBIZ_AI_RETRY_ATTEMPTS", 1, 1, 2)) || 1)));
    const answerUrl = new URL(process.env.VOBIZ_ANSWER_URL.trim());
    answerUrl.searchParams.set("agentId", agent.id);
    answerUrl.searchParams.set("conversationId", conversationId);
    answerUrl.searchParams.set("direction", "outgoing");
    answerUrl.searchParams.set("recordingConsent", String(body.recordingConsent === true));
    answerUrl.searchParams.set("silenceTimeoutSeconds", String(silenceTimeoutSeconds));
    answerUrl.searchParams.set("aiRetryAttempts", String(aiRetryAttempts));
    const statusUrl = new URL(process.env.VOBIZ_STATUS_CALLBACK_URL.trim());
    statusUrl.searchParams.set("conversationId", conversationId);
    const id = encodeURIComponent(process.env.VOBIZ_AUTH_ID!.trim());
    // Exactly one provider start request; call retries are intentionally not supported.
    const configuredTimeout = Number(process.env.VOBIZ_CALL_CREATE_TIMEOUT_MS ?? 20000);
    const createTimeoutMs = Math.max(5000, Math.min(30000, Number.isFinite(configuredTimeout) ? configuredTimeout : 20000));
    const result = await vobizRequest(`/Account/${id}/Call/`, { method: "POST", body: JSON.stringify({
      from: process.env.VOBIZ_FROM_NUMBER.trim(), to: destination,
      answer_url: answerUrl.toString(), answer_method: "POST",
      hangup_url: statusUrl.toString(), hangup_method: "POST",
      time_limit: durationSeconds,
    }) }, { timeoutMs: createTimeoutMs });
    providerAccepted = true;
    const callId = String(result.request_uuid ?? result.call_uuid ?? result.CallUUID ?? "");
    if (!callId) throw new Error("Vobiz accepted the request without a call ID. Check provider call records before trying again.");
    const { error: eventError } = await client.from("call_events").insert({
      call_history_id: callHistoryId, event_type: "vobiz.call_started",
      payload: { CallUUID: callId, conversationId, agentId: agent.id, direction: "outgoing", recordingConsent: body.recordingConsent === true, consentConfirmed: true, durationSeconds, silenceTimeoutSeconds, aiRetryAttempts, callStartRetries: 0 },
    });
    if (eventError) {
      await client.from("call_history").update({ outcome: "provider_unconfirmed" }).eq("id", callHistoryId);
      return NextResponse.json({ call: result, conversationId, callHistoryId, trackingWarning: "Vobiz accepted the call, but CRM could not save its tracking event. Do not start another call; check Call History." }, { status: 202 });
    }
    return NextResponse.json({ call: result, conversationId, callHistoryId, durationSeconds, silenceTimeoutSeconds, aiRetryAttempts });
  } catch (error) {
    const unconfirmed = providerAccepted || error instanceof VobizTransportError
      || (error instanceof VobizHttpError && (error.status >= 500 || error.status === 408 || error.status === 429));
    if (callHistoryId) {
      await client.from("call_history").update(unconfirmed
        ? { outcome: "provider_unconfirmed" }
        : { outcome: "failed", ended_at: new Date().toISOString() }).eq("id", callHistoryId);
      if (unconfirmed) await client.from("call_events").insert({
        call_history_id: callHistoryId, event_type: "vobiz.call_start_unconfirmed",
        payload: { conversationId, reason: error instanceof VobizTransportError ? error.kind : error instanceof VobizHttpError ? `http_${error.status}` : "missing_call_id", at: new Date().toISOString() },
      });
    }
    if (conversationId && !unconfirmed) await client.from("conversations").update({ status: "closed" }).eq("id", conversationId);
    if (unconfirmed) return NextResponse.json({
      error: "Vobiz did not confirm whether the call started. Check Vobiz and CRM Call History before another attempt.",
      uncertain: true, callHistoryId, conversationId,
    }, { status: 504 });
    return NextResponse.json({ error: error instanceof Error ? error.message : "Vobiz could not start the call." }, { status: 502 });
  } finally {
    localDialInProgress = false;
  }
}

export async function DELETE(request: Request) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const callId = new URL(request.url).searchParams.get("callId");
  if (!callId || !/^[\w-]{8,100}$/.test(callId)) return NextResponse.json({ error: "A valid Vobiz call ID is required." }, { status: 400 });
  try {
    const id = encodeURIComponent(process.env.VOBIZ_AUTH_ID!.trim());
    await vobizRequest(`/Account/${id}/Call/${encodeURIComponent(callId)}/`, { method: "DELETE" });
    return NextResponse.json({ ended: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Vobiz could not end the call." }, { status: 502 });
  }
}
