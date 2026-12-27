import { readJsonBody } from "@/lib/server/request-body";
import { ProviderError, recordUsage } from "../../../../lib/ai/providers";
import { getTtsProvider } from "../../../../lib/ai/tts";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";
import { rateLimit } from "../../../../lib/server/rate-limit";
import { withAiBudgetActor } from "../../../../lib/ai/budget";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  return withAiBudgetActor(staff.userId, async () => {
  const limited = rateLimit(`ai:synthesize:${staff.userId}`, 30);
  if (limited) return limited;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as { text?: string; languageCode?: string; speaker?: string; sampleRate?: number; model?: "bulbul:v4-flash" | "bulbul:v3"; pace?: number } | null;
  if (!body?.text?.trim()) return Response.json({ error: "Text is required." }, { status: 400 });
  if (body.text.length > 3000) return Response.json({ error: "Text exceeds 3000 characters." }, { status: 413 });
  const started = Date.now();
  try {
    const result = await getTtsProvider().stream({ text: body.text.trim(), languageCode: body.languageCode, speaker: body.speaker, sampleRate: body.sampleRate, model: body.model, pace: body.pace });
    const stream = new TransformStream<Uint8Array, Uint8Array>({
      async flush() { await recordUsage({ provider: "sarvam", operation: "text_to_speech_stream", units: result.characters, unitType: "characters", latencyMs: Date.now() - started, status: "success" }); },
    });
    result.body.pipeTo(stream.writable).catch(() => undefined);
    return new Response(stream.readable, { headers: { "Content-Type": result.contentType, "Cache-Control": "no-store", "X-Provider": "sarvam", "X-Provider-Latency-Ms": String(result.latencyMs), "X-TTS-Characters": String(result.characters), "X-TTS-Sample-Rate": String(result.sampleRate), "X-TTS-Request-Id": result.requestId || "" } });
  } catch (error) {
    const failure = error instanceof ProviderError ? error : new ProviderError("sarvam", "unknown_error", "Sarvam streaming TTS failed.");
    await recordUsage({ provider: "sarvam", operation: "text_to_speech_stream", units: body.text.length, unitType: "characters", latencyMs: Date.now() - started, status: "error", errorCode: failure.code });
    return Response.json({ error: "Speech synthesis failed.", provider: failure.provider, code: /^[a-z0-9_]{1,60}$/i.test(failure.code) ? failure.code : "provider_error", upstreamStatus: failure.details.upstreamStatus, retryAfterMs: failure.details.retryAfterMs, attempts: failure.details.attempts }, { status: failure.status, headers: failure.details.retryAfterMs ? { "Retry-After": String(Math.ceil(failure.details.retryAfterMs / 1000)) } : undefined });
  }
  });
}
