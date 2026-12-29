import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff(["manager", "admin"]);
  if (isAuthError(auth)) return auth;
  const client = auth.client;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  const allowed = ["name", "system_prompt", "master_instructions", "master_instructions_required", "voice", "language", "active", "agent_type", "voice_provider", "voice_name", "voice_speed", "languages", "greeting", "knowledge_base", "conversation_rules", "conversation_goal", "max_call_duration_seconds", "allow_interruptions", "capture_transcript", "llm_provider", "model", "temperature"];
  const updates: Record<string, unknown> = { updated_by: auth.userId };
  for (const key of allowed) if (key in body) {
    if (key === "max_call_duration_seconds") {
      if (typeof body[key] !== "number" || !Number.isFinite(body[key])) return NextResponse.json({ error: "Maximum call duration must be a number." }, { status: 400 });
      updates[key] = Math.max(30, Math.min(14_400, Math.floor(body[key] as number)));
    } else updates[key] = body[key];
  }
  const { id } = await params;
  const { data, error } = await client.from("ai_agents").update(updates).eq("id", id).select("*").single();
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 500 });
  return NextResponse.json({ agent: data });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff(["manager", "admin"]);
  if (isAuthError(auth)) return auth;
  const client = auth.client;
  const { id } = await params;
  const { data: target, error: targetError } = await client.from("ai_agents").select("id,agent_type").eq("id", id).maybeSingle();
  if (targetError) return NextResponse.json({ error: "The request could not be completed." }, { status: 500 });
  if (!target) return NextResponse.json({ error: "Agent not found." }, { status: 404 });
  if (target.agent_type === "verification") return NextResponse.json({ error: "The business verification agent is protected from deletion. Archive it if it should stop appearing in active workflows." }, { status: 409 });
  const { count, error: usageError } = await client.from("conversations").select("id", { count: "exact", head: true }).eq("ai_agent_id", id);
  if (usageError) return NextResponse.json({ error: "Could not verify agent history." }, { status: 500 });
  if ((count || 0) > 0) {
    const { data, error } = await client.from("ai_agents").update({ active: false, updated_by: auth.userId }).eq("id", id).select("id,active").single();
    if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 500 });
    return NextResponse.json({ ok: true, archived: true, agent: data });
  }
  const { error } = await client.from("ai_agents").delete().eq("id", id);
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 500 });
  return NextResponse.json({ ok: true });
}
