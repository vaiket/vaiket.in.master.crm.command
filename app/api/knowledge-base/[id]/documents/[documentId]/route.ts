import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../../lib/server/auth";
import { saveKnowledgeItem } from "../../../../../../lib/server/knowledge";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; documentId: string }> }) {
  const auth = await requireStaff();
  if (isAuthError(auth)) return auth;
  const { id, documentId } = await params;
  const [document, versions] = await Promise.all([
    auth.client.from("knowledge_base_documents").select("*").eq("knowledge_base_id", id).eq("id", documentId).single(),
    auth.client.from("knowledge_base_versions").select("*").eq("knowledge_base_id", id).eq("document_id", documentId)
      .order("version", { ascending: false }).limit(100),
  ]);
  if (document.error) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  if (versions.error) return NextResponse.json({ error: "Version history unavailable." }, { status: 500 });
  return NextResponse.json({ document: document.data, versions: versions.data || [] });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string; documentId: string }> }) {
  const { id, documentId } = await params;
  return saveKnowledgeItem(request, "document", id, documentId);
}
