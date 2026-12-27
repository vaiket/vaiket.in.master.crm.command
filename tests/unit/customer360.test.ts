import assert from "node:assert/strict";
import test from "node:test";
import { customerTimeline, leadScore, type CustomerDetail } from "../../lib/crm/customer360";

function detail(overrides: Partial<CustomerDetail> = {}): CustomerDetail {
  return {
    lead: { id: "lead-1", status: "new" } as CustomerDetail["lead"],
    business: null, phones: [], contacts: [], duplicateCandidates: [], calls: [],
    recordings: [], transcripts: [], analyses: [], conversations: [], messages: [],
    followUps: [], memory: null, activity: [], eligibility: null, ...overrides,
  };
}

test("lead score is unavailable without evidence and is never labeled a probability", () => {
  assert.deepEqual(leadScore(detail()), { score: null, factors: [] });
});

test("lead score uses only observable CRM events", () => {
  const result = leadScore(detail({
    lead: { id: "lead-1", status: "qualified" } as CustomerDetail["lead"],
    calls: [{ id: "call-1", duration_seconds: 75 }] as CustomerDetail["calls"],
    messages: [{ id: "message-1", sender: "customer" }] as CustomerDetail["messages"],
    followUps: [{ id: "follow-1", completed_at: null }] as CustomerDetail["followUps"],
  }));
  assert.equal(result.score, 75);
  assert.deepEqual(result.factors.map(factor => factor.points), [30, 20, 15, 10]);
});

test("recorded terminal outcomes override engagement signals", () => {
  const engaged = { calls: [{ id: "call-1", duration_seconds: 75 }] as CustomerDetail["calls"] };
  assert.equal(leadScore(detail({ ...engaged, lead: { status: "converted" } as CustomerDetail["lead"] })).score, 100);
  assert.equal(leadScore(detail({ ...engaged, lead: { status: "unqualified" } as CustomerDetail["lead"] })).score, 0);
});

test("timeline orders distinct event sources by event time", () => {
  const result = customerTimeline(detail({
    calls: [{ id: "call-1", started_at: "2026-01-02T10:00:00Z", outcome: "answered", duration_seconds: 40 }] as CustomerDetail["calls"],
    messages: [{ id: "message-1", created_at: "2026-01-03T10:00:00Z", sender: "customer", content: "Please follow up" }] as CustomerDetail["messages"],
    activity: [{ id: "activity-1", occurred_at: "2026-01-01T10:00:00Z", activity_type: "qualified", summary: "Qualified by staff" }] as CustomerDetail["activity"],
  }));
  assert.deepEqual(result.map(item => item.id), ["message-message-1", "call-call-1", "activity-activity-1"]);
  assert.equal(result[1].callId, "call-1");
});
