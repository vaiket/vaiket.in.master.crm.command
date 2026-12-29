import assert from "node:assert/strict";
import test from "node:test";
import { SarvamTtsProvider } from "../../lib/ai/tts";
import { ProviderError } from "../../lib/ai/provider-error";

test("Sarvam HTTP greeting rejects a codec mismatch before Vobiz playback", async () => {
  const names = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY", "AI_SPENDING_ENABLED", "AI_SPENDING_KILL_SWITCH", "SARVAM_API_KEY"];
  const saved = new Map(names.map(name => [name, process.env[name]]));
  const savedFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://sarvam-codec-test.supabase.invalid";
  process.env.SUPABASE_SECRET_KEY = "synthetic-service-key";
  process.env.AI_SPENDING_ENABLED = "true";
  process.env.AI_SPENDING_KILL_SWITCH = "false";
  process.env.SARVAM_API_KEY = "synthetic-provider-key";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("crm_reserve_ai_budget")) return new Response(JSON.stringify("synthetic-reservation"), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("crm_settle_ai_budget")) return new Response(null, { status: 204 });
    if (url.includes("integration_usage")) return new Response(null, { status: 201 });
    if (url.includes("api.sarvam.ai/text-to-speech/stream")) return new Response(Buffer.from("not mulaw"), { status: 200, headers: { "content-type": "audio/mpeg" } });
    throw new Error("Unexpected mocked network target.");
  }) as typeof fetch;
  try {
    await assert.rejects(new SarvamTtsProvider().stream({ text: "नमस्ते", model: "bulbul:v4-flash", codec: "mulaw", sampleRate: 8000, deferUsage: true }),
      (error: unknown) => error instanceof ProviderError && error.code === "unsupported_audio_codec");
  } finally {
    globalThis.fetch = savedFetch;
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});
