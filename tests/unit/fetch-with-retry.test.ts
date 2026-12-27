import assert from "node:assert/strict";
import test from "node:test";
import { fetchWithRetry } from "../../lib/crm/fetch-with-retry";

test("temporary gateway failures are retried within the attempt limit", async () => {
  const statuses = [502, 504, 200];
  let attempts = 0;
  const response = await fetchWithRetry("/api/businesses", new AbortController().signal, async () => {
    attempts += 1;
    return new Response("", { status: statuses.shift() });
  }, [0, 0]);
  assert.equal(response.status, 200);
  assert.equal(attempts, 3);
});

test("authorization service failures are not retried", async () => {
  let attempts = 0;
  const response = await fetchWithRetry("/api/businesses", new AbortController().signal, async () => {
    attempts += 1;
    return new Response("", { status: 503 });
  }, [0, 0]);
  assert.equal(response.status, 503);
  assert.equal(attempts, 1);
});

test("cancellation prevents the next retry", async () => {
  const controller = new AbortController();
  let attempts = 0;
  const request = fetchWithRetry("/api/businesses", controller.signal, async () => {
    attempts += 1;
    return new Response("", { status: 502 });
  }, [100]);
  controller.abort();
  await assert.rejects(request, /cancelled/);
  assert.equal(attempts, 1);
});
