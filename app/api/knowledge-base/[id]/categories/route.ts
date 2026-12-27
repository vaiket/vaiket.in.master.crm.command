import { NextResponse } from "next/server";
import { createClient } from "../../../../../lib/supabase/server";

async function userOr401() {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  return { client, user };
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { client, user } = await userOr401();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params;
  const { data, error } = await client.from("knowledge_base_categories").select("*").eq("knowledge_base_id", id).order("sort_order").order("name");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ categories: data || [] });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { client, user } = await userOr401();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.name !== "string" || !body.name.trim()) return NextResponse.json({ error: "Category name is required." }, { status: 400 });
  const slug = typeof body.slug === "string" && body.slug.trim() ? body.slug.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : body.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const { data, error } = await client.from("knowledge_base_categories").insert({ knowledge_base_id: id, name: body.name.trim(), slug, description: typeof body.description === "string" ? body.description : "Needs approved content", sort_order: Number(body.sort_order || 0) }).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await client.from("knowledge_base_audit_logs").insert({ knowledge_base_id: id, entity_type: "category", entity_id: data.id, action: "created", actor_id: user.id });
  return NextResponse.json({ category: data }, { status: 201 });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { client, user } = await userOr401();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.categoryId !== "string") return NextResponse.json({ error: "Category ID is required." }, { status: 400 });
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if ("name" in body) {
    if (typeof body.name !== "string" || !body.name.trim()) return NextResponse.json({ error: "Category name is required." }, { status: 400 });
    updates.name = body.name.trim();
    updates.slug = body.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }
  if (typeof body.description === "string") updates.description = body.description;
  if (typeof body.sort_order === "number" && Number.isFinite(body.sort_order)) updates.sort_order = body.sort_order;
  const { data, error } = await client.from("knowledge_base_categories").update(updates).eq("knowledge_base_id", id).eq("id", body.categoryId).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const { error: auditError } = await client.from("knowledge_base_audit_logs").insert({ knowledge_base_id: id, entity_type: "category", entity_id: data.id, action: "updated", actor_id: user.id, metadata: { fields: Object.keys(updates) } });
  if (auditError) return NextResponse.json({ error: auditError.message }, { status: 500 });
  return NextResponse.json({ category: data });
}
