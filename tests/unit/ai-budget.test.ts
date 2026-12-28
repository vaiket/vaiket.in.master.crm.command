import assert from "node:assert/strict";
import test from "node:test";
import { reserveAiBudget, withAiBudgetActor } from "../../lib/ai/budget";
import { ProviderError } from "../../lib/ai/provider-error";

test("AI provider spending is closed when disabled or the kill switch is active", async () => {
  const enabled = process.env.AI_SPENDING_ENABLED;
  const switchValue = process.env.AI_SPENDING_KILL_SWITCH;
  try {
    process.env.AI_SPENDING_ENABLED = "false";
    process.env.AI_SPENDING_KILL_SWITCH = "false";
    await assert.rejects(withAiBudgetActor(null, () => reserveAiBudget("groq", "fixture", 0.01)),
      error => error instanceof ProviderError && error.code === "ai_spending_disabled");
    process.env.AI_SPENDING_ENABLED = "true";
    process.env.AI_SPENDING_KILL_SWITCH = "true";
    await assert.rejects(withAiBudgetActor(null, () => reserveAiBudget("groq", "fixture", 0.01)),
      error => error instanceof ProviderError && error.code === "ai_spending_disabled");
  } finally {
    if (enabled === undefined) delete process.env.AI_SPENDING_ENABLED; else process.env.AI_SPENDING_ENABLED = enabled;
    if (switchValue === undefined) delete process.env.AI_SPENDING_KILL_SWITCH; else process.env.AI_SPENDING_KILL_SWITCH = switchValue;
  }
});

test("verified call context routes STT, LLM and TTS reservations through call-scoped policy", async () => {
  const names = ["AI_SPENDING_ENABLED", "AI_SPENDING_KILL_SWITCH", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const fetchBefore = globalThis.fetch;
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  try {
    process.env.AI_SPENDING_ENABLED = "true";
    process.env.AI_SPENDING_KILL_SWITCH = "false";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test-budget.supabase.invalid";
    process.env.SUPABASE_SECRET_KEY = "synthetic-service-key";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return new Response(JSON.stringify("synthetic-reservation"), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const call = { conversationId: "conversation-fixture", agentId: "agent-fixture", callId: "provider-call-fixture" };
    await withAiBudgetActor("actor-fixture", async () => {
      await reserveAiBudget("groq", "speech_to_text", 0.5);
      await reserveAiBudget("groq", "conversation_response", 0.1);
      await reserveAiBudget("sarvam", "text_to_speech_stream", 0.01);
    }, call);
    assert.equal(calls.length, 3);
    for (const item of calls) {
      assert.match(item.url, /\/rpc\/crm_reserve_ai_budget_for_call$/);
      assert.equal(item.body.p_actor_id, "actor-fixture");
      assert.equal(item.body.p_conversation_id, call.conversationId);
      assert.equal(item.body.p_agent_id, call.agentId);
      assert.equal(item.body.p_call_id, call.callId);
    }
    await withAiBudgetActor("actor-fixture", () => reserveAiBudget("groq", "conversation_response", 0.1));
    assert.match(calls[3].url, /\/rpc\/crm_reserve_ai_budget$/);
  } finally {
    globalThis.fetch = fetchBefore;
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
