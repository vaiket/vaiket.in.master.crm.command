import assert from "node:assert/strict";
import test from "node:test";
import { adaptiveEndpointSilenceMs } from "../../lib/telephony/adaptive-endpoint";

test("short acknowledgements and noisy backgrounds use the conservative threshold", () => {
  const policy = { baseMs: 600, minMs: 350, maxMs: 850 };
  assert.equal(adaptiveEndpointSilenceMs({ ...policy, speechMs: 300, noiseFloor: 20 }), 850);
  assert.equal(adaptiveEndpointSilenceMs({ ...policy, speechMs: 900, noiseFloor: 140 }), 850);
});

test("long clean speech can end sooner while ordinary speech keeps the base threshold", () => {
  const policy = { baseMs: 600, minMs: 350, maxMs: 850 };
  assert.equal(adaptiveEndpointSilenceMs({ ...policy, speechMs: 1400, noiseFloor: 35 }), 350);
  assert.equal(adaptiveEndpointSilenceMs({ ...policy, speechMs: 800, noiseFloor: 75 }), 600);
});
