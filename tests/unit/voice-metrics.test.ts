import assert from "node:assert/strict";
import test from "node:test";
import { observeVoiceMetric, voiceMetricSnapshot } from "../../lib/telephony/voice-metrics";

test("reports bounded nearest-rank P50, P95 and P99 values once per turn", () => {
  for (let i = 1; i <= 100; i++) observeVoiceMetric(`synthetic-${i}`, "endToOutboundMs", i * 10);
  assert.equal(observeVoiceMetric("synthetic-100", "endToOutboundMs", 9999), false);
  assert.deepEqual(voiceMetricSnapshot().endToOutboundMs, { count: 100, p50: 500, p95: 950, p99: 990 });
});
