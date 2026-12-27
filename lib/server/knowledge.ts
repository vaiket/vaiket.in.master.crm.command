import { NextResponse } from "next/server";
import { isAuthError, requireStaff } from "./auth";
import { readJsonBody } from "./request-body";

export async function saveKnowledgeItem(
  request: Request, kind: "document" | "faq", baseId: string, itemId: string | null,
) {
  const auth = await requireStaff(["manager", "admin"]);
  if (isAuthError(auth)) return auth;
  const parsedBody = await readJsonBody(request, 65_536);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.data as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  const field = kind === "document" ? "title" : "question";
  if (!itemId && (typeof body[field] !== "string" || !String(body[field]).trim())) {
    return NextResponse.json({ error: `${kind === "document" ? "Document title" : "FAQ question"} is required.` }, { status: 400 });
  }
  const rollbackVersion = body.rollbackVersion;
  if (rollbackVersion !== undefined && (!Number.isInteger(rollbackVersion) || Number(rollbackVersion) < 1)) {
    return NextResponse.json({ error: "Invalid rollback version." }, { status: 400 });
  }
  const { data, error } = kind === "document"
    ? await auth.client.rpc("crm_save_knowledge_document", {
      p_base_id: baseId, p_document_id: itemId, p_values: body, p_rollback_version: rollbackVersion ?? null,
    })
    : await auth.client.rpc("crm_save_knowledge_faq", {
      p_base_id: baseId, p_faq_id: itemId, p_values: body, p_rollback_version: rollbackVersion ?? null,
    });
  if (error) return NextResponse.json({ error: "Knowledge item could not be saved." }, { status: error.code === "42501" ? 403 : 500 });
  return NextResponse.json({ [kind]: data }, { status: itemId ? 200 : 201 });
}
