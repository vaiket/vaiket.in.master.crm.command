import assert from "node:assert/strict";
import test from "node:test";
import { ProviderError, respondWithGroq, transcribeWithGroq } from "../../lib/ai/providers";
import { reserveAiBudget } from "../../lib/ai/budget";

const envNames = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY", "AI_SPENDING_ENABLED", "AI_SPENDING_KILL_SWITCH", "GROQ_API_KEY", "VOBIZ_GROQ_STT_TIMEOUT_MS", "VOBIZ_GROQ_LLM_TIMEOUT_MS"];

test("provider recovery covers retry, 429, caller cancellation, STT/LLM timeouts, and database outage with mocks", async () => {
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]));
  const savedFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://m07-test.supabase.invalid";
  process.env.SUPABASE_SECRET_KEY = "m07-synthetic-service-key";
  process.env.AI_SPENDING_ENABLED = "true";
  process.env.AI_SPENDING_KILL_SWITCH = "false";
  process.env.GROQ_API_KEY = "m07-synthetic-groq-key";
  const groqCalls: number[] = [];
  let groqHandler: (init: RequestInit | undefined) => Promise<Response> = async () => new Response(null, { status: 500 });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/rest/v1/rpc/crm_reserve_ai_budget")) return new Response(JSON.stringify("synthetic-reservation"), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("/rest/v1/rpc/crm_settle_ai_budget")) return new Response(null, { status: 204 });
    if (url.includes("/rest/v1/integration_usage")) return new Response(null, { status: 201 });
    if (url.includes("api.groq.com")) { groqCalls.push(Date.now()); return groqHandler(init); }
    throw new Error("Unexpected mocked network target.");
  }) as typeof fetch;
  const responseStream = () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Synthetic reply. "}}]}\n\n'));
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}\n\n'));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });

  try {
    groqCalls.length = 0;
    groqHandler = async () => groqCalls.length === 1 ? new Response('{"error":{"code":"server_error"}}', { status: 503 }) : responseStream();
    const answer = await respondWithGroq([{ role: "user", content: "synthetic request" }], "openai/gpt-oss-20b", { maxAttempts: 2, deferUsage: false });
    assert.equal(answer.text, "Synthetic reply. ");
    assert.equal(groqCalls.length, 2, "temporary Groq failure did not retry once");

    let crlfStream!: ReadableStreamDefaultController<Uint8Array>;
    const deltas: string[] = [];
    groqHandler = async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { crlfStream = controller; },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
    const crlfAnswer = respondWithGroq([{ role: "user", content: "synthetic request" }], undefined,
      { maxAttempts: 1, onDelta: delta => deltas.push(delta) });
    for (let attempt = 0; attempt < 50 && !crlfStream; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.ok(crlfStream, "Groq stream did not open");
    crlfStream.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Early phrase. "}}]}\r'));
    crlfStream.enqueue(new TextEncoder().encode("\n\r\n"));
    await new Promise(resolve => setTimeout(resolve, 10));
    const deliveredBeforeClose = deltas.join("");
    crlfStream.enqueue(new TextEncoder().encode('data: [DONE]\r\n\r\n'));
    crlfStream.close();
    await crlfAnswer;
    assert.equal(deliveredBeforeClose, "Early phrase. ", "CRLF SSE must deliver audio phrases before Groq closes the stream");

    groqCalls.length = 0;
    groqHandler = async () => new Response('{"error":{"code":"rate_limit_exceeded"}}', { status: 429, headers: { "retry-after": "0" } });
    await assert.rejects(respondWithGroq([{ role: "user", content: "synthetic request" }], undefined, { maxAttempts: 2 }), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.status, 429);
      assert.equal(error.details.attempts, 2);
      assert.equal(error.code, "rate_limit_exceeded");
      return true;
    });
    assert.equal(groqCalls.length, 2, "429 was not bounded to configured retries");

    const aborter = new AbortController();
    groqCalls.length = 0;
    groqHandler = async init => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Synthetic interruption", "AbortError")), { once: true });
      aborter.signal.addEventListener("abort", () => reject(new DOMException("Synthetic interruption", "AbortError")), { once: true });
    });
    const cancelled = respondWithGroq([{ role: "user", content: "synthetic request" }], undefined, { signal: aborter.signal, maxAttempts: 1 });
    for (let attempt = 0; attempt < 50 && groqCalls.length === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.equal(groqCalls.length, 1, "mock Groq request did not start before cancellation");
    aborter.abort();
    await assert.rejects(cancelled);
    assert.equal(groqCalls.length, 1, "cancellation unexpectedly retried the model call");

    process.env.VOBIZ_GROQ_STT_TIMEOUT_MS = "1000";
    groqHandler = async init => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Synthetic timeout", "TimeoutError")), { once: true });
    });
    await assert.rejects(transcribeWithGroq(new File([new Uint8Array([1, 2, 3])], "fixture.wav", { type: "audio/wav" }), "english", { deferUsage: true }), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, "stt_timeout");
      assert.equal(error.status, 504);
      return true;
    });

    groqHandler = async init => new Response(new ReadableStream<Uint8Array>({
      start(controller) { init?.signal?.addEventListener("abort", () => controller.error(new DOMException("Synthetic body timeout", "TimeoutError")), { once: true }); },
    }), { status: 200, headers: { "content-type": "application/json" } });
    await assert.rejects(transcribeWithGroq(new File([new Uint8Array([1, 2, 3])], "fixture.wav", { type: "audio/wav" }), "english", { deferUsage: true }), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, "stt_timeout");
      assert.equal(error.status, 504);
      return true;
    });

    process.env.VOBIZ_GROQ_LLM_TIMEOUT_MS = "1000";
    groqCalls.length = 0;
    groqHandler = async init => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Synthetic timeout", "TimeoutError")), { once: true }));
    await assert.rejects(respondWithGroq([{ role: "user", content: "synthetic request" }], undefined, { maxAttempts: 2 }), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, "llm_timeout");
      assert.equal(error.status, 504);
      return true;
    });
    assert.equal(groqCalls.length, 1, "LLM timeout unexpectedly retried the provider request");

    groqCalls.length = 0;
    groqHandler = async init => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Partial."}}]}\n\n'));
        init?.signal?.addEventListener("abort", () => controller.error(new DOMException("Synthetic stream timeout", "TimeoutError")), { once: true });
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
    await assert.rejects(respondWithGroq([{ role: "user", content: "synthetic request" }], undefined, { maxAttempts: 1 }), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, "llm_timeout");
      assert.equal(error.status, 504);
      return true;
    });

    globalThis.fetch = (async input => {
      if (String(input).includes("crm_reserve_ai_budget")) return new Response('{"code":"XX000"}', { status: 503, headers: { "content-type": "application/json" } });
      throw new Error("Provider request must not happen after a budget database outage.");
    }) as typeof fetch;
    await assert.rejects(reserveAiBudget("groq", "conversation_response", 0.1), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, "ai_budget_unavailable");
      assert.equal(error.status, 503);
      return true;
    });
  } finally {
    globalThis.fetch = savedFetch;
    for (const name of envNames) {
      const value = savedEnv.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
