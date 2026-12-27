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
