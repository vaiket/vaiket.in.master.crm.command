import { createHash } from "node:crypto";

const terminal = new Set(["completed", "hangup", "failed", "busy", "no-answer", "noanswer", "canceled", "cancelled", "rejected"]);

export function normalizeVobizStatus(body: Record<string, string>) {
  return String(body.CallStatus ?? body.Event ?? body.event ?? "status").trim().toLowerCase().replace(/[\s_]+/g, "-");
}

export function isTerminalVobizStatus(status: string) { return terminal.has(status); }

export function vobizEventTime(body: Record<string, string>, receivedAt: Date) {
  for (const value of [body.EventTime, body.EventTimestamp, body.EndTime, body.StartTime]) {
    if (!value) continue;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed);
  }
  return receivedAt;
}

/** Stable across redelivery, while retaining distinct provider event timestamps. */
export function vobizEventKey(body: Record<string, string>) {
  if (body.EventID || body.event_id) return `vobiz:${body.EventID || body.event_id}`;
  const fields = ["CallUUID", "call_uuid", "CallStatus", "Event", "event", "EventTime", "EventTimestamp", "StartTime", "EndTime", "Duration", "BillDuration"] as const;
  return `vobiz:${createHash("sha256").update(JSON.stringify(fields.map((field) => [field, body[field] ?? ""]))).digest("hex")}`;
}
