import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { checkWebhookReplay } from "../../lib/telephony/webhook-replay";

test("provider nonce accepts exact retries and rejects changed callback content", async () => {
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldKey = process.env.SUPABASE_SECRET_KEY;
  const receipts = new Map<string, string>();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/rest/v1/vobiz_webhook_receipts") { response.writeHead(404).end(); return; }
    if (request.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const row = JSON.parse(Buffer.concat(chunks).toString()) as { endpoint: string; nonce_hash: string; payload_hash: string };
      const key = `${row.endpoint}:${row.nonce_hash}`;
      if (receipts.has(key)) { response.writeHead(409, { "content-type": "application/json" }).end('{"code":"23505","message":"duplicate key"}'); return; }
      receipts.set(key, row.payload_hash);
      response.writeHead(201, { "content-type": "application/json" }).end("{}");
      return;
    }
    const key = `${url.searchParams.get("endpoint")?.slice(3)}:${url.searchParams.get("nonce_hash")?.slice(3)}`;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ payload_hash: receipts.get(key) }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Mock database unavailable");
    process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${address.port}`;
    process.env.SUPABASE_SECRET_KEY = "local-test-key";
    const request = new Request("https://voice.example.test/api/telephony/vobiz/events", { headers: { "x-vobiz-signature-v3": "test-signature", "x-vobiz-signature-v3-nonce": "unique-provider-nonce" } });
    assert.equal(await checkWebhookReplay(request, "events", "CallStatus=ringing"), "ok");
    assert.equal(await checkWebhookReplay(request, "events", "CallStatus=ringing"), "ok");
    assert.equal(await checkWebhookReplay(request, "events", "CallStatus=completed"), "replay");
    assert.equal(receipts.size, 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = oldKey;
  }
});
