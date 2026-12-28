import assert from "node:assert/strict";
import { test } from "node:test";
import { VobizHttpError } from "../../lib/telephony/vobiz";
import { completedVobizCdr, reconcileVobizCdrs } from "../../lib/telephony/vobiz-reconciliation";

const candidate = { id: "history-1", provider_call_id: "provider-call-1", started_at: "2026-12-28T10:00:00Z" };
const finished = { success: true, data: { uuid: "provider-call-1", end_time: "2026-12-28T10:00:12Z", duration: 12, billsec: 4, call_status: "completed" } };
const now = new Date("2026-12-28T10:01:00Z");

test("only a matching completed CDR produces a terminal event", () => {
  assert.deepEqual(completedVobizCdr(finished, candidate, now), {
    callId: "provider-call-1", occurredAt: "2026-12-28T10:00:12.000Z", duration: 12, billDuration: 4, outcome: "completed",
  });
  for (const raw of [
    { ...finished, success: false },
    { data: { ...finished.data, uuid: "another-call" } },
    { data: { ...finished.data, end_time: null } },
    { data: { ...finished.data, end_time: "2026-12-28T10:02:30Z" } },
    { data: { ...finished.data, end_time: "2026-12-28T09:58:00Z" } },
    { data: { ...finished.data, billsec: null } },
    { data: { ...finished.data, call_status: "in-progress" } },
    { success: true, data: { ...finished.data, call_status: null } },
  ]) assert.equal(completedVobizCdr(raw, candidate, now), null);
});

test("a Vobiz CDR with end time and answered normal clearing is terminal without a status field", () => {
  const actualShape = { success: true, data: { uuid: "provider-call-1",
    end_time: "2026-12-28T10:00:12Z", duration: 12, billsec: 4,
    hangup_cause: "NORMAL_CLEARING" } };
  assert.equal(completedVobizCdr(actualShape, candidate, now)?.outcome, "completed");
  assert.equal(completedVobizCdr({ ...actualShape, data: { ...actualShape.data, billsec: 0 } }, candidate, now), null);
  assert.equal(completedVobizCdr({ ...actualShape, data: { ...actualShape.data, hangup_cause: "UNKNOWN" } }, candidate, now), null);
  assert.equal(completedVobizCdr({ ...actualShape, success: false }, candidate, now), null);
});

test("a provider-confirmed failed CDR retains its failed outcome", () => {
  assert.equal(completedVobizCdr({ success: true, data: { ...finished.data, status: "failed", call_status: "failed" } }, candidate, now)?.outcome, "failed");
});

test("missing, active, and unavailable provider calls never release a call slot", async () => {
  const recorded: string[] = [];
  const result = await reconcileVobizCdrs([
    candidate,
    { ...candidate, id: "history-2", provider_call_id: "live-call" },
    { ...candidate, id: "history-3", provider_call_id: "missing-call" },
    { ...candidate, id: "history-4", provider_call_id: "unavailable-call" },
    { ...candidate, id: "history-5", provider_call_id: null },
  ], async callId => {
    if (callId === candidate.provider_call_id) return finished;
    if (callId === "live-call") return { success: true, data: { uuid: callId, end_time: null } };
    if (callId === "missing-call") throw new VobizHttpError(404);
    throw new VobizHttpError(503);
  }, async cdr => { recorded.push(cdr.callId); return true; }, now);
  assert.deepEqual(recorded, ["provider-call-1"]);
  assert.deepEqual(result, { checked: 4, recovered: 1, unresolved: 3, providerUnavailable: 1 });
});

test("a concurrent terminal update is reported as unresolved by the caller", async () => {
  const result = await reconcileVobizCdrs([candidate], async () => finished, async () => false, now);
  assert.deepEqual(result, { checked: 1, recovered: 0, unresolved: 1, providerUnavailable: 0 });
});
