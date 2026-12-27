import { NextResponse } from "next/server";
import { createClient } from "../../../../lib/supabase/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser(); if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params; const [base, categories, tags, documents, faqs, audit] = await Promise.all([
    client.from("knowledge_bases").select("*").eq("id", id).single(), client.from("knowledge_base_categories").select("*").eq("knowledge_base_id", id).order("sort_order"), client.from("knowledge_base_tags").select("*").eq("knowledge_base_id", id).order("name"), client.from("knowledge_base_documents").select("*").eq("knowledge_base_id", id).order("updated_at", { ascending: false }), client.from("knowledge_base_faqs").select("*").eq("knowledge_base_id", id).order("sort_order"), client.from("knowledge_base_audit_logs").select("*").eq("knowledge_base_id", id).order("created_at", { ascending: false }).limit(50),
  ]);
  if (base.error) return NextResponse.json({ error: base.error.message }, { status: 404 });
  return NextResponse.json({ knowledgeBase: base.data, categories: categories.data || [], tags: tags.data || [], documents: documents.data || [], faqs: faqs.data || [], audit: audit.data || [] });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser(); if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params; const body = await request.json().catch(() => null) as Record<string, unknown> | null; if (!body) return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  const updates: Record<string, unknown> = { updated_by: user.id }; for (const key of ["name", "description", "policy_expires_at"]) if (key in body) updates[key] = body[key]; if ("status" in body && ["draft", "published", "archived"].includes(String(body.status))) updates.status = body.status;
  const { data, error } = await client.from("knowledge_bases").update(updates).eq("id", id).select("*").single(); if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await client.from("knowledge_base_audit_logs").insert({ knowledge_base_id: id, entity_type: "knowledge_base", entity_id: id, action: "updated", actor_id: user.id, metadata: { fields: Object.keys(updates) } });
  return NextResponse.json({ knowledgeBase: data });
}
