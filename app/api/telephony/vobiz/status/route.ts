import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";
import { createAdminClient } from "../../../../../lib/supabase/admin";
import { voiceAiReadiness } from "../../../../../lib/ai/voice-readiness";
import { probeVobizAnswerEndpoint, vobizCredentials, vobizRequest } from "../../../../../lib/telephony/vobiz";

export const dynamic = "force-dynamic";

export async function GET() {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Authorization service unavailable." }, { status: 503 });

  const configured = Boolean(vobizCredentials());
  const publicWebhook = process.env.VOBIZ_ANSWER_URL?.trim()
    ? probeVobizAnswerEndpoint(process.env.VOBIZ_ANSWER_URL.trim())
    : Promise.resolve({ ready: false, reason: "VOBIZ_ANSWER_URL is not configured." });
  const activeCallQuery = admin.from("call_history").select("id", { count: "exact", head: true })
    .is("ended_at", null).in("outcome", ["initiated", "ringing", "answered", "in-progress", "provider_unconfirmed"]);
  let balance: { currency: string; availableBalance: number; status: string } | null = null;
  let numbers: Array<Record<string, unknown>> = [];
  let accountReachable = false;
  let accountError: string | null = null;
  if (configured) {
    const id = encodeURIComponent(process.env.VOBIZ_AUTH_ID!.trim());
    const results = await Promise.allSettled([
      vobizRequest(`/Account/${id}/balance/INR`),
      vobizRequest(`/Account/${id}/numbers?limit=100&offset=0`),
    ]);
    accountReachable = results.some((result) => result.status === "fulfilled");
    if (results[0].status === "fulfilled") {
      const value = results[0].value;
      balance = { currency: String(value.currency ?? "INR"), availableBalance: Number(value.available_balance ?? value.balance ?? 0), status: String(value.status ?? "unknown") };
    }
    else accountError = results[0].reason instanceof Error ? results[0].reason.message : "Balance check failed.";
    if (results[1].status === "fulfilled") {
      const value = results[1].value.items ?? results[1].value.numbers;
      if (Array.isArray(value)) numbers = value as Array<Record<string, unknown>>;
    } else if (!accountError) accountError = results[1].reason instanceof Error ? results[1].reason.message : "Number check failed.";
  }
  const callerId = process.env.VOBIZ_FROM_NUMBER?.trim() ?? "";
  const assignedNumbers = numbers.map((number) => String(number.e164 ?? number.number ?? number.phone_number ?? ""));
  const callerIdAssigned = Boolean(callerId && assignedNumbers.includes(callerId));
  const caller = numbers.find((number) => String(number.e164 ?? number.number ?? number.phone_number ?? "") === callerId);
  const outboundEligible = Boolean(caller && caller.status === "active" && caller.voice_enabled === true && (balance?.availableBalance ?? 0) > 0);
  const outboundConfigured = Boolean(process.env.VOBIZ_ANSWER_URL?.trim());
  const statusConfigured = Boolean(process.env.VOBIZ_STATUS_CALLBACK_URL?.trim());
  const mediaConfigured = Boolean(process.env.VOBIZ_MEDIA_WS_URL?.trim());
  const dialingEnabled = process.env.TELEPHONY_DIALING_ENABLED === "true";
  const [webhook, activeCalls, ai, testException] = await Promise.all([
    publicWebhook, activeCallQuery, voiceAiReadiness(admin, staff.userId),
    admin.rpc("crm_ai_is_track_only_number", { p_phone: "+917992458570" }),
  ]);
  const testNumberVerified = !testException.error && testException.data === true;
  const testAi = testNumberVerified ? await voiceAiReadiness(admin, staff.userId, { trackOnly: true }) : null;
  // A failed count must remain unknown; treating it as zero would show a false free call slot.
  const activeCallCount = activeCalls.error ? null : activeCalls.count;
  const inboundEligible = callerIdAssigned && numbers.some((number) => {
    const e164 = String(number.e164 ?? number.number ?? number.phone_number ?? "");
    return e164 === callerId && number.status === "active" && (number.application_id || number.trunk_group_id);
  });
  const commonReasons = [
    !configured && "Vobiz credentials are not configured.",
    configured && !accountReachable && "Vobiz account could not be reached from this server.",
    configured && !callerIdAssigned && "Configured caller ID was not found in the Vobiz account numbers.",
    configured && callerIdAssigned && !outboundEligible && "Caller ID is not active for voice or the Vobiz wallet has no available balance.",
    !outboundConfigured && "VOBIZ_ANSWER_URL is not configured.",
    !statusConfigured && "VOBIZ_STATUS_CALLBACK_URL is not configured.",
    !mediaConfigured && "VOBIZ_MEDIA_WS_URL is not configured.",
    !webhook.ready && webhook.reason,
    activeCalls.error && "CRM could not verify whether a call is already active.",
    activeCallCount !== null && activeCallCount > 0 && "An active or unconfirmed call attempt must be resolved before starting another.",
    !dialingEnabled && "Manual calls are disabled by TELEPHONY_DIALING_ENABLED.",
  ].filter(Boolean);
  const reasons = [...commonReasons, !ai.ready && ai.reason].filter(Boolean);
  const testNumberReasons = [...commonReasons,
    !testNumberVerified && "Test-number policy could not be verified or is unavailable.",
    testNumberVerified && !testAi?.ready && testAi?.reason].filter(Boolean);
  const commonReady = configured && accountReachable && outboundEligible && outboundConfigured
    && statusConfigured && mediaConfigured && webhook.ready && activeCallCount === 0 && dialingEnabled;
  return NextResponse.json({ provider: "vobiz", configured, accountReachable, balance, numberCount: numbers.length, callerIdAssigned, outboundEligible, callerId, inboundEligible, outboundConfigured, statusConfigured, mediaConfigured, publicWebhookReady: webhook.ready, activeCallCount, dialingEnabled, aiReady: ai.ready, aiReadinessCode: ai.code, canStartCall: commonReady && ai.ready, testNumberCanStartCall: commonReady && testNumberVerified && testAi?.ready === true, testNumberReasons, testNumberMessage: testNumberReasons.length ? testNumberReasons.join(" ") : "Ready for a manual test call.", accountError, reasons, message: reasons.length ? reasons.join(" ") : "Ready for a manual call." });
}
