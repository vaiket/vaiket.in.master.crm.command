import { NextResponse } from "next/server";
import { createClient } from "../../../../../lib/supabase/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) { const client = await createClient(); const { data: { user } } = await client.auth.getUser(); if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 }); const { id } = await params; const { data, error } = await client.from("knowledge_base_documents").select("*").eq("knowledge_base_id", id).order("updated_at", { ascending: false }); return error ? NextResponse.json({ error: error.message }, { status: 500 }) : NextResponse.json({ documents: data || [] }); }

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser(); if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 }); const { id } = await params; const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.title !== "string" || !body.title.trim()) return NextResponse.json({ error: "Document title is required." }, { status: 400 });
  const slug = typeof body.slug === "string" && body.slug.trim() ? body.slug.trim() : body.title.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""); const payload = { knowledge_base_id: id, category_id: typeof body.category_id === "string" ? body.category_id : null, title: body.title.trim(), slug, content: typeof body.content === "string" ? body.content : "", source_url: typeof body.source_url === "string" ? body.source_url : null, status: ["draft", "published", "archived"].includes(String(body.status)) ? body.status : "draft", policy_expires_at: typeof body.policy_expires_at === "string" && body.policy_expires_at ? body.policy_expires_at : null, created_by: user.id, updated_by: user.id };
  const { data, error } = await client.from("knowledge_base_documents").insert(payload).select("*").single(); if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await client.from("knowledge_base_versions").insert({ knowledge_base_id: id, document_id: data.id, version: 1, snapshot: data, change_note: "Initial version", created_by: user.id }); await client.from("knowledge_base_audit_logs").insert({ knowledge_base_id: id, entity_type: "document", entity_id: data.id, action: "created", actor_id: user.id });
  return NextResponse.json({ document: data }, { status: 201 });
}
