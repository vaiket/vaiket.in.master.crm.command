import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { ProviderError, recordUsage } from "../../../../lib/ai/providers";
import { getTtsProvider } from "../../../../lib/ai/tts";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";
import { rateLimit } from "../../../../lib/server/rate-limit";
import { withAiBudgetActor } from "../../../../lib/ai/budget";

export async function POST(request: Request) {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  return withAiBudgetActor(staff.userId, async () => {
  const limited = rateLimit(`ai:synthesize:${staff.userId}`, 30);
  if (limited) return limited;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as { text?: string; languageCode?: string; speaker?: string; model?: "bulbul:v4-flash" | "bulbul:v3"; pace?: number } | null;
  if (!body?.text?.trim()) return NextResponse.json({ error: "Text is required." }, { status: 400 });
  if (body.text.length > 3000) return NextResponse.json({ error: "Text exceeds 3000 characters." }, { status: 413 });
  const started = Date.now();
  try { return NextResponse.json(await getTtsProvider().synthesize({ text: body.text.trim(), languageCode: typeof body.languageCode === "string" ? body.languageCode : undefined, speaker: typeof body.speaker === "string" ? body.speaker : undefined, model: body.model, pace: body.pace })); }
  catch (error) {
    const failure = error instanceof ProviderError ? error : new ProviderError("sarvam", "unknown_error", "Sarvam TTS synthesis failed.");
    await recordUsage({ provider: "sarvam", operation: "text_to_speech", units: body.text.length, unitType: "characters", latencyMs: Date.now() - started, status: "error", errorCode: failure.code });
    return NextResponse.json({ error: "Speech synthesis failed.", provider: failure.provider, code: /^[a-z0-9_]{1,60}$/i.test(failure.code) ? failure.code : "provider_error", upstreamStatus: failure.details.upstreamStatus }, { status: failure.status });
  }
  });
}
