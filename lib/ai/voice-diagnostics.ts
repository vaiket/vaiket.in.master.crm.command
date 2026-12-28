import { ProviderError } from "./provider-error";

export type VoiceFailure = { stage: string; provider: string; code: string };
const safeToken = (value: string, fallback: string) => /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value) ? value : fallback;

export function voiceFailure(error: unknown, stage: string): VoiceFailure {
  if (error instanceof ProviderError) {
    const code = safeToken(error.code, "provider_failure");
    return { stage: code.startsWith("ai_budget_") || code === "ai_spending_disabled" ? "budget" :
      stage === "llm_tts" ? (error.provider === "groq" ? "llm" : "tts") : stage,
      provider: safeToken(error.provider, "unknown"), code };
  }
  return { stage: safeToken(stage, "pipeline"), provider: "crm", code: "pipeline_error" };
}
