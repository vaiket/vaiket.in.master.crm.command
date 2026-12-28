import type { createAdminClient } from "../supabase/admin";
import { VobizHttpError, vobizCredentials, vobizRequest } from "./vobiz";

export type VobizCallCandidate = { id: string; provider_call_id: string | null; started_at: string };
export type CompletedVobizCdr = { callId: string; occurredAt: string; duration: number; billDuration: number; outcome: string };

/** A CDR is evidence of a finished call only when its identity and end time match the CRM row. */
export function completedVobizCdr(raw: Record<string, unknown>, candidate: VobizCallCandidate, now = new Date()): CompletedVobizCdr | null {
  const data = raw.data;
  if (raw.success !== true || !data || typeof data !== "object" || Array.isArray(data)) return null;
  const cdr = data as Record<string, unknown>;
  if (!candidate.provider_call_id || cdr.uuid !== candidate.provider_call_id) return null;
  if (typeof cdr.end_time !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(cdr.end_time)) return null;
  const ended = Date.parse(cdr.end_time);
  const started = Date.parse(candidate.started_at);
  if (!Number.isFinite(ended) || !Number.isFinite(started) || ended < started - 60_000 || ended > now.getTime() + 60_000) return null;
  if ((typeof cdr.duration !== "number" && typeof cdr.duration !== "string")
    || (typeof cdr.billsec !== "number" && typeof cdr.billsec !== "string")) return null;
  const duration = Number(cdr.duration);
  const billDuration = Number(cdr.billsec);
  if (!Number.isSafeInteger(duration) || duration < 0 || duration > 86_400
    || !Number.isSafeInteger(billDuration) || billDuration < 0 || billDuration > 86_400) return null;
  const rawOutcome = cdr.call_status ?? cdr.status;
  // Vobiz CDRs can omit status while still providing a terminal end time and hangup cause.
  // Only an answered normal clearing has an unambiguous outcome in that shape.
  const outcome = typeof rawOutcome === "string"
    ? rawOutcome.trim().toLowerCase().replaceAll("_", "-")
    : rawOutcome == null && cdr.hangup_cause === "NORMAL_CLEARING" && billDuration > 0
      ? "completed" : "";
  if (!["completed", "failed", "busy", "no-answer", "canceled", "cancelled", "rejected"].includes(outcome)) return null;
  return { callId: candidate.provider_call_id, occurredAt: new Date(ended).toISOString(), duration, billDuration, outcome };
}

export async function reconcileVobizCdrs(
  candidates: VobizCallCandidate[],
  fetchCdr: (callId: string) => Promise<Record<string, unknown>>,
  record: (cdr: CompletedVobizCdr) => Promise<boolean>,
  now = new Date(),
) {
  const result = { checked: 0, recovered: 0, unresolved: 0, providerUnavailable: 0 };
  for (const candidate of candidates) {
    if (!candidate.provider_call_id) { result.unresolved++; continue; }
    result.checked++;
    let raw: Record<string, unknown>;
    try { raw = await fetchCdr(candidate.provider_call_id); }
    catch (error) {
      if (error instanceof VobizHttpError && error.status === 404) result.unresolved++;
      else result.providerUnavailable++;
      continue;
    }
    const cdr = completedVobizCdr(raw, candidate, now);
    if (!cdr) { result.unresolved++; continue; }
    if (await record(cdr)) result.recovered++;
    else result.unresolved++;
  }
  return result;
}

/** Replays locally recorded callbacks, then checks any still-active known provider calls. */
export async function reconcileActiveVobizCalls(admin: NonNullable<ReturnType<typeof createAdminClient>>) {
  const credentials = vobizCredentials();
  if (!credentials) throw new Error("Vobiz provider configuration unavailable.");
  const { data: local, error: localError } = await admin.rpc("crm_reconcile_vobiz_state");
  if (localError) throw new Error("Local call-state reconciliation failed.");
  const { data: active, error: activeError } = await admin.from("call_history")
    .select("id,provider_call_id,started_at")
    .is("ended_at", null).in("outcome", ["initiated", "ringing", "answered", "in-progress", "provider_unconfirmed"])
    .order("started_at", { ascending: true }).limit(20);
  if (activeError) throw new Error("Active call state could not be verified.");
  const provider = await reconcileVobizCdrs((active ?? []) as VobizCallCandidate[],
    (callId) => vobizRequest(`/Account/${encodeURIComponent(credentials.authId)}/cdr/${encodeURIComponent(callId)}`, { method: "GET" }),
    async (cdr) => {
      const { data: recorded, error: recordError } = await admin.rpc("crm_finalize_vobiz_cdr", {
        p_call_id: cdr.callId, p_ended_at: cdr.occurredAt,
        p_duration: cdr.duration, p_bill_duration: cdr.billDuration, p_outcome: cdr.outcome,
      });
      if (recordError) throw new Error("CDR reconciliation could not be recorded.");
      return Boolean((recorded as { closed?: boolean } | null)?.closed);
    });
  return { local, provider };
}
