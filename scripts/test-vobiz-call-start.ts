import assert from "node:assert/strict";
import { probeVobizAnswerEndpoint, VobizHttpError, VobizTransportError, vobizRequest } from "../lib/telephony/vobiz";

async function main() {
  const originalFetch = globalThis.fetch;
  const oldId = process.env.VOBIZ_AUTH_ID;
  const oldToken = process.env.VOBIZ_AUTH_TOKEN;
  process.env.VOBIZ_AUTH_ID = "mock-auth-id";
  process.env.VOBIZ_AUTH_TOKEN = "mock-auth-token";
  let providerPosts = 0;
  try {
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/answer")) return new Response("Unauthorized", { status: 401 });
      assert.equal(url, "https://api.vobiz.ai/api/v1/Account/mock-auth-id/Call/");
      assert.equal(init?.method, "POST");
      assert.equal((init?.headers as Record<string, string>)["X-Auth-ID"], "mock-auth-id");
      assert.equal((JSON.parse(String(init?.body)) as { to: string }).to, "+917992458570");
      providerPosts++;
      return Response.json({ request_uuid: "mock-call-id" });
    }) as typeof fetch;
    assert.equal((await probeVobizAnswerEndpoint("https://example.test/answer")).ready, true);
    const response = await vobizRequest("/Account/mock-auth-id/Call/", {
      method: "POST", body: JSON.stringify({ from: "+910000000000", to: "+917992458570", answer_url: "https://example.test/answer" }),
    }, { timeoutMs: 20000 });
    assert.equal(response.request_uuid, "mock-call-id");
    assert.equal(providerPosts, 1, "call creation must use exactly one provider POST");

    globalThis.fetch = (async (_input, init) => {
      providerPosts++;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    }) as typeof fetch;
    const started = Date.now();
    const keepAlive = setInterval(() => undefined, 100);
    try {
      await assert.rejects(
        vobizRequest("/Account/mock-auth-id/Call/", { method: "POST", body: "{}" }, { timeoutMs: 1000 }),
        (error: unknown) => error instanceof VobizTransportError && error.kind === "timeout",
      );
    } finally { clearInterval(keepAlive); }
    assert.ok(Date.now() - started >= 900, "provider timeout was not applied");
    assert.equal(providerPosts, 2, "a timed-out call start must not be retried");

    globalThis.fetch = (async () => { providerPosts++; return Response.json({ error: "temporarily unavailable" }, { status: 503 }); }) as typeof fetch;
    await assert.rejects(
      vobizRequest("/Account/mock-auth-id/Call/", { method: "POST", body: "{}" }),
      (error: unknown) => error instanceof VobizHttpError && error.status === 503,
    );
    assert.equal(providerPosts, 3, "a provider HTTP failure must not trigger another call start");

    globalThis.fetch = (async () => new Response("Not found", { status: 404 })) as typeof fetch;
    const stale = await probeVobizAnswerEndpoint("https://example.test/answer");
    assert.equal(stale.ready, false);
    assert.match(stale.reason ?? "", /Cloudflare Tunnel/);
    console.log(JSON.stringify({ result: "passed", mockedProviderPosts: providerPosts, noAutomaticRedial: true, publicWebhookGate: true }));
  } finally {
    globalThis.fetch = originalFetch;
    if (oldId === undefined) delete process.env.VOBIZ_AUTH_ID; else process.env.VOBIZ_AUTH_ID = oldId;
    if (oldToken === undefined) delete process.env.VOBIZ_AUTH_TOKEN; else process.env.VOBIZ_AUTH_TOKEN = oldToken;
  }
}

main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
