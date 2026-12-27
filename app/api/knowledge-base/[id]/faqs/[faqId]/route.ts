import { NextResponse } from "next/server";
import { createClient } from "../../../../../../lib/supabase/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; faqId: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id, faqId } = await params;
  const [faq, versions] = await Promise.all([client.from("knowledge_base_faqs").select("*").eq("knowledge_base_id", id).eq("id", faqId).single(), client.from("knowledge_base_versions").select("*").eq("knowledge_base_id", id).eq("faq_id", faqId).order("version", { ascending: false })]);
  if (faq.error) return NextResponse.json({ error: faq.error.message }, { status: 404 }); return NextResponse.json({ faq: faq.data, versions: versions.data || [] });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string; faqId: string }> }) {
  const client = await createClient(); const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id, faqId } = await params; const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  const existing = await client.from("knowledge_base_faqs").select("*").eq("knowledge_base_id", id).eq("id", faqId).single();
  if (existing.error) return NextResponse.json({ error: existing.error.message }, { status: 404 });
  let next = { ...existing.data } as Record<string, unknown>;
  if (typeof body.rollbackVersion === "number") {
    const version = await client.from("knowledge_base_versions").select("snapshot").eq("knowledge_base_id", id).eq("faq_id", faqId).eq("version", body.rollbackVersion).single();
    if (version.error || !version.data) return NextResponse.json({ error: "Requested version was not found." }, { status: 404 });
    next = { ...(version.data.snapshot as Record<string, unknown>) };
  }
  for (const key of ["question", "answer", "category_id", "policy_expires_at", "status", "sort_order"]) if (key in body && key !== "rollbackVersion") next[key] = body[key];
  const versionNumber = Number(existing.data.version || 1) + 1;
  const updates = { question: next.question, answer: next.answer, category_id: next.category_id, policy_expires_at: next.policy_expires_at, status: next.status, sort_order: next.sort_order, version: versionNumber, updated_by: user.id, published_at: next.status === "published" ? new Date().toISOString() : existing.data.published_at };
  const updated = await client.from("knowledge_base_faqs").update(updates).eq("id", faqId).select("*").single();
  if (updated.error) return NextResponse.json({ error: updated.error.message }, { status: 500 });
  await client.from("knowledge_base_versions").insert({ knowledge_base_id: id, faq_id: faqId, version: versionNumber, snapshot: updated.data, change_note: typeof body.change_note === "string" ? body.change_note : (body.rollbackVersion ? `Rollback to version ${body.rollbackVersion}` : "Updated FAQ"), created_by: user.id });
  await client.from("knowledge_base_audit_logs").insert({ knowledge_base_id: id, entity_type: "faq", entity_id: faqId, action: body.rollbackVersion ? "rolled_back" : "updated", actor_id: user.id, metadata: { version: versionNumber, rollbackVersion: body.rollbackVersion || null } });
  return NextResponse.json({ faq: updated.data });
}
