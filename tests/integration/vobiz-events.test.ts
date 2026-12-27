import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { POST } from "../../app/api/telephony/vobiz/events/route";

test("Vobiz callback API validates signature and records duplicate events once", async () => {
  const previous = {
    edge: process.env.VOBIZ_EDGE_SECRET,
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.SUPABASE_SECRET_KEY,
  };
  const eventKeys = new Set<string>();
  let rpcCalls = 0;
  const server = createServer(async (request, response) => {
    if (request.url !== "/rest/v1/rpc/crm_record_vobiz_callback" || request.method !== "POST") {
      response.writeHead(404).end(); return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { p_event_key: string };
    rpcCalls += 1;
    const duplicate = eventKeys.has(body.p_event_key);
    eventKeys.add(body.p_event_key);
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ duplicate }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No mock database address");
    process.env.VOBIZ_EDGE_SECRET = "local-test-edge-secret";
    process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${address.port}`;
    process.env.SUPABASE_SECRET_KEY = "local-test-service-key";
    const request = (secret: string) => new Request("https://crm.example.test/api/telephony/vobiz/events", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "x-vobiz-edge-secret": secret },
      body: "CallUUID=mock-call-0001&CallStatus=completed&Duration=30",
    });
    assert.equal((await POST(request("wrong"))).status, 401);
    const first = await POST(request("local-test-edge-secret"));
    const second = await POST(request("local-test-edge-secret"));
    assert.equal(first.status, 200);
    assert.equal((await first.json()).duplicate, false);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).duplicate, true);
    assert.equal(rpcCalls, 2);
    assert.equal(eventKeys.size, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previous.edge === undefined) delete process.env.VOBIZ_EDGE_SECRET; else process.env.VOBIZ_EDGE_SECRET = previous.edge;
    if (previous.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = previous.url;
    if (previous.key === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = previous.key;
  }
});
