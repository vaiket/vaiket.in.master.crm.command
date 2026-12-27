import { NextResponse } from "next/server";
import { ProviderError, recordUsage } from "../../../../lib/ai/providers";
import { getTtsProvider } from "../../../../lib/ai/tts";
import { createClient } from "../../../../lib/supabase/server";

export async function POST(request: Request) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const body = await request.json().catch(() => null) as { text?: string; languageCode?: string; speaker?: string; model?: "bulbul:v4-flash" | "bulbul:v3"; pace?: number } | null;
  if (!body?.text?.trim()) return NextResponse.json({ error: "Text is required." }, { status: 400 });
  const started = Date.now();
  try { return NextResponse.json(await getTtsProvider().synthesize({ text: body.text.trim(), languageCode: typeof body.languageCode === "string" ? body.languageCode : undefined, speaker: typeof body.speaker === "string" ? body.speaker : undefined, model: body.model, pace: body.pace })); }
  catch (error) {
    const failure = error instanceof ProviderError ? error : new ProviderError("sarvam", "unknown_error", "Sarvam TTS synthesis failed.");
    await recordUsage({ provider: "sarvam", operation: "text_to_speech", units: body.text.length, unitType: "characters", latencyMs: Date.now() - started, status: "error", errorCode: failure.code });
    return NextResponse.json({ error: failure.message, provider: failure.provider, code: failure.code, upstreamStatus: failure.details.upstreamStatus }, { status: failure.status });
  }
}
