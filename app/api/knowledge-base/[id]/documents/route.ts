import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../lib/server/auth";
import { saveKnowledgeItem } from "../../../../../lib/server/knowledge";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff();
  if (isAuthError(auth)) return auth;
  const { id } = await params;
  const { data, error } = await auth.client.from("knowledge_base_documents")
    .select("*").eq("knowledge_base_id", id).order("updated_at", { ascending: false }).limit(100);
  return error ? NextResponse.json({ error: "Documents unavailable." }, { status: 500 }) : NextResponse.json({ documents: data || [] });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return saveKnowledgeItem(request, "document", (await params).id, null);
}
