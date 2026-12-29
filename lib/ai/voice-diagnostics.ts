import { ProviderError } from "./provider-error";

export type VoiceFailure = { stage: string; provider: string; code: string };
const safeToken = (value: string, fallback: string) => /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value) ? value : fallback;

export function voiceStageEvent(turnId: string, stage: string, outcome: "started" | "completed" | "failed", elapsedMs: number, metrics: Record<string, number> = {}) {
  const reserved = new Set(["level", "event", "turnId", "stage", "outcome", "elapsedMs"]);
  const numbers = Object.fromEntries(Object.entries(metrics)
    .filter(([key, value]) => !reserved.has(key) && safeToken(key, "") && Number.isFinite(value) && value >= 0)
    .map(([key, value]) => [key, Math.round(value)]));
  return { level: outcome === "failed" ? "error" : "info", event: "vobiz_voice_stage",
    turnId: /^[0-9a-f-]{36}$/i.test(turnId) ? turnId : "unknown",
    stage: safeToken(stage, "pipeline"), outcome,
    elapsedMs: Math.max(0, Math.round(Number.isFinite(elapsedMs) ? elapsedMs : 0)), ...numbers };
}

export function voiceFailure(error: unknown, stage: string): VoiceFailure {
  if (error instanceof ProviderError) {
    const code = safeToken(error.code, "provider_failure");
    return { stage: code.startsWith("ai_budget_") || code === "ai_spending_disabled" ? "budget" :
      stage === "llm_tts" ? (error.provider === "groq" ? "llm" : "tts") : stage,
      provider: safeToken(error.provider, "unknown"), code };
  }
  return { stage: safeToken(stage, "pipeline"), provider: "crm", code: "pipeline_error" };
}
