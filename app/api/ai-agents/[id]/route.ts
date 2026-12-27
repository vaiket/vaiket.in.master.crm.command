import { NextResponse } from "next/server";
import { createClient } from "../../../../lib/supabase/server";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  const allowed = ["name", "system_prompt", "master_instructions", "master_instructions_required", "voice", "language", "active", "agent_type", "voice_provider", "voice_name", "voice_speed", "languages", "greeting", "knowledge_base", "conversation_rules", "conversation_goal", "max_call_duration_seconds", "allow_interruptions", "capture_transcript", "llm_provider", "model", "temperature"];
  const updates: Record<string, unknown> = { updated_by: user.id };
  for (const key of allowed) if (key in body) updates[key] = body[key];
  const { id } = await params;
  const { data, error } = await client.from("ai_agents").update(updates).eq("id", id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ agent: data });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params;
  const { data: target, error: targetError } = await client.from("ai_agents").select("id,agent_type").eq("id", id).maybeSingle();
  if (targetError) return NextResponse.json({ error: targetError.message }, { status: 500 });
  if (!target) return NextResponse.json({ error: "Agent not found." }, { status: 404 });
  if (target.agent_type === "verification") return NextResponse.json({ error: "The business verification agent is protected from deletion. Archive it if it should stop appearing in active workflows." }, { status: 409 });
  const { count, error: usageError } = await client.from("conversations").select("id", { count: "exact", head: true }).eq("ai_agent_id", id);
  if (usageError) return NextResponse.json({ error: `Could not verify agent history: ${usageError.message}` }, { status: 500 });
  if ((count || 0) > 0) {
    const { data, error } = await client.from("ai_agents").update({ active: false, updated_by: user.id }).eq("id", id).select("id,active").single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, archived: true, agent: data });
  }
  const { error } = await client.from("ai_agents").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
