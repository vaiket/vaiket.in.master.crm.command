import { saveKnowledgeItem } from "../../../../../lib/server/knowledge";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return saveKnowledgeItem(request, "faq", (await params).id, null);
}
