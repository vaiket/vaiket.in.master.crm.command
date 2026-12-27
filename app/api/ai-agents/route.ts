import { NextResponse } from "next/server";
import { createClient } from "../../../lib/supabase/server";

async function authenticatedClient() {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  return user ? { client, user } : null;
}

export async function GET() {
  const auth = await authenticatedClient();
  if (!auth) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { data, error } = await auth.client.from("ai_agents").select("*").order("updated_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ agents: data ?? [] });
}

export async function POST(request: Request) {
  const auth = await authenticatedClient();
  if (!auth) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.name !== "string" || !body.name.trim()) return NextResponse.json({ error: "Agent name is required." }, { status: 400 });
  const payload = {
    name: body.name.trim(), system_prompt: typeof body.system_prompt === "string" ? body.system_prompt : "",
    master_instructions: typeof body.master_instructions === "string" ? body.master_instructions : "", master_instructions_required: body.master_instructions_required !== false,
    voice: typeof body.voice === "string" ? body.voice : null, language: typeof body.language === "string" ? body.language : "English",
    active: body.active !== false, created_by: auth.user.id, agent_type: typeof body.agent_type === "string" ? body.agent_type : "sales",
    voice_provider: typeof body.voice_provider === "string" ? body.voice_provider : "sarvam", voice_name: typeof body.voice_name === "string" ? body.voice_name : null,
    voice_speed: typeof body.voice_speed === "number" ? Math.max(0.5, Math.min(2, body.voice_speed)) : 1,
    languages: Array.isArray(body.languages) ? body.languages.filter((value): value is string => typeof value === "string") : ["English"],
    greeting: typeof body.greeting === "string" ? body.greeting : "", knowledge_base: Array.isArray(body.knowledge_base) ? body.knowledge_base : [],
    conversation_rules: Array.isArray(body.conversation_rules) ? body.conversation_rules : [], conversation_goal: typeof body.conversation_goal === "string" ? body.conversation_goal : "",
    max_call_duration_seconds: typeof body.max_call_duration_seconds === "number" ? Math.max(30, Math.min(7200, body.max_call_duration_seconds)) : 900,
    allow_interruptions: body.allow_interruptions !== false, capture_transcript: body.capture_transcript !== false,
    llm_provider: body.llm_provider === "openai" ? "openai" : "groq",
    model: typeof body.model === "string" ? body.model : (body.llm_provider === "openai" ? "gpt-4o-mini" : (process.env.GROQ_LLM_MODEL?.trim() || "openai/gpt-oss-20b")), temperature: typeof body.temperature === "number" ? body.temperature : 0.3, updated_by: auth.user.id,
  };
  const { data, error } = await auth.client.from("ai_agents").insert(payload).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ agent: data }, { status: 201 });
}
