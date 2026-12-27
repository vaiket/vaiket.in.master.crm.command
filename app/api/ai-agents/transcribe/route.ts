import { NextResponse } from "next/server";
import { ProviderError, recordUsage, transcribeWithGroq } from "../../../../lib/ai/providers";
import { createClient } from "../../../../lib/supabase/server";

export async function POST(request: Request) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("audio");
  if (!(file instanceof File)) return NextResponse.json({ error: "An audio file is required." }, { status: 400 });
  const started = Date.now();
  try {
    return NextResponse.json(await transcribeWithGroq(file, typeof form?.get("language") === "string" ? form.get("language") as string : undefined));
  } catch (error) {
    const failure = error instanceof ProviderError ? error : new ProviderError("groq", "unknown_error", "Groq transcription failed.");
    await recordUsage({ provider: "groq", operation: "speech_to_text", units: 0, unitType: "audio_seconds", latencyMs: Date.now() - started, status: "error", errorCode: failure.code });
    return NextResponse.json({ error: failure.message, provider: failure.provider, code: failure.code, upstreamStatus: failure.details.upstreamStatus, retryAfterMs: failure.details.retryAfterMs, rateLimitHeaders: failure.details.rateLimitHeaders, attempts: failure.details.attempts }, { status: failure.status, headers: failure.details.retryAfterMs ? { "Retry-After": String(Math.ceil(failure.details.retryAfterMs / 1000)) } : undefined });
  }
}
