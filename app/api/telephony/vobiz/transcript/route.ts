import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";

export async function GET(request: Request) {
  const staff = await requireStaff();
  if (isAuthError(staff)) return staff;
  const client = staff.client;
  const conversationId = new URL(request.url).searchParams.get("conversationId");
  if (!conversationId) return NextResponse.json({ error: "conversationId is required." }, { status: 400 });
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(conversationId)) return NextResponse.json({ error: "Invalid conversation ID." }, { status: 400 });
  const { data: conversation } = await client.from("conversations").select("id").eq("id", conversationId).maybeSingle();
  if (!conversation) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  const { data, error } = await client.from("call_events").select("id,event_type,payload,created_at").filter("payload->>conversationId", "eq", conversationId).order("created_at", { ascending: true }).limit(150);
  if (error) return NextResponse.json({ error: "Could not load the live transcript." }, { status: 500 });
  const rows = data ?? [];
  const events = rows.filter((row) => row.event_type === "vobiz.transcript").map((row) => {
    const payload = row.payload as { speaker?: string; text?: string };
    return { id: row.id, speaker: payload.speaker ?? "agent", text: payload.text ?? "", createdAt: row.created_at };
  }).filter((row) => row.text);
  const costRows = rows.filter((row) => row.event_type === "vobiz.ai_cost").map((row) => row.payload as { groqTotalUsd?: number; sarvamTotalInr?: number });
  const costs = costRows.reduce((total, row) => ({ groqUsd: total.groqUsd + (Number(row.groqTotalUsd) || 0), sarvamInr: total.sarvamInr + (Number(row.sarvamTotalInr) || 0), turns: total.turns + 1 }), { groqUsd: 0, sarvamInr: 0, turns: 0 });
  const latest = [...rows].reverse().find((row) => row.event_type.startsWith("vobiz.") && row.event_type !== "vobiz.transcript" && !row.event_type.endsWith("media_diagnostics"));
  const status = latest?.payload as { CallStatus?: string; Event?: string; event?: string } | undefined;
  const diagnosticRow = [...rows].reverse().find((row) => row.event_type === "vobiz.media_diagnostics");
  const diagnostics = diagnosticRow ? { ...(diagnosticRow.payload as Record<string, unknown>), createdAt: diagnosticRow.created_at } : null;
  const hangupRow = [...rows].reverse().find((row) => row.event_type === "vobiz.hangup");
  const closeRow = [...rows].reverse().find((row) => row.event_type === "vobiz.media_closed");
  const streamStatusRow = [...rows].reverse().find((row) => row.event_type === "vobiz.stopstream" || row.event_type === "vobiz.streamstatus");
  const lifecycle = { hangup: hangupRow?.payload ?? null, mediaClosed: closeRow?.payload ?? null, streamStatus: streamStatusRow?.payload ?? null };
  return NextResponse.json({ events, state: status?.CallStatus ?? status?.Event ?? status?.event ?? latest?.event_type ?? null, diagnostics, lifecycle, costs });
}
