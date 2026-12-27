import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { POST } from "../../app/api/telephony/vobiz/answer/route";

test("signed answer callback reuses an inbound conversation and rejects changed context", async () => {
  const keys = ["VOBIZ_EDGE_SECRET", "VOBIZ_DEFAULT_AGENT_ID", "VOBIZ_MEDIA_WS_URL", "VOBIZ_MEDIA_SECRET",
    "VOBIZ_CALLBACK_CONTEXT_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  let rpcCalls = 0;
  const conversationId = "a0000000-0000-4000-8000-000000000001";
  const server = createServer(async (request, response) => {
    if (request.url?.startsWith("/rest/v1/ai_agents?") && request.method === "GET") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ id: process.env.VOBIZ_DEFAULT_AGENT_ID }));
      return;
    }
    if (request.url !== "/rest/v1/rpc/crm_get_or_create_inbound_conversation") { response.writeHead(404).end(); return; }
    rpcCalls += 1;
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(conversationId));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No mock database address");
    process.env.VOBIZ_EDGE_SECRET = "local-test-edge-secret";
    process.env.VOBIZ_DEFAULT_AGENT_ID = "b0000000-0000-4000-8000-000000000001";
    process.env.VOBIZ_MEDIA_WS_URL = "wss://media.example.test/ws";
    process.env.VOBIZ_MEDIA_SECRET = "local-test-media-secret";
    process.env.VOBIZ_CALLBACK_CONTEXT_SECRET = "local-test-context-secret";
    process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${address.port}`;
    process.env.SUPABASE_SECRET_KEY = "local-test-service-key";
    const request = (url: string) => new Request(url, { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "x-vobiz-edge-secret": "local-test-edge-secret" },
      body: "CallUUID=mock-inbound-0001" });
    const first = await POST(request("https://crm.example.test/api/telephony/vobiz/answer"));
    const second = await POST(request("https://crm.example.test/api/telephony/vobiz/answer"));
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.match(await first.text(), new RegExp(conversationId));
    assert.match(await second.text(), new RegExp(conversationId));
    assert.equal(rpcCalls, 2);
    const tampered = await POST(request("https://crm.example.test/api/telephony/vobiz/answer?direction=outgoing&recordingConsent=true&agentId=other"));
    assert.equal(tampered.status, 401);
    assert.equal(rpcCalls, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
