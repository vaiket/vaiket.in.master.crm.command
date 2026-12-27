import { readJsonBody } from "@/lib/server/request-body";
import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff(); if (isAuthError(staff)) return staff;
  const client = staff.client;
  const { id } = await params;
  const [scopes, bases, categories, documents, faqs] = await Promise.all([
    client.from("ai_agent_knowledge_scopes").select("*").eq("agent_id", id),
    client.from("knowledge_bases").select("id,name,status,policy_expires_at").order("name"),
    client.from("knowledge_base_categories").select("id,knowledge_base_id,name,description,sort_order").order("sort_order"),
    client.from("knowledge_base_documents").select("id,knowledge_base_id,category_id,title,status,version,policy_expires_at").order("title"),
    client.from("knowledge_base_faqs").select("id,knowledge_base_id,category_id,question,status,policy_expires_at").order("question"),
  ]);
  const failure = [scopes, bases, categories, documents, faqs].find((result) => result.error);
  if (failure?.error) return NextResponse.json({ error: "The request could not be completed." }, { status: 500 });
  return NextResponse.json({ scopes: scopes.data || [], knowledgeBases: bases.data || [], categories: categories.data || [], documents: documents.data || [], faqs: faqs.data || [] });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff(["manager", "admin"]); if (isAuthError(staff)) return staff;
  const client = staff.client;
  const { id } = await params; const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as { scopes?: unknown[]; master_instructions?: unknown; master_instructions_required?: unknown } | null;
  if (!body || !Array.isArray(body.scopes)) return NextResponse.json({ error: "scopes must be an array." }, { status: 400 });
  const scopes = body.scopes.filter((scope): scope is Record<string, unknown> => Boolean(scope && typeof scope === "object" && !Array.isArray(scope)))
    .map((scope) => ({ knowledge_base_id: String(scope.knowledge_base_id || ""), category_id: typeof scope.category_id === "string" ? scope.category_id : null, document_id: typeof scope.document_id === "string" ? scope.document_id : null, include_faqs: scope.include_faqs !== false }))
    .filter((scope) => scope.knowledge_base_id);
  const { data, error } = await client.rpc("crm_set_agent_knowledge", { p_agent_id: id, p_scopes: scopes,
    p_instructions: typeof body.master_instructions === "string" ? body.master_instructions : null,
    p_required: typeof body.master_instructions_required === "boolean" ? body.master_instructions_required : null });
  if (error) return NextResponse.json({ error: "The request could not be completed." }, { status: 400 });
  return NextResponse.json({ agent: (data as { agent: unknown }).agent, scopes });
}
