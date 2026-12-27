import { NextResponse } from "next/server";
import { createClient } from "../../../lib/supabase/server";

async function auth() { const client = await createClient(); const { data: { user } } = await client.auth.getUser(); return user ? { client, user } : null; }

export async function GET() {
  const session = await auth(); if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { data, error } = await session.client.from("knowledge_bases").select("*").order("updated_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ knowledgeBases: data || [] });
}

export async function POST(request: Request) {
  const session = await auth(); if (!session) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.name !== "string" || !body.name.trim()) return NextResponse.json({ error: "Knowledge base name is required." }, { status: 400 });
  const payload = { name: body.name.trim(), description: typeof body.description === "string" ? body.description : "", status: ["draft", "published", "archived"].includes(String(body.status)) ? body.status : "draft", policy_expires_at: typeof body.policy_expires_at === "string" && body.policy_expires_at ? body.policy_expires_at : null, created_by: session.user.id, updated_by: session.user.id };
  const { data, error } = await session.client.from("knowledge_bases").insert(payload).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await session.client.from("knowledge_base_audit_logs").insert({ knowledge_base_id: data.id, entity_type: "knowledge_base", entity_id: data.id, action: "created", actor_id: session.user.id });
  return NextResponse.json({ knowledgeBase: data }, { status: 201 });
}
