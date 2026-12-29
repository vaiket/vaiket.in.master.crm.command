import { AsyncLocalStorage } from "node:async_hooks";
import { createAdminClient } from "../supabase/admin";
import { ProviderError } from "./provider-error";

type CallBudgetContext = { conversationId: string; agentId: string; callId: string };
type BudgetContext = { userId: string | null; call?: CallBudgetContext };
const actor = new AsyncLocalStorage<BudgetContext>();
export function withAiBudgetActor<T>(userId: string | null, callback: () => Promise<T>, call?: CallBudgetContext): Promise<T> {
  return actor.run({ userId, call }, callback);
}

export type AiReservation = { id: string; estimateUsd: number };
export async function reserveAiBudget(provider: "groq" | "openai" | "google-chirp" | "sarvam", operation: string, estimateUsd: number): Promise<AiReservation> {
  if (process.env.AI_SPENDING_ENABLED !== "true" || process.env.AI_SPENDING_KILL_SWITCH === "true")
    throw new ProviderError(provider, "ai_spending_disabled", "AI spending is disabled by server policy.", 403);
  const admin = createAdminClient();
  if (!admin) throw new ProviderError(provider, "ai_budget_unavailable", "AI budget service is unavailable.", 503);
  const amount = Math.max(0.000001, Math.min(100, Number.isFinite(estimateUsd) ? estimateUsd : 100));
  const context = actor.getStore();
  const { data, error } = context?.call && context.userId
    ? await admin.rpc("crm_reserve_ai_budget_for_call", {
      p_actor_id: context.userId, p_conversation_id: context.call.conversationId,
      p_agent_id: context.call.agentId, p_call_id: context.call.callId,
      p_provider: provider, p_operation: operation, p_estimate_usd: amount, p_ttl_seconds: 180,
    })
    : await admin.rpc("crm_reserve_ai_budget", {
      p_actor_id: context?.userId ?? null, p_provider: provider, p_operation: operation,
      p_estimate_usd: amount, p_ttl_seconds: 180,
    });
  if (error?.code === "P0001") console.error(JSON.stringify({ level: "warn", event: "ai_budget_denied", provider }));
  if (error || typeof data !== "string") throw new ProviderError(provider,
    error?.code === "P0001" ? "ai_budget_exhausted" : "ai_budget_unavailable",
    "AI budget reservation was denied.", error?.code === "P0001" ? 429 : 503);
  return { id: data, estimateUsd: amount };
}

export async function settleAiBudget(reservation: AiReservation, actualUsd: number, succeeded: boolean) {
  try {
    const admin = createAdminClient();
    if (!admin) { console.error("AI budget settlement unavailable."); return; }
    const chargedUsd = succeeded && Number.isFinite(actualUsd) ? Math.max(0, actualUsd) : reservation.estimateUsd;
    if (chargedUsd > reservation.estimateUsd) console.error("AI provider cost exceeded its reservation; review the budget estimate.");
    const { error } = await admin.rpc("crm_settle_ai_budget", {
      p_id: reservation.id, p_actual_usd: chargedUsd,
      p_succeeded: succeeded,
    });
    if (error) console.error("AI budget settlement failed; reservation remains conservatively held.");
  } catch { console.error("AI budget settlement could not reach the database; reservation remains conservatively held."); }
}

export function sarvamCostUsd(characters: number, model?: string) {
  const defaultRate = model === "bulbul:v3" ? 3 : 2;
  const inrPerThousand = Number(process.env.SARVAM_TTS_INR_PER_1000_CHARS ?? defaultRate);
  const usdPerInr = Number(process.env.AI_USD_PER_INR ?? 0.014);
  return Math.max(0.000001, characters * Math.max(defaultRate, Number.isFinite(inrPerThousand) ? inrPerThousand : defaultRate) / 1000 * (Number.isFinite(usdPerInr) ? usdPerInr : 0.014));
}

export function groqSttCostUsd(seconds: number, model?: string) {
  const defaultRate = model?.includes("turbo") ? 0.04 : 0.111;
  const configuredRate = Number(process.env.GROQ_STT_COST_USD_PER_HOUR ??
    (model?.includes("turbo") ? process.env.GROQ_STT_TURBO_USD_PER_HOUR ?? defaultRate : process.env.GROQ_STT_LARGE_USD_PER_HOUR ?? defaultRate));
  const rate = Number.isFinite(configuredRate) && configuredRate >= 0 ? configuredRate : defaultRate;
  return Math.max(0.000001, Math.max(0, seconds) * rate / 3600);
}

export function groqLlmCostUsd(inputTokens: number, outputTokens: number) {
  const inputRate = Number(process.env.GROQ_GPT_OSS_20B_INPUT_USD_PER_MILLION ?? 0.17);
  const outputRate = Number(process.env.GROQ_GPT_OSS_20B_OUTPUT_USD_PER_MILLION ?? 0.36);
  return Math.max(0.000001, (Math.max(0, inputTokens) * (Number.isFinite(inputRate) ? inputRate : 0.17)
    + Math.max(0, outputTokens) * (Number.isFinite(outputRate) ? outputRate : 0.36)) / 1_000_000);
}

export function groqLlmInputTokenEstimate(messages: Array<{ content: string }>) {
  // Roughly three characters per token is conservative for mixed Hindi/English text.
  return Math.max(1, Math.ceil(messages.reduce((sum, message) => sum + message.content.length, 0) / 3));
}
