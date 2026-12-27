import { readFormBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { ProviderError, recordUsage, transcribeWithGroq } from "../../../../lib/ai/providers";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";
import { rateLimit } from "../../../../lib/server/rate-limit";
import { withAiBudgetActor } from "../../../../lib/ai/budget";

export async function POST(request: Request) {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  return withAiBudgetActor(staff.userId, async () => {
  const limited = rateLimit(`ai:transcribe:${staff.userId}`, 30);
  if (limited) return limited;
  const parsedForm = await readFormBody(request, 11_000_000);
  if (parsedForm.error) return parsedForm.error;
  const form = parsedForm.data;
  const file = form?.get("audio");
  if (!(file instanceof File)) return NextResponse.json({ error: "An audio file is required." }, { status: 400 });
  if (file.size > 10_000_000) return NextResponse.json({ error: "Audio file exceeds 10 MB." }, { status: 413 });
  const started = Date.now();
  try {
    return NextResponse.json(await transcribeWithGroq(file, typeof form?.get("language") === "string" ? form.get("language") as string : undefined));
  } catch (error) {
    const failure = error instanceof ProviderError ? error : new ProviderError("groq", "unknown_error", "Groq transcription failed.");
    await recordUsage({ provider: "groq", operation: "speech_to_text", units: 0, unitType: "audio_seconds", latencyMs: Date.now() - started, status: "error", errorCode: failure.code });
    return NextResponse.json({ error: "Transcription failed.", provider: failure.provider, code: /^[a-z0-9_]{1,60}$/i.test(failure.code) ? failure.code : "provider_error", upstreamStatus: failure.details.upstreamStatus, retryAfterMs: failure.details.retryAfterMs, attempts: failure.details.attempts }, { status: failure.status, headers: failure.details.retryAfterMs ? { "Retry-After": String(Math.ceil(failure.details.retryAfterMs / 1000)) } : undefined });
  }
  });
}
