import { NextResponse } from "next/server";
import { createClient } from "../../../../lib/supabase/server";

const agentName = "Vaiket Seller Success AI";
const knowledgeBaseName = "Vaiket Seller Success Knowledge Base";

export async function POST() {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const { data: existing, error: existingError } = await client.from("ai_agents").select("*").eq("name", agentName).limit(1).maybeSingle();
  if (existingError) return NextResponse.json({ error: existingError.message }, { status: 500 });

  const { data: bases, error: basesError } = await client.from("knowledge_bases").select("id,name,status,policy_expires_at").ilike("name", knowledgeBaseName);
  if (basesError) return NextResponse.json({ error: basesError.message }, { status: 500 });
  const base = (bases || []).find((item) => item.name.trim().toLowerCase() === knowledgeBaseName.toLowerCase());
  if (!base) return NextResponse.json({ error: `The exact “${knowledgeBaseName}” was not found. No agent or knowledge assignment was changed.` }, { status: 409 });

  if (existing) {
    const { error: clearError } = await client.from("ai_agent_knowledge_scopes").delete().eq("agent_id", existing.id);
    if (clearError) return NextResponse.json({ error: clearError.message }, { status: 500 });
    const { error: assignError } = await client.from("ai_agent_knowledge_scopes").insert({ agent_id: existing.id, knowledge_base_id: base.id, include_faqs: true, created_by: user.id });
    if (assignError) return NextResponse.json({ error: assignError.message }, { status: 500 });
    return NextResponse.json({ agent: existing, alreadyExisted: true, knowledgeBase: base.name });
  }

  const { data: agent, error: createError } = await client.from("ai_agents").insert({
    name: agentName,
    system_prompt: "You are Vaiket Seller Success AI. Support sellers in Hindi, Hinglish, and English. Ground business, process, and policy claims only in assigned published knowledge and mandatory instructions. If approved information is unavailable, say so plainly and offer to route the question for confirmation. Never invent policies, amounts, eligibility criteria, or commitments.",
    active: true,
    agent_type: "sales",
    llm_provider: "groq",
    model: "openai/gpt-oss-20b",
    voice_provider: "sarvam",
    voice_name: "shubh_hi_conversational",
    voice_speed: 1,
    language: "Hindi",
    languages: ["Hindi", "Hinglish", "English"],
    greeting: "Namaste! Main Vaiket Seller Success mein aapki kaise madad kar sakta hoon?",
    conversation_rules: ["Never invent policies or business facts", "Use assigned published knowledge", "Say when approved information is missing", "Ask one clear question at a time"],
    conversation_goal: "Help sellers using approved Vaiket knowledge and identify when a question needs human confirmation.",
    created_by: user.id,
    updated_by: user.id,
  }).select("*").single();
  if (createError) {
    const { data: racedAgent } = await client.from("ai_agents").select("*").eq("name", agentName).limit(1).maybeSingle();
    if (racedAgent) return NextResponse.json({ agent: racedAgent, alreadyExisted: true, knowledgeBase: base.name });
    return NextResponse.json({ error: createError.message }, { status: 500 });
  }
  const { error: assignError } = await client.from("ai_agent_knowledge_scopes").insert({ agent_id: agent.id, knowledge_base_id: base.id, include_faqs: true, created_by: user.id });
  if (assignError) return NextResponse.json({ error: `Agent created, but the exact knowledge base assignment failed: ${assignError.message}. Retry this action to finish assignment.` }, { status: 500 });
  return NextResponse.json({ agent, alreadyExisted: false, knowledgeBase: base.name }, { status: 201 });
}
