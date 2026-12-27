import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../lib/server/auth";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff(); if (isAuthError(staff)) return staff;
  const client = staff.client;
  const { id } = await params; const [base, categories, tags, documents, faqs, audit] = await Promise.all([
    client.from("knowledge_bases").select("*").eq("id", id).single(), client.from("knowledge_base_categories").select("*").eq("knowledge_base_id", id).order("sort_order"), client.from("knowledge_base_tags").select("*").eq("knowledge_base_id", id).order("name"), client.from("knowledge_base_documents").select("*").eq("knowledge_base_id", id).order("updated_at", { ascending: false }), client.from("knowledge_base_faqs").select("*").eq("knowledge_base_id", id).order("sort_order"), client.from("knowledge_base_audit_logs").select("*").eq("knowledge_base_id", id).order("created_at", { ascending: false }).limit(50),
  ]);
  if (base.error) return NextResponse.json({ error: "The request could not be completed." }, { status: 404 });
  const readError = [categories, tags, documents, faqs, audit].find((result) => result.error)?.error;
  if (readError) return NextResponse.json({ error: "Unable to load all knowledge base records." }, { status: 500 });
  return NextResponse.json({ knowledgeBase: base.data, categories: categories.data || [], tags: tags.data || [], documents: documents.data || [], faqs: faqs.data || [], audit: audit.data || [] });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff(["manager", "admin"]); if (isAuthError(staff)) return staff;
  const { id } = await params; const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as Record<string, unknown> | null; if (!body) return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  const { data, error } = await staff.client.rpc("crm_save_knowledge_base", { p_id: id, p_values: body });
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  return NextResponse.json({ knowledgeBase: data });
}
