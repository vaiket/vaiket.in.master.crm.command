import assert from "node:assert/strict";
import test from "node:test";
import { adaptiveEndpointSilenceMs } from "../../lib/telephony/adaptive-endpoint";

test("short acknowledgements and noisy backgrounds use the conservative threshold", () => {
  const policy = { baseMs: 600, minMs: 350, maxMs: 850 };
  assert.equal(adaptiveEndpointSilenceMs({ ...policy, speechMs: 300, noiseFloor: 20 }), 850);
  assert.equal(adaptiveEndpointSilenceMs({ ...policy, speechMs: 900, noiseFloor: 140 }), 850);
});

test("long clean speech can end sooner while ordinary speech keeps the base threshold", () => {
  const policy = { baseMs: 600, minMs: 550, maxMs: 850 };
  assert.equal(adaptiveEndpointSilenceMs({ ...policy, speechMs: 1400, noiseFloor: 35 }), 550);
  assert.equal(adaptiveEndpointSilenceMs({ ...policy, speechMs: 800, noiseFloor: 75 }), 600);
});

test("long clean speech keeps a 440 ms natural pause inside the same turn", () => {
  const policy = { baseMs: 600, minMs: 550, maxMs: 850 };
  const endpointMs = adaptiveEndpointSilenceMs({ ...policy, speechMs: 1600, noiseFloor: 35 });
  assert.ok(440 < endpointMs, "endpoint must wait through a 440 ms intra-sentence pause");
});
