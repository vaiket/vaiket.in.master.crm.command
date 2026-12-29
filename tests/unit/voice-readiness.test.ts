import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "../../lib/ai/provider-error";
import { voiceFailure, voiceStageEvent } from "../../lib/ai/voice-diagnostics";
import { estimateVoiceAdmissionUsd, voiceAiReadiness } from "../../lib/ai/voice-readiness";

const policy = { enabled: true, organization_monthly_usd: 10, actor_monthly_usd: 2,
  organization_daily_requests: 100, actor_daily_requests: 20,
  organization_concurrency: 2, actor_concurrency: 2 };
type Usage = { actor_id: string; created_at: string; expires_at: string; state: string; reserved_usd: number; actual_usd: number; track_only?: boolean };
function admin(result: { data: typeof policy | null; error?: { code: string } | null }, usage: Usage[] = []) {
  const fake = { from: (table: string) => {
    if (table === "ai_budget_policy") return { select: () => ({ eq: () => ({ maybeSingle: async () => result }) }) };
    return { select: () => ({ gte: () => ({ eq: () => ({ limit: async () => ({
      data: usage.filter(row => !row.track_only), count: usage.filter(row => !row.track_only).length, error: null,
    }) }) }) }) };
  } };
  return fake as unknown as Parameters<typeof voiceAiReadiness>[0];
}

test("voice preflight fails closed on configuration and budget policy", async () => {
  const saved = Object.fromEntries(["AI_SPENDING_ENABLED", "AI_SPENDING_KILL_SWITCH", "GROQ_API_KEY", "SARVAM_API_KEY"]
    .map(name => [name, process.env[name]]));
  try {
    process.env.AI_SPENDING_ENABLED = "false";
    assert.equal((await voiceAiReadiness(admin({ data: policy }), "actor" )).code, "ai_spending_disabled");
    process.env.AI_SPENDING_ENABLED = "true";
    process.env.AI_SPENDING_KILL_SWITCH = "false";
    delete process.env.GROQ_API_KEY;
    assert.equal((await voiceAiReadiness(admin({ data: policy }), "actor")).code, "voice_provider_unconfigured");
    process.env.GROQ_API_KEY = "fixture";
    process.env.SARVAM_API_KEY = "fixture";
    assert.equal((await voiceAiReadiness(admin({ data: null, error: { code: "PGRST116" } }), "actor")).code, "ai_budget_unavailable");
    assert.equal((await voiceAiReadiness(admin({ data: { ...policy, enabled: false } }), "actor")).code, "ai_budget_disabled");
    assert.equal((await voiceAiReadiness(admin({ data: { ...policy, actor_monthly_usd: 0 } }), "actor")).code, "ai_budget_zero_limit");
    assert.equal((await voiceAiReadiness(admin({ data: { ...policy, actor_monthly_usd: 0, actor_daily_requests: 0, actor_concurrency: 0 } }), "actor", { trackOnly: true })).ready, true);
    assert.equal((await voiceAiReadiness(admin({ data: { ...policy, actor_concurrency: 1 } }), "actor")).code, "ai_budget_stream_concurrency");
    assert.equal((await voiceAiReadiness(admin({ data: policy }), "actor")).ready, true);
    const oneTurnEstimate = estimateVoiceAdmissionUsd({ greetingCharacters: 250 });
    assert.equal((await voiceAiReadiness(admin({ data: { ...policy, actor_monthly_usd: oneTurnEstimate / 2 } }), "actor", { greetingCharacters: 250 })).code, "ai_budget_exhausted");
    const active = { actor_id: "actor", created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString(),
      state: "active", reserved_usd: 0.1, actual_usd: 0 };
    assert.equal((await voiceAiReadiness(admin({ data: policy }, [active]), "actor")).code, "ai_budget_concurrency");
    assert.equal((await voiceAiReadiness(admin({ data: policy }, [{ ...active, state: "settled", actual_usd: 1.99 }]), "actor")).code, "ai_budget_exhausted");
    assert.equal((await voiceAiReadiness(admin({ data: policy }, [{ ...active, track_only: true, state: "settled", actual_usd: 100 }]), "actor")).ready, true);
    process.env.AI_SPENDING_KILL_SWITCH = "true";
    assert.equal((await voiceAiReadiness(admin({ data: policy }), "actor")).code, "ai_spending_disabled");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("voice admission estimate reflects one initial turn rather than an entire maximum-size call", () => {
  const estimate = estimateVoiceAdmissionUsd({ greetingCharacters: 250, retryAttempts: 1 });
  assert.ok(estimate > 0 && estimate < 0.05, `expected one-turn estimate below $0.05, received $${estimate}`);
  assert.ok(estimateVoiceAdmissionUsd({ greetingCharacters: 250, retryAttempts: 2 }) > estimate);
});

test("diagnostics include only safe stage, provider, and code", () => {
  assert.deepEqual(voiceFailure(new ProviderError("sarvam", "ai_spending_disabled", "fixture"), "greeting_tts"),
    { stage: "budget", provider: "sarvam", code: "ai_spending_disabled" });
  assert.deepEqual(voiceFailure(new ProviderError("groq", "llm_timeout", "fixture"), "llm_tts"),
    { stage: "llm", provider: "groq", code: "llm_timeout" });
  assert.deepEqual(voiceFailure(new ProviderError("groq", "secret@example.com", "fixture"), "stt"),
    { stage: "stt", provider: "groq", code: "provider_failure" });
});

test("voice stage diagnostics retain correlation and counts without caller content", () => {
  const event = voiceStageEvent("12345678-1234-1234-1234-123456789abc", "stt_response", "completed", 42.3,
    { wavBytes: 3200, transcriptCharacters: 19, event: 999, "caller@example.com": 1 });
  assert.equal(event.turnId, "12345678-1234-1234-1234-123456789abc");
  assert.equal(event.event, "vobiz_voice_stage");
  assert.equal((event as Record<string, unknown>).wavBytes, 3200);
  assert.equal(event.elapsedMs, 42);
  assert.ok(!JSON.stringify(event).includes("caller@example.com"));
});
