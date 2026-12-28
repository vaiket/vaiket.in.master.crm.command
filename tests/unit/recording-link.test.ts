import assert from "node:assert/strict";
import { test } from "node:test";
import { recordingCandidateId, verifiedRecordingHistoryId } from "../../lib/telephony/recording-link";

const callId = "synthetic-call";
const conversationId = "synthetic-conversation";
const history = { id: "history-1", lead_id: "lead-1", provider_call_id: callId };
const attempt = { call_history_id: history.id, provider_call_id: callId };
const event = { call_history_id: history.id, payload: { conversationId } };

test("recording delivery can recover an exact call association without a start event", () => {
  const candidate = recordingCandidateId(callId, conversationId, attempt, null, history, null);
  assert.equal(verifiedRecordingHistoryId(callId, conversationId, "lead-1", candidate, history, attempt, null), history.id);
  const inbound = recordingCandidateId(callId, conversationId, null, null, history, conversationId);
  assert.equal(verifiedRecordingHistoryId(callId, conversationId, "lead-1", inbound, history, null, null), history.id);
  const started = recordingCandidateId(callId, conversationId, null, event, history, null);
  assert.equal(verifiedRecordingHistoryId(callId, conversationId, "lead-1", started, history, null, event), history.id);
});

test("recording delivery retains ambiguous or mismatched calls for retry", () => {
  assert.equal(recordingCandidateId(callId, conversationId, null, null, history, null), null);
  assert.equal(verifiedRecordingHistoryId(callId, conversationId, "another-lead", history.id, history, attempt, event), null);
  assert.equal(verifiedRecordingHistoryId(callId, conversationId, "lead-1", history.id, history,
    { ...attempt, provider_call_id: "another-call" }, event), null);
  assert.equal(verifiedRecordingHistoryId(callId, conversationId, "lead-1", history.id, history, attempt,
    { ...event, payload: { conversationId: "another-conversation" } }), null);
});
