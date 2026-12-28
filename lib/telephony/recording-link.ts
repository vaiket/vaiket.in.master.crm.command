type Attempt = { call_history_id: string; provider_call_id: string | null } | null;
type StartedEvent = { call_history_id: string | null; payload: Record<string, unknown> | null } | null;
type History = { id: string; lead_id: string | null; provider_call_id: string | null } | null;

export function recordingCandidateId(callId: string, conversationId: string, attempt: Attempt,
  event: StartedEvent, directHistory: History, inboundConversationId: string | null): string | null {
  if (attempt?.provider_call_id === callId) return attempt.call_history_id;
  if (event?.payload?.conversationId === conversationId) return event.call_history_id;
  if (inboundConversationId === conversationId) return directHistory?.id ?? null;
  return null;
}

export function verifiedRecordingHistoryId(callId: string, conversationId: string, leadId: string | null,
  candidateId: string | null, history: History, attempt: Attempt, event: StartedEvent): string | null {
  if (!candidateId || !history || history.id !== candidateId || history.provider_call_id !== callId || history.lead_id !== leadId) return null;
  if (attempt && (attempt.provider_call_id !== callId || attempt.call_history_id !== history.id)) return null;
  if (event && (event.payload?.conversationId !== conversationId || event.call_history_id !== history.id)) return null;
  return history.id;
}
