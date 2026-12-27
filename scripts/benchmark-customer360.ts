// Synthetic in-process benchmark only; this does not measure Supabase or browser latency.
import { performance } from "node:perf_hooks";
import { customerTimeline, type CustomerDetail } from "../lib/crm/customer360";

const origin = Date.parse("2026-01-01T00:00:00Z");
const timestamp = (index: number) => new Date(origin + index * 60_000).toISOString();
const detail = {
  calls: Array.from({ length: 300 }, (_, index) => ({
    id: `call-${index}`, started_at: timestamp(index * 2), outcome: "completed", duration_seconds: 60,
  })),
  messages: Array.from({ length: 300 }, (_, index) => ({
    id: `message-${index}`, created_at: timestamp(index * 2 + 1), sender: "customer", content: "SYNTHETIC benchmark message",
  })),
  followUps: [], activity: [],
} as unknown as CustomerDetail;

const samples: number[] = [];
for (let index = 0; index < 100; index += 1) {
  const started = performance.now();
  const result = customerTimeline(detail);
  samples.push(performance.now() - started);
  if (result.length !== 600) throw new Error("Timeline benchmark did not include all synthetic events");
}
samples.sort((a, b) => a - b);
console.log(JSON.stringify({ syntheticEvents: 600, runs: samples.length,
  medianMs: Number(samples[49].toFixed(3)), p95Ms: Number(samples[94].toFixed(3)),
  scope: "in-process timeline mapping only" }));
