import type { createAdminClient } from "../supabase/admin";
import { groqLlmCostUsd, groqSttCostUsd, sarvamCostUsd } from "./budget";

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;
export type VoiceAiReadiness = { ready: boolean; code: string; reason: string };

/** Read only admission preflight. The budget reservation RPC remains authoritative per turn. */
export function estimateVoiceAdmissionUsd(input: { greetingCharacters?: number; retryAttempts?: number }) {
  const sttModel = process.env.VOBIZ_GROQ_STT_MODEL?.trim() || "whisper-large-v3";
  const ttsModel = process.env.SARVAM_TTS_MODEL === "bulbul:v3" ? "bulbul:v3" : "bulbul:v4-flash";
  const retryAttempts = Math.max(1, Math.min(2, Math.floor(input.retryAttempts ?? 1) || 1));
  const greetingCharacters = Math.max(0, Math.min(2500, Math.floor(input.greetingCharacters ?? 250)));
  const expectedReplyCharacters = 500;
  const firstUtteranceSeconds = 30;
  const promptTokens = 12_000;
  const providerHeadroom = 1.5;
  return groqSttCostUsd(firstUtteranceSeconds, sttModel) * providerHeadroom
    + groqLlmCostUsd(promptTokens, 300) * providerHeadroom * retryAttempts
    + (sarvamCostUsd(greetingCharacters, ttsModel) + sarvamCostUsd(expectedReplyCharacters, ttsModel)) * providerHeadroom;
}

export async function voiceAiReadiness(admin: Admin, actorId: string, options: { greetingCharacters?: number; retryAttempts?: number; trackOnly?: boolean } = {}): Promise<VoiceAiReadiness> {
  if (process.env.AI_SPENDING_ENABLED !== "true" || process.env.AI_SPENDING_KILL_SWITCH === "true")
    return { ready: false, code: "ai_spending_disabled", reason: "AI spending is disabled by server policy." };
  if (!process.env.GROQ_API_KEY?.trim() || !process.env.SARVAM_API_KEY?.trim())
    return { ready: false, code: "voice_provider_unconfigured", reason: "Groq or Sarvam is not configured." };
  const { data, error } = await admin.from("ai_budget_policy")
    .select("enabled,organization_monthly_usd,actor_monthly_usd,organization_daily_requests,actor_daily_requests,organization_concurrency,actor_concurrency")
    .eq("id", true).maybeSingle();
  if (error || !data) return { ready: false, code: "ai_budget_unavailable", reason: "AI budget policy could not be verified." };
  if (!data.enabled) return { ready: false, code: "ai_budget_disabled", reason: "AI budget policy is disabled." };
  if (options.trackOnly) return { ready: true, code: "ready", reason: "AI providers and the dedicated manual test-number policy are ready." };
  if (Number(data.organization_monthly_usd) <= 0 || Number(data.actor_monthly_usd) <= 0
    || data.organization_daily_requests <= 0 || data.actor_daily_requests <= 0)
    return { ready: false, code: "ai_budget_zero_limit", reason: "AI budget policy has a zero spending or request limit." };
  // Each streamed reply holds Sarvam TTS and Groq LLM reservations at the same time.
  if (data.organization_concurrency < 2 || data.actor_concurrency < 2)
    return { ready: false, code: "ai_budget_stream_concurrency", reason: "AI budget policy must allow two simultaneous provider reservations for one streamed call." };
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const reservations = await admin.from("ai_budget_reservations")
    .select("actor_id,created_at,expires_at,state,reserved_usd,actual_usd,track_only", { count: "exact" })
    .gte("created_at", monthStart).eq("track_only", false).limit(1001);
  if (reservations.error || !reservations.data || reservations.count === null || reservations.count > 1000)
    return { ready: false, code: "ai_budget_unavailable", reason: "Current AI budget usage could not be verified." };
  let orgSpend = 0; let actorSpend = 0; let orgDaily = 0; let actorDaily = 0; let orgActive = 0; let actorActive = 0;
  for (const row of reservations.data) {
    if (row.track_only) continue;
    const isActor = row.actor_id === actorId;
    const spend = Number(row.state === "active" ? row.reserved_usd : row.actual_usd);
    if (!Number.isFinite(spend) || spend < 0) return { ready: false, code: "ai_budget_unavailable", reason: "Current AI budget usage could not be verified." };
    orgSpend += spend;
    if (isActor) actorSpend += spend;
    if (row.created_at >= dayStart) { orgDaily++; if (isActor) actorDaily++; }
    if (row.state === "active" && row.expires_at > now.toISOString()) { orgActive++; if (isActor) actorActive++; }
  }
  const estimate = estimateVoiceAdmissionUsd(options);
  if (!Number.isFinite(estimate) || estimate <= 0 || orgSpend + estimate > Number(data.organization_monthly_usd)
    || actorSpend + estimate > Number(data.actor_monthly_usd))
    return { ready: false, code: "ai_budget_exhausted", reason: "AI spending budget is insufficient for a voice call." };
  if (orgDaily + 4 > data.organization_daily_requests || actorDaily + 4 > data.actor_daily_requests)
    return { ready: false, code: "ai_budget_request_limit", reason: "AI daily request budget is insufficient for a voice call." };
  if (orgActive + 2 > data.organization_concurrency || actorActive + 2 > data.actor_concurrency)
    return { ready: false, code: "ai_budget_concurrency", reason: "AI provider reservation capacity is unavailable." };
  return { ready: true, code: "ready", reason: "AI providers and budget policy are configured." };
}
