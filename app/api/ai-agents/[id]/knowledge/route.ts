import { NextResponse } from "next/server";
import { createClient } from "../../../../../lib/supabase/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params;
  const [scopes, bases, categories, documents, faqs] = await Promise.all([
    client.from("ai_agent_knowledge_scopes").select("*").eq("agent_id", id),
    client.from("knowledge_bases").select("id,name,status,policy_expires_at").order("name"),
    client.from("knowledge_base_categories").select("id,knowledge_base_id,name,description,sort_order").order("sort_order"),
    client.from("knowledge_base_documents").select("id,knowledge_base_id,category_id,title,status,version,policy_expires_at").order("title"),
    client.from("knowledge_base_faqs").select("id,knowledge_base_id,category_id,question,status,policy_expires_at").order("question"),
  ]);
  const failure = [scopes, bases, categories, documents, faqs].find((result) => result.error);
  if (failure?.error) return NextResponse.json({ error: failure.error.message }, { status: 500 });
  return NextResponse.json({ scopes: scopes.data || [], knowledgeBases: bases.data || [], categories: categories.data || [], documents: documents.data || [], faqs: faqs.data || [] });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params; const body = await request.json().catch(() => null) as { scopes?: unknown[]; master_instructions?: unknown; master_instructions_required?: unknown } | null;
  if (!body || !Array.isArray(body.scopes)) return NextResponse.json({ error: "scopes must be an array." }, { status: 400 });
  const scopes = body.scopes.filter((scope): scope is Record<string, unknown> => Boolean(scope && typeof scope === "object")).map((scope) => ({ agent_id: id, knowledge_base_id: String(scope.knowledge_base_id || ""), category_id: typeof scope.category_id === "string" ? scope.category_id : null, document_id: typeof scope.document_id === "string" ? scope.document_id : null, include_faqs: scope.include_faqs !== false, created_by: user.id })).filter((scope) => scope.knowledge_base_id);
  const { error: deleteError } = await client.from("ai_agent_knowledge_scopes").delete().eq("agent_id", id); if (deleteError) return NextResponse.json({ error: deleteError.message }, { status: 500 });
  if (scopes.length) { const { error } = await client.from("ai_agent_knowledge_scopes").insert(scopes); if (error) return NextResponse.json({ error: error.message }, { status: 500 }); }
  const agentUpdates: Record<string, unknown> = { updated_by: user.id }; if (typeof body.master_instructions === "string") agentUpdates.master_instructions = body.master_instructions; if (typeof body.master_instructions_required === "boolean") agentUpdates.master_instructions_required = body.master_instructions_required;
  const { data: agent, error: agentError } = await client.from("ai_agents").update(agentUpdates).eq("id", id).select("id,master_instructions,master_instructions_required").single(); if (agentError) return NextResponse.json({ error: agentError.message }, { status: 500 });
  return NextResponse.json({ agent, scopes });
}
