import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "../../../../../../lib/server/auth";
import { saveKnowledgeItem } from "../../../../../../lib/server/knowledge";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; faqId: string }> }) {
  const auth = await requireStaff();
  if (isAuthError(auth)) return auth;
  const { id, faqId } = await params;
  const [faq, versions] = await Promise.all([
    auth.client.from("knowledge_base_faqs").select("*").eq("knowledge_base_id", id).eq("id", faqId).single(),
    auth.client.from("knowledge_base_versions").select("*").eq("knowledge_base_id", id).eq("faq_id", faqId)
      .order("version", { ascending: false }).limit(100),
  ]);
  if (faq.error) return NextResponse.json({ error: "FAQ not found." }, { status: 404 });
  if (versions.error) return NextResponse.json({ error: "Version history unavailable." }, { status: 500 });
  return NextResponse.json({ faq: faq.data, versions: versions.data || [] });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string; faqId: string }> }) {
  const { id, faqId } = await params;
  return saveKnowledgeItem(request, "faq", id, faqId);
}
