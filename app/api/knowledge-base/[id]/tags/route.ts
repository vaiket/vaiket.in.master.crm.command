import { NextResponse } from "next/server";
import { createClient } from "../../../../../lib/supabase/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params; const { data, error } = await client.from("knowledge_base_tags").select("*").eq("knowledge_base_id", id).order("name");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 }); return NextResponse.json({ tags: data || [] });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params; const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.name !== "string" || !body.name.trim()) return NextResponse.json({ error: "Tag name is required." }, { status: 400 });
  const slug = body.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const { data, error } = await client.from("knowledge_base_tags").insert({ knowledge_base_id: id, name: body.name.trim(), slug, color: typeof body.color === "string" ? body.color : null, created_by: user.id }).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await client.from("knowledge_base_audit_logs").insert({ knowledge_base_id: id, entity_type: "tag", entity_id: data.id, action: "created", actor_id: user.id });
  return NextResponse.json({ tag: data }, { status: 201 });
}
