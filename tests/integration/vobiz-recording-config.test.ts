import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../../app/api/telephony/vobiz/recording/route";

test("missing CRM recording storage returns a retryable 503 without touching the spool", async () => {
  const names = ["VOBIZ_EDGE_SECRET", "TIGRIS_BUCKET", "TIGRIS_BUCKET_NAME", "TIGRIS_ACCESS_KEY_ID", "TIGRIS_SECRET_ACCESS_KEY"];
  const saved = new Map(names.map(name => [name, process.env[name]]));
  const previousError = console.error;
  const logs: string[] = [];
  process.env.VOBIZ_EDGE_SECRET = "synthetic-edge-secret";
  for (const name of names.slice(1)) delete process.env[name];
  console.error = (...values) => { logs.push(values.map(String).join(" ")); };
  try {
    const request = new Request("http://127.0.0.1:5000/api/telephony/vobiz/recording", {
      method: "POST", headers: { "content-type": "audio/wav", "x-vobiz-edge-secret": "synthetic-edge-secret",
        "x-vobiz-call-id": "synthetic-call", "x-vobiz-conversation-id": "12345678-1234-1234-1234-123456789abc",
        "x-vobiz-direction": "outgoing", "x-vobiz-channels": "2", "x-vobiz-checksum-sha256": "0".repeat(64) },
      body: new Uint8Array(44),
    });
    const response = await POST(request);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "Tigris recording storage is not configured.", stage: "storage_config", code: "recording_storage_unconfigured" });
    assert.ok(logs.some(line => line.includes("recording_storage_unconfigured")));
    assert.ok(logs.every(line => !line.includes("synthetic-edge-secret")));
  } finally {
    console.error = previousError;
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});
