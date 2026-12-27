import assert from "node:assert/strict";
import { test } from "node:test";
import { readFormBody, readJsonBody, readTextBody } from "../../lib/server/request-body";
import { rateLimit } from "../../lib/server/rate-limit";

test("request body is rejected while streaming before parsing", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode("x".repeat(20))); controller.close(); },
  });
  const result = await readJsonBody(new Request("https://example.test/api", { method: "POST", body, duplex: "half" } as RequestInit & { duplex: "half" }), 10);
  assert.equal(result.error?.status, 413);
  assert.equal(result.data, null);
});

test("JSON, form, and text parsers retain valid bounded payloads", async () => {
  const json = await readJsonBody(new Request("https://example.test", { method: "POST", body: '{"ok":true}' }), 20);
  assert.deepEqual(json.data, { ok: true });
  const form = await readFormBody(new Request("https://example.test", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "CallUUID=test-123" }), 40);
  assert.equal(form.data?.get("CallUUID"), "test-123");
  const text = await readTextBody(new Request("https://example.test", { method: "POST", body: "done" }), 4);
  assert.equal(text.data, "done");
});

test("rate limit returns 429 with retry interval", () => {
  const key = `test:${crypto.randomUUID()}`;
  assert.equal(rateLimit(key, 2), null);
  assert.equal(rateLimit(key, 2), null);
  const blocked = rateLimit(key, 2);
  assert.equal(blocked?.status, 429);
  assert.ok(Number(blocked?.headers.get("retry-after")) > 0);
});
